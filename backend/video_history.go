package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// Only fetch timing when a task reaches a terminal state. History reads stay
// local and a missing task summary never invalidates a downloaded video.
func (s *service) videoTaskElapsed(ctx context.Context, c videoChoice, id, status string) *int64 {
	if s.cfg.BaseURL != subRouterVideoBase || !upstreamVideoID.MatchString(id) {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	key, err := s.videoKey(ctx, c, true)
	if err != nil {
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, subRouterVideoBase+"/tasks/"+id, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Authorization", "Bearer "+key)
	client := http.Client{Transport: s.client.Transport, CheckRedirect: stopVideoRedirect}
	res, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil
	}
	const limit = 1 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	var task struct {
		taskTimes
		ID     string `json:"id"`
		Type   string `json:"type"`
		Status string `json:"status"`
	}
	if err != nil || len(data) > limit || json.Unmarshal(data, &task) != nil ||
		task.ID != id || task.Type != "video" || task.Status != status {
		return nil
	}
	return task.elapsedSeconds()
}

// Project job metadata into the read-only admin snapshot. No video imports,
// cuts, upstream IDs, channel references or media are part of the projection.
func videoGeneration(rec videoRecord, ownerID, name string, updated time.Time) (generationRecord, bool) {
	info := rec.Info
	if rec.Variant == "" || !localVideoID.MatchString(info.ID) || info.Created <= 0 {
		return generationRecord{}, false
	}
	var spec videoSpec
	if rec.Spec != nil {
		if !rec.Spec.valid() || info.Name != rec.Spec.Provider+" · "+rec.Spec.Model {
			return generationRecord{}, false
		}
		spec = *rec.Spec
	} else {
		for _, s := range videoSpecs {
			if info.Name == s.Provider+" · "+s.Model {
				spec = s
				break
			}
		}
	}
	if spec.Listing == "" {
		return generationRecord{}, false
	}
	row := generationRecord{ID: info.ID, UserID: ownerID, UserName: name, Kind: "video", Prompt: rec.Prompt, Provider: spec.Provider, Model: spec.Model,
		CreatedAt: time.UnixMilli(info.Created).UTC(), UpdatedAt: updated.UTC(), Receipt: info.Receipt, LastQuery: info.LastQuery}
	if row.CreatedAt.Year() > 9999 {
		return generationRecord{}, false
	}
	if slices.Contains(spec.Ratios, info.Ratio) {
		row.Ratio = info.Ratio
	}
	if slices.Contains(spec.Resolutions, info.Resolution) {
		row.RequestResolution = info.Resolution
	}
	if info.Seconds >= spec.Min && info.Seconds <= spec.Max {
		row.Seconds = info.Seconds
	}
	switch info.Status {
	case "queued", "in_progress":
		row.Status = "processing"
	case "failed", "completed":
		row.Status = info.Status
		row.ProviderElapsedSeconds = rec.ProviderElapsedSeconds
	case "submitting":
		row.Status = "processing"
		if time.Since(row.CreatedAt) > time.Minute+5*time.Second {
			row.Status = "unknown"
		}
	default:
		row.Status = "unknown"
	}
	if info.LastQuery != nil {
		row.Error = info.LastQuery.Message
		// The provider finished, but the local delivery failed. Keep the
		// original job retryable on the canvas without counting it as running.
		if row.Status == "processing" && info.LastQuery.Stage == "download" && info.LastQuery.Code != "ok" {
			row.Status = "failed"
			if row.Error == "" {
				row.Error = "商家已完成，成片下载失败。可重新查询原任务。"
			}
		}
	} else if info.Receipt != nil {
		row.Error = info.Receipt.Message
	}
	if row.Status == "unknown" {
		// Failure to obtain a usable receipt does not imply the merchant never billed the task.
		row.Status = "failed"
		if row.Error == "" {
			row.Error = "未记录可用回执"
		}
		row.Error += "。请先核对商家任务与账单，勿重复提交。"
	}
	return row, true
}

func (db *store) videoHistory(ctx context.Context, q reader) ([]byte, error) {
	root := filepath.Join(db.dir, "videos")
	if db.dir == "" {
		return []byte("[]"), nil
	}
	folders, err := os.ReadDir(root)
	if os.IsNotExist(err) || err == nil && len(folders) == 0 {
		return []byte("[]"), nil
	}
	if err != nil {
		return nil, err
	}
	rows, err := q.Query(ctx, "SELECT id,name FROM mira_users")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type owner struct{ id, name string }
	owners := map[string]owner{}
	for rows.Next() {
		var u owner
		if err = rows.Scan(&u.id, &u.name); err != nil {
			return nil, err
		}
		owners[fingerprint("owner", u.id)] = u
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	records := []generationRecord{}
	for _, folder := range folders {
		u, ok := owners[folder.Name()]
		if !ok || !folder.IsDir() {
			continue
		}
		base := filepath.Join(root, folder.Name())
		entries, err := os.ReadDir(base)
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			if !entry.IsDir() || !localVideoID.MatchString(entry.Name()) {
				continue
			}
			dir := filepath.Join(base, entry.Name())
			file, err := os.Lstat(filepath.Join(dir, "job.json"))
			if err != nil || !file.Mode().IsRegular() || file.Size() > 192<<10 {
				continue
			}
			rec, err := readVideo(dir)
			if err != nil || rec.Info.ID != entry.Name() {
				continue
			}
			if row, ok := videoGeneration(rec, u.id, u.name, file.ModTime()); ok {
				records = append(records, row)
			}
		}
	}
	return json.Marshal(records)
}

// Return only the three admin states. The stored task and canvas keep their original status.
const generationList = `SELECT (document - 'parameters') || jsonb_build_object('status',status)`

// Parameter $1 is a single snapshot reused for counts, filters and pagination.
const generationSource = ` FROM (
 SELECT position,created_at,document,user_id,
 CASE WHEN status='completed' THEN 'completed' WHEN status IN ('failed','unknown','cancelled','canceled') THEN 'failed' ELSE 'processing' END AS status,
 model,total_tokens FROM mira_generations
 UNION ALL
 SELECT 0::bigint,(v->>'created_at')::timestamptz,v,v->>'user_id',v->>'status',v->>'model',0::bigint
 FROM jsonb_array_elements($1::jsonb) AS jobs(v)
) AS history`
