package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Providers return either a percentage or a string such as "37%". Ignore
// malformed optional metadata without losing an otherwise valid task receipt.
func taskProgress(raw json.RawMessage) *float64 {
	if len(raw) == 0 || len(raw) > 32 {
		return nil
	}
	value := string(raw)
	if raw[0] == '"' {
		if json.Unmarshal(raw, &value) != nil {
			return nil
		}
		value = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(value), "%"))
	}
	if n, err := strconv.ParseFloat(value, 64); err == nil && n >= 0 && n <= 100 {
		return &n
	}
	return nil
}

type tokenUsage struct {
	InputTokens  int `json:"input_tokens,omitempty"`
	OutputTokens int `json:"output_tokens,omitempty"`
	TotalTokens  int `json:"total_tokens,omitempty"`
}

type generationRecord struct {
	Parameters             generationParameters `json:"parameters,omitzero"`
	ProviderElapsedSeconds *int64               `json:"provider_elapsed_seconds,omitempty"`
	Receipt                *videoReceipt        `json:"receipt,omitempty"`
	LastQuery              *videoReceipt        `json:"last_query,omitempty"`
	Seconds                int                  `json:"seconds,omitempty"`
	ID                     string               `json:"id"`
	TaskID                 string               `json:"task_id,omitempty"`
	UserID                 string               `json:"user_id"`
	UserName               string               `json:"user_name"`
	Kind                   string               `json:"kind"`
	Model                  string               `json:"model"`
	TokenName              string               `json:"token_name,omitempty"`
	Prompt                 string               `json:"prompt"`
	Size                   string               `json:"size"`
	QualityLabel           string               `json:"quality_label,omitempty"`
	Tier                   string               `json:"tier,omitempty"`
	Ratio                  string               `json:"ratio,omitempty"`
	ProviderDefault        bool                 `json:"provider_default,omitempty"`
	RequestQuality         string               `json:"request_quality,omitempty"`
	RequestResolution      string               `json:"request_resolution,omitempty"`
	Provider               string               `json:"provider,omitempty"`
	Quality                string               `json:"quality,omitempty"`
	Status                 string               `json:"status"`
	Error                  string               `json:"error,omitempty"`
	ReferenceAsset         string               `json:"reference_asset,omitempty"`
	Assets                 []string             `json:"assets,omitempty"`
	Usage                  *tokenUsage          `json:"usage,omitempty"`
	CreatedAt              time.Time            `json:"created_at"`
	UpdatedAt              time.Time            `json:"updated_at"`
}

type generationStats struct {
	Total      int `json:"total"`
	Completed  int `json:"completed"`
	Failed     int `json:"failed"`
	Processing int `json:"processing"`
	InputToks  int `json:"input_tokens"`
	OutputToks int `json:"output_tokens"`
	TotalToks  int `json:"total_tokens"`
}

type rawUsage struct {
	InputTokens      int `json:"input_tokens"`
	OutputTokens     int `json:"output_tokens"`
	TotalTokens      int `json:"total_tokens"`
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
}

func (u *rawUsage) normalize() *tokenUsage {
	if u == nil {
		return nil
	}
	in := u.InputTokens
	if in == 0 {
		in = u.PromptTokens
	}
	out := u.OutputTokens
	if out == 0 {
		out = u.CompletionTokens
	}
	total := u.TotalTokens
	if total == 0 && (in > 0 || out > 0) {
		total = in + out
	}
	if in == 0 && out == 0 && total == 0 {
		return nil
	}
	return &tokenUsage{
		InputTokens:  in,
		OutputTokens: out,
		TotalTokens:  total,
	}
}

// Both timestamps must come from the same task response. The video endpoint
// and the local archive use different clocks and completion events.
type taskTimes struct {
	Created   json.RawMessage `json:"created_at"`
	Completed json.RawMessage `json:"completed_at"`
}

func (t taskTimes) elapsedSeconds() *int64 {
	var start, end int64
	if json.Unmarshal(t.Created, &start) != nil || json.Unmarshal(t.Completed, &end) != nil ||
		start <= 0 || end < start || end > 253402300799 { // last Unix second of year 9999
		return nil
	}
	seconds := end - start
	return &seconds
}

// Read provider metadata for the admin archive only. Keep it out of imageResponse.
func extractGenerationInfo(data []byte) (*tokenUsage, string, *int64) {
	type imageInfo struct {
		Quality json.RawMessage `json:"quality"`
	}
	var envelope struct {
		taskTimes
		imageInfo
		Data   []imageInfo `json:"data"`
		Usage  *rawUsage   `json:"usage"`
		Result *struct {
			imageInfo
			Images []imageInfo `json:"images"`
			Usage  *rawUsage   `json:"usage"`
		} `json:"result"`
	}
	if json.Unmarshal(data, &envelope) != nil {
		return nil, "", nil
	}
	usage := envelope.Usage.normalize()
	qualities := []json.RawMessage{envelope.Quality}
	if len(envelope.Data) > 0 {
		qualities = append(qualities, envelope.Data[0].Quality)
	}
	if result := envelope.Result; result != nil {
		if usage == nil {
			usage = result.Usage.normalize()
		}
		qualities = append(qualities, result.Quality)
		if len(result.Images) > 0 {
			qualities = append(qualities, result.Images[0].Quality)
		}
	}
	for _, raw := range qualities {
		var quality string
		if len(raw) == 0 || json.Unmarshal(raw, &quality) != nil {
			continue
		}
		quality = strings.ToLower(strings.TrimSpace(quality))
		switch quality {
		case "low", "medium", "high", "auto", "standard", "hd":
			return usage, quality, envelope.elapsedSeconds()
		}
	}
	return usage, "", envelope.elapsedSeconds()
}

var validAssetName = regexp.MustCompile(`^[a-f0-9]{48}(?:-ref|-\d+)\.(png|jpg|jpeg|webp)$`)

func isLocalAsset(name string) bool {
	return validAssetName.MatchString(name)
}

func mimeExt(kind string) string {
	switch kind {
	case "image/png":
		return "png"
	case "image/jpeg":
		return "jpg"
	case "image/webp":
		return "webp"
	default:
		return ""
	}
}

func (db *store) writeAsset(name string, content []byte) (string, error) {
	if db.dir == "" || !isLocalAsset(name) || len(content) == 0 {
		return "", nil
	}
	dir := filepath.Join(db.dir, "assets")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	target := filepath.Join(dir, name)
	if err := writeFile(target, func(w io.Writer) error { _, err := w.Write(content); return err }); err != nil {
		return "", err
	}
	return name, nil
}

const maxGenerationRecords = 2000

func insertGeneration(ctx context.Context, q pgx.Tx, rec generationRecord) error {
	_, err := q.Exec(ctx, "INSERT INTO mira_generations(id,created_at,document) VALUES($1,$2,$3)", rec.ID, rec.CreatedAt, rec)
	return err
}

// Serialize the retention cutoff with inserts. Remove files only after commit,
// and only if they belong to the evicted record, never workspace images.
func (db *store) addGeneration(ctx context.Context, rec generationRecord) error {
	return db.addGenerationWithJob(ctx, rec, nil)
}
func (db *store) addGenerationWithJob(ctx context.Context, rec generationRecord, job *generationJob) error {
	if job != nil && job.ID != rec.ID {
		return errors.New("invalid job")
	}
	var pruned []generationRecord
	err := pgx.BeginFunc(ctx, db.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(71293814502)"); err != nil {
			return err
		}
		if err := insertGeneration(ctx, tx, rec); err != nil {
			return err
		}
		if job != nil {
			if err := job.insert(ctx, tx); err != nil {
				return err
			}
		}
		var err error
		pruned, err = queryList[generationRecord](ctx, tx, `DELETE FROM mira_generations WHERE position <= (
    SELECT position FROM mira_generations ORDER BY position DESC OFFSET $1 LIMIT 1
  ) AND NOT EXISTS(SELECT FROM mira_generation_jobs j WHERE j.id=mira_generations.id AND j.phase IN ('queued','sending','polling')) RETURNING document`, maxGenerationRecords)
		return err
	})
	if err != nil {
		return err
	}
	for _, old := range pruned {
		for _, name := range append(old.Assets, old.ReferenceAsset) {
			if isLocalAsset(name) && strings.HasPrefix(name, old.ID+"-") {
				if err := os.Remove(filepath.Join(db.dir, "assets", name)); err != nil && !os.IsNotExist(err) {
					log.Print("清理过期归档图片失败")
				}
			}
		}
	}
	return nil
}

// Finish the archive even when a client disconnects while the provider is running.
// Lock the row so simultaneous polls and remote downloads preserve each other's changes.
func (db *store) updateGeneration(id string, mutate func(*generationRecord)) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := pgx.BeginFunc(ctx, db.pool, func(tx pgx.Tx) error {
		var rec generationRecord
		if err := tx.QueryRow(ctx, "SELECT document FROM mira_generations WHERE id=$1 FOR UPDATE", id).Scan(&rec); err != nil {
			return err
		}
		mutate(&rec)
		rec.UpdatedAt = time.Now().UTC()
		_, err := tx.Exec(ctx, "UPDATE mira_generations SET document=$2 WHERE id=$1", id, rec)
		return err
	})
	if err != nil {
		log.Printf("更新生成记录失败 (id=%s)", id)
	}
}

func (db *store) findGenerationByTask(ctx context.Context, uid, rawTaskID string) (string, error) {
	var id string
	err := db.pool.QueryRow(ctx, "SELECT id FROM mira_generations WHERE user_id=$1 AND task_id=$2 ORDER BY position DESC LIMIT 1", uid, rawTaskID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return id, err
}

func (db *store) archiveImages(recordID string, imgs []image) ([]string, []remoteAssetJob) {
	assets := make([]string, 0, len(imgs))
	var jobs []remoteAssetJob
	for idx, img := range imgs {
		if header, content, ok := strings.Cut(img.URL, ","); ok && img.Base64 == "" {
			switch strings.ToLower(header) {
			case "data:image/png;base64", "data:image/jpeg;base64", "data:image/jpg;base64", "data:image/webp;base64":
				img.Base64 = content
				img.URL = ""
			}
		}
		if img.Base64 != "" {
			decoded, err := base64.StdEncoding.DecodeString(img.Base64)
			if err == nil && len(decoded) > 0 {
				ext := mimeExt(http.DetectContentType(decoded))
				if ext == "" {
					ext = "png"
				}
				name := recordID + "-" + strconv.Itoa(idx) + "." + ext
				if saved, err := db.writeAsset(name, decoded); err == nil && saved != "" {
					assets = append(assets, saved)
					continue
				}
			}
		}
		if img.URL != "" {
			assets = append(assets, img.URL)
			if shouldArchiveURL(img.URL) {
				jobs = append(jobs, remoteAssetJob{recordID: recordID, index: idx, rawURL: img.URL})
			}
		}
	}
	return assets, jobs
}

type remoteAssetJob struct {
	recordID string
	index    int
	rawURL   string
}

func shouldArchiveURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || !validMediaURL(u) {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return !strings.HasSuffix(host, ".invalid") && host != "invalid"
}

func (s *service) archiveRemoteAssets(jobs []remoteAssetJob) {
	for _, job := range jobs {
		go s.archiveRemoteAsset(job)
	}
}
func (s *service) archiveRemoteAsset(j remoteAssetJob) {
	saved := s.downloadImageAsset(j)
	if saved == "" {
		return
	}
	s.db.updateGeneration(j.recordID, func(rec *generationRecord) {
		if j.index >= 0 && j.index < len(rec.Assets) && rec.Assets[j.index] == j.rawURL {
			rec.Assets[j.index] = saved
		}
	})
}

func (s *service) downloadImageAsset(j remoteAssetJob) string {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, j.rawURL, nil)
	if err != nil {
		return ""
	}
	client := *s.client
	if client.Transport == nil {
		client.Transport = publicMediaTransport()
	}
	res, err := client.Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return ""
	}
	const maxAssetBytes = 16 << 20
	content, err := io.ReadAll(io.LimitReader(res.Body, maxAssetBytes+1))
	if err != nil || len(content) == 0 || len(content) > maxAssetBytes {
		return ""
	}
	ext := mimeExt(http.DetectContentType(content))
	if ext == "" {
		return ""
	}
	name := j.recordID + "-" + strconv.Itoa(j.index) + "." + ext
	saved, err := s.db.writeAsset(name, content)
	if err != nil {
		return ""
	}
	return saved
}

func statsFor(ctx context.Context, q reader, where string, args ...any) (generationStats, error) {
	var s generationStats
	err := q.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE status='completed'), count(*) FILTER (WHERE status='failed'),
 coalesce(sum((document#>>'{usage,input_tokens}')::bigint),0)::bigint,
 coalesce(sum((document#>>'{usage,output_tokens}')::bigint),0)::bigint,
 coalesce(sum(total_tokens),0)::bigint`+generationSource+where, args...).Scan(&s.Total, &s.Completed, &s.Failed, &s.InputToks, &s.OutputToks, &s.TotalToks)
	s.Processing = s.Total - s.Completed - s.Failed
	return s, err
}

func parseTimeBound(raw string, isEnd bool) (time.Time, bool, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, false, nil
	}
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t, true, nil
	}
	if t, err := time.ParseInLocation("2006-01-02", raw, time.Local); err == nil {
		if isEnd {
			return t.AddDate(0, 0, 1).Add(-time.Nanosecond), true, nil
		}
		return t, true, nil
	}
	return time.Time{}, false, os.ErrInvalid
}

func (db *store) listGenerations(w http.ResponseWriter, r *http.Request, admin user) {
	q := r.URL.Query()
	if q.Has("detail") {
		db.generationDetail(w, r)
		return
	}
	page, ok := parsePage(w, q)
	if !ok {
		return
	}
	order := q.Get("sort")
	if !slices.Contains([]string{"", "default", "newest", "oldest", "most", "least"}, order) {
		fail(w, 400, "生成记录排序方式无效。")
		return
	}
	userID := strings.TrimSpace(q.Get("user_id"))
	status := strings.TrimSpace(q.Get("status"))
	if status == "pending" {
		status = "processing"
	}
	if status == "unknown" {
		status = "failed"
	}
	modelID := strings.TrimSpace(q.Get("model"))
	kind := strings.TrimSpace(q.Get("kind"))
	keyword := strings.ToLower(strings.TrimSpace(q.Get("q")))

	fromTime, hasFrom, errFrom := parseTimeBound(q.Get("from"), false)
	toTime, hasTo, errTo := parseTimeBound(q.Get("to"), true)
	if errFrom != nil || errTo != nil {
		fail(w, 400, "时间筛选格式无效，请使用 YYYY-MM-DD 或 RFC3339 时间。")
		return
	}
	if hasFrom && hasTo && fromTime.After(toTime) {
		fail(w, 400, "开始时间不能晚于结束时间。")
		return
	}

	var start, end any
	if hasFrom {
		start = fromTime
	}
	if hasTo {
		end = toTime
	}
	const where = ` WHERE ($2='' OR user_id=$2) AND ($3='' OR status=$3)
 AND ($4='' OR model=$4)
 AND ($5='' OR document->>'kind'=$5 OR ($5='image' AND document->>'kind' IN ('generation','edit')))
 AND ($6::timestamptz IS NULL OR created_at >= $6) AND ($7::timestamptz IS NULL OR created_at <= $7)
 AND ($8='' OR strpos(lower(document->>'prompt'),$8)>0 OR strpos(lower(document->>'user_name'),$8)>0
 OR strpos(lower(document->>'id'),$8)>0 OR strpos(lower(model),$8)>0 OR strpos(lower(document->>'token_name'),$8)>0)`
	sortSQL := map[string]string{
		"newest": "created_at DESC,", "oldest": "created_at ASC,",
		"most": "total_tokens DESC,", "least": "nullif(total_tokens,0) ASC NULLS LAST,",
	}[order]
	if order != "oldest" && order != "newest" {
		sortSQL += "created_at DESC,"
	}
	sortSQL += "position DESC,document->>'id'"
	ctx := r.Context()
	db.snapshot(w, r, func(tx pgx.Tx) (any, error) {
		videos, err := db.videoHistory(ctx, tx)
		if err != nil {
			return nil, err
		}
		args := []any{videos, userID, status, modelID, kind, start, end, keyword}
		overall, err := statsFor(ctx, tx, "", videos)
		if err != nil {
			return nil, err
		}
		stats := overall
		if userID != "" || status != "" || modelID != "" || kind != "" || hasFrom || hasTo || keyword != "" {
			stats, err = statsFor(ctx, tx, where, args...)
			if err != nil {
				return nil, err
			}
		}
		models, err := queryList[string](ctx, tx, "SELECT model"+generationSource+" WHERE model<>'' GROUP BY model ORDER BY max(created_at) DESC,max(position) DESC,model", videos)
		if err != nil {
			return nil, err
		}
		records, err := queryList[generationRecord](ctx, tx, generationList+generationSource+where+" ORDER BY "+sortSQL+" LIMIT $9 OFFSET $10", append(args, page.Size, page.offset(stats.Total))...)
		return map[string]any{"records": records, "models": models, "page": page.Page, "page_size": page.Size, "total": stats.Total, "stats": stats, "overall": overall}, err
	})
}

func (db *store) serveAsset(w http.ResponseWriter, r *http.Request, admin user) {
	name := r.PathValue("name")
	if !isLocalAsset(name) || db.dir == "" {
		http.NotFound(w, r)
		return
	}
	path := filepath.Join(db.dir, "assets", name)
	if err := db.ensureMedia(r.Context(), path); err != nil {
		http.NotFound(w, r)
		return
	}
	content, err := os.ReadFile(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	kind := http.DetectContentType(content)
	if mimeExt(kind) == "" {
		kind = "application/octet-stream"
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.WriteHeader(http.StatusOK)
	w.Write(content)
}
