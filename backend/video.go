package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

// Protocol settings belong to the token's model definition. Public choices
// carry capabilities only. A nil protocol is never used for submission.
type videoSpec struct {
	Listing           string         `json:"listing"`
	Provider          string         `json:"provider"`
	Model             string         `json:"model"`
	Min               int            `json:"min"`
	Max               int            `json:"max"`
	Durations         *numberOptions `json:"durations,omitempty"`
	Resolutions       []string       `json:"resolutions"`
	Ratios            []string       `json:"ratios"`
	DefaultSeconds    int            `json:"defaultSeconds,omitempty"`
	DefaultResolution string         `json:"defaultResolution,omitempty"`
	DefaultRatio      string         `json:"defaultRatio,omitempty"`
	Audio             bool           `json:"audio"`
	FixedAudio        bool           `json:"fixed_audio,omitempty"`
	Protocol          *videoProtocol `json:"protocol,omitempty"`
}

type videoProtocol struct {
	Reference      string `json:"reference,omitempty"`
	Format         string `json:"format"`
	Duration       string `json:"duration"`
	StringDuration *bool  `json:"string_duration,omitempty"`
	Ratio          string `json:"ratio"`
	Audio          string `json:"audio,omitempty"`
	Result         string `json:"result"`
	TaskID         bool   `json:"task_id,omitempty"`
	Content        bool   `json:"content,omitempty"`
}

var listingNumber = regexp.MustCompile(`^[1-9][0-9]{0,14}$`)

func validOptions(values []string, pattern *regexp.Regexp) bool {
	if len(values) == 0 || len(values) > 64 {
		return false
	}
	seen := map[string]bool{}
	for _, value := range values {
		if !pattern.MatchString(value) || seen[value] || sensitiveField.MatchString(value) {
			return false
		}
		seen[value] = true
	}
	return true
}

// Resolve older profiles using the composer's original initial selection.
// Keep min/max for clients and token editors that predate durations.
func (v videoSpec) withParameterDefaults() videoSpec {
	options := v.durationOptions()
	seconds := options.choices(60)
	if len(seconds) == 0 || len(v.Resolutions) == 0 || len(v.Ratios) == 0 {
		return v
	}
	v.Durations = &options
	v.Min, v.Max = seconds[0], seconds[len(seconds)-1]
	if v.DefaultSeconds == 0 {
		v.DefaultSeconds = slices.MinFunc(seconds, func(a, b int) int {
			return int(math.Abs(float64(a-5)) - math.Abs(float64(b-5)))
		})
	}
	if v.DefaultResolution == "" {
		v.DefaultResolution = v.Resolutions[0]
	}
	if v.DefaultRatio == "" {
		v.DefaultRatio = v.Ratios[0]
	}
	return v
}

func (v videoSpec) valid() bool {
	p := v.Protocol
	seconds := v.durationOptions().choices(60)
	return listingNumber.MatchString(v.Listing) && validName(v.Provider) && strings.TrimSpace(v.Provider) == v.Provider &&
		!sensitiveField.MatchString(v.Provider) && publicModelName.MatchString(v.Model) && !sensitiveField.MatchString(v.Model) &&
		len(seconds) > 0 && validOptions(v.Resolutions, parameter) && validOptions(v.Ratios, aspect) &&
		(v.DefaultSeconds == 0 || slices.Contains(seconds, v.DefaultSeconds)) &&
		(v.DefaultResolution == "" || slices.Contains(v.Resolutions, v.DefaultResolution)) &&
		(v.DefaultRatio == "" || slices.Contains(v.Ratios, v.DefaultRatio)) &&
		p != nil && (p.Format == "json" || p.Format == "multipart") && (p.Duration == "seconds" || p.Duration == "duration") &&
		(p.Reference == "" || (p.Format == "json" && p.Reference == "reference_videos") ||
			(p.Format == "multipart" && (p.Reference == "reference_video" || p.Reference == "input_reference"))) &&
		(p.Ratio == "size" || p.Ratio == "ratio" || p.Ratio == "aspect_ratio") &&
		(p.Result == "video_url" || p.Result == "task_result.videos[0].url" || (p.Result == "content" && p.Content)) &&
		((!v.Audio && p.Audio == "") || (v.Audio && !v.FixedAudio && (p.Audio == "generate_audio" || p.Audio == "audio")))
}

// The OpenAI video gateway can parse seconds as a string before PixStudio
// checks the integer range. Previously imported profiles omitted this flag.
// Leave explicit choices (including false) and other merchants untouched.
func (v videoSpec) withDurationDefault() videoSpec {
	p := v.Protocol
	if p != nil && p.StringDuration == nil && p.Format == "json" && p.Duration == "seconds" &&
		v.Listing == "11100" && v.Model == "seedance-2.5" && strings.EqualFold(v.Provider, "PixStudio") {
		protocol := *p
		asString := true
		protocol.StringDuration = &asString
		v.Protocol = &protocol
	}
	return v
}

func (m model) videoSpec() (videoSpec, bool) {
	if len(m.Routes) > 0 && !slices.Contains(m.Routes, "openai-video") {
		return videoSpec{}, false
	}
	if v := m.VideoProfile; v != nil {
		return v.withDurationDefault(), v.Model == m.ID && v.Listing == m.VideoRoute && v.valid()
	}
	for _, v := range videoSpecs {
		if m.VideoRoute == v.Listing && m.ID == v.Model {
			return v, true
		}
	}
	return videoSpec{}, false
}

func (m model) videoEnabled() bool { _, ok := m.videoSpec(); return ok }

type videoChoice struct {
	videoSpec
	AspectRatios     []string `json:"aspectRatios,omitempty"`
	EstimatedCredits int      `json:"estimatedCredits,omitempty"`
	Reshoot          string   `json:"reshoot,omitempty"`
	Variant          string   `json:"variant"`
	channel          string
}

func videoCatalog(channels []credential) []videoChoice {
	return videoBindings(channels, false)
}

// Closing a model stops new submissions. Existing jobs retain their original
// binding while the token itself is still enabled.
func videoBindings(channels []credential, existingJob bool) []videoChoice {
	out := []videoChoice{}
	for _, t := range channels {
		if t.Disabled {
			continue
		}
		for _, m := range t.Models {
			if m.isDisabled() && !existingJob {
				continue
			}
			if spec, ok := m.videoSpec(); ok {
				binding := fingerprint("video", t.ID, spec.Listing, m.ID)
				variant := binding
				if !existingJob && m.VideoProfile != nil {
					variant = fingerprint(binding, spec)
				}
				out = append(out, videoChoice{videoSpec: spec, Variant: variant, channel: t.ID})
			}
		}
	}
	return out
}

type videoInput struct {
	Variant    string `json:"variant"`
	Prompt     string `json:"prompt"`
	Seconds    int    `json:"seconds"`
	Resolution string `json:"resolution"`
	Ratio      string `json:"ratio"`
	Audio      *bool  `json:"audio,omitempty"`
}

// Keep the multipart boundary together with the encoded body.
type videoPayload struct {
	data        []byte
	contentType string
}

func (v videoSpec) payload(in videoInput) (videoPayload, error) {
	return v.videoBody(in, "", nil)
}

func (v videoSpec) validateInput(in videoInput) error {
	if !v.valid() {
		return errors.New("视频协议配置无效")
	}
	if strings.TrimSpace(in.Prompt) == "" || len(in.Prompt) > 16000 {
		return errors.New("请填写有效的视频描述")
	}
	options := v.durationOptions()
	seconds := options.choices(60)
	if !slices.Contains(seconds, in.Seconds) {
		if options.values != nil {
			labels := make([]string, len(seconds))
			for i, n := range seconds {
				labels[i] = strconv.Itoa(n)
			}
			return fmt.Errorf("%s 不支持时长 %d 秒，可选时长为 %s 秒", v.Model, in.Seconds, strings.Join(labels, "、"))
		}
		return fmt.Errorf("%s 不支持时长 %d 秒，支持 %d–%d 秒，步长 %d 秒", v.Model, in.Seconds, options.Min, seconds[len(seconds)-1], options.Step)
	}
	if !slices.Contains(v.Resolutions, in.Resolution) {
		return fmt.Errorf("%s 不支持该分辨率，可选分辨率为 %s", v.Model, strings.Join(v.Resolutions, "、"))
	}
	if !slices.Contains(v.Ratios, in.Ratio) {
		return fmt.Errorf("%s 不支持该画幅，可选画幅为 %s", v.Model, strings.Join(v.Ratios, "、"))
	}
	if in.Audio != nil && !v.Audio {
		return fmt.Errorf("%s 不支持设置音频", v.Model)
	}
	return nil
}

func (v videoSpec) videoBody(in videoInput, referenceURL string, clip io.Reader) (videoPayload, error) {
	if err := v.validateInput(in); err != nil {
		return videoPayload{}, err
	}
	p := v.Protocol
	body := map[string]any{"model": v.Model, "prompt": in.Prompt, "resolution": in.Resolution, p.Ratio: in.Ratio, p.Duration: in.Seconds}
	if p.StringDuration != nil && *p.StringDuration {
		body[p.Duration] = strconv.Itoa(in.Seconds)
	}
	if in.Audio != nil {
		body[p.Audio] = *in.Audio
	}
	if referenceURL != "" {
		body[p.Reference] = []string{referenceURL}
	}
	if p.Format == "multipart" {
		var buf bytes.Buffer
		form := multipart.NewWriter(&buf)
		for key, value := range body {
			if err := form.WriteField(key, fmt.Sprint(value)); err != nil {
				return videoPayload{}, err
			}
		}
		if clip != nil {
			if err := writeVideoPart(form, p.Reference, clip); err != nil {
				return videoPayload{}, err
			}
		}
		if err := form.Close(); err != nil {
			return videoPayload{}, err
		}
		return videoPayload{data: buf.Bytes(), contentType: form.FormDataContentType()}, nil
	}
	data, err := json.Marshal(body)
	return videoPayload{data: data, contentType: "application/json"}, err
}

type videoReply struct {
	Progress *float64 `json:"-"`
	response string
	meta     videoReceipt
	ID       string `json:"id"`
	TaskID   string `json:"task_id"`
	Status   string `json:"status"`
	VideoURL string `json:"video_url"`
	Result   struct {
		Videos []struct {
			URL string `json:"url"`
		} `json:"videos"`
	} `json:"task_result"`
}

func (v videoSpec) resultURL(r videoReply) string {
	if r.Status != "completed" {
		return ""
	}
	if v.Protocol.Result == "video_url" {
		return r.VideoURL
	}
	if v.Protocol.Result == "task_result.videos[0].url" && len(r.Result.Videos) > 0 {
		return r.Result.Videos[0].URL
	}
	return ""
}

var upstreamVideoID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,1000}$`)

func (v videoSpec) jobID(r videoReply) string {
	// Prefer the platform id when both identifiers exist.
	if r.ID == "" && v.Protocol.TaskID {
		r.ID = r.TaskID
	}
	if !upstreamVideoID.MatchString(r.ID) {
		return ""
	}
	return r.ID
}

// Heavy local editing and media work stays bounded separately from upstream requests.
func (s *service) acquireVideoSlot(ctx context.Context, media bool) bool {
	select {
	case s.videoSlots <- struct{}{}:
		return true
	default:
	}
	if !media {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	select {
	case s.videoSlots <- struct{}{}:
		return true
	case <-ctx.Done():
		return false
	}
}

func (s *service) videoRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /video-exports", s.db.required(false, s.submitExport))
	mux.HandleFunc("GET /video-exports/{id}", s.db.required(false, s.getExport))
	mux.HandleFunc("GET /video-exports/{id}/download", s.db.required(false, s.getExport))
	mux.HandleFunc("GET /video-models", func(w http.ResponseWriter, r *http.Request) {
		list, err := s.videoChoices(r.Context(), false)
		var credits int
		if err == nil && len(list) > 0 && s.cfg.RedisAddr != "" {
			err = s.db.pool.QueryRow(r.Context(), "SELECT mira_generation_credits()").Scan(&credits)
		}
		if dbFailed(w, err) {
			return
		}
		for i := range list {
			// Resolve display defaults after binding so legacy queued jobs retain their variant.
			list[i].videoSpec = list[i].withParameterDefaults()
			list[i].AspectRatios = list[i].Ratios
			list[i].EstimatedCredits = credits
			list[i].Reshoot = s.reshootMode(list[i].videoSpec)
			list[i].Protocol = nil
		}
		respond(w, list)
	})
	route := func(pattern string, h func(http.ResponseWriter, *http.Request, user)) {
		mux.HandleFunc(pattern, s.db.required(false, func(w http.ResponseWriter, r *http.Request, u user) {
			w.Header().Set("Cache-Control", "private, no-store")
			if r.PathValue("id") != "" && !localVideoID.MatchString(r.PathValue("id")) {
				http.NotFound(w, r)
				return
			}
			switch pattern {
			case "POST /videos", "POST /videos/{id}/reshoot":
				// A busy response must precede any paid submission.
				select {
				case s.videoSubmissions <- struct{}{}:
					defer func() { <-s.videoSubmissions }()
				default:
					fail(w, 429, "视频提交较多，未提交本次请求，请稍后再试。")
					return
				}
			case "GET /videos/{id}":
				select {
				case s.videoPolls <- struct{}{}:
					defer func() { <-s.videoPolls }()
				default:
					fail(w, 429, "正在查询其他视频，请稍后重新查询。")
					return
				}
			}
			if pattern != "POST /videos" && pattern != "GET /videos/{id}" {
				if !s.acquireVideoSlot(r.Context(), r.Method == http.MethodGet) {
					fail(w, 429, "视频服务忙，请稍后再试。")
					return
				}
				defer func() { <-s.videoSlots }()
			}
			h(w, r, u)
		}))
	}
	route("GET /videos", s.listVideos)
	route("POST /videos", s.submitVideo)
	route("GET /videos/{id}", s.pollVideo)
	route("POST /videos/import", s.importVideo)
	route("GET /videos/{id}/source", s.videoMedia)
	route("GET /videos/{id}/timing", s.videoMedia)
	route("GET /videos/{id}/waveform", s.videoMedia)
	route("GET /videos/{id}/frames/{frame}", s.videoMedia)
	route("GET /videos/{id}/sheets/{sheet}", s.videoMedia)
	route("POST /videos/{id}/trim", s.videoMedia)
	route("POST /videos/{id}/reshoot", s.videoMedia)
	route("POST /videos/{id}/subtitles", s.videoMedia)
	mux.HandleFunc("POST /subtitle-preview", s.db.required(false, s.previewSubtitle))
	if s.cfg.VideoReferenceBase != "" {
		mux.HandleFunc("GET /video-references/{token}/clip.mp4", s.references.serve)
	}
	route("POST /videos/{id}/extract", s.videoMedia)
	route("POST /videos/{id}/export", s.videoMedia)
}
func (s *service) videoChoices(ctx context.Context, existingJob bool) ([]videoChoice, error) {
	if s.cfg.BaseURL != subRouterVideoBase {
		return []videoChoice{}, nil
	}
	channels, err := s.db.channels(ctx, false)
	return videoBindings(channels, existingJob), err
}
func (s *service) findVideo(w http.ResponseWriter, r *http.Request, variant string, existingJob bool) (videoChoice, bool) {
	list, err := s.videoChoices(r.Context(), existingJob)
	if !dbFailed(w, err) {
		for _, c := range list {
			if c.Variant == variant {
				return c, true
			}
		}
		fail(w, 409, "视频通道已变更或未启用，请核对后台配置。")
	}
	return videoChoice{}, false
}
func (s *service) videoKey(ctx context.Context, c videoChoice, existingJob bool) (string, error) {
	var key string
	var current model
	// Recheck the exact enabled binding. The public catalog never selects credentials.
	err := s.db.pool.QueryRow(ctx, `SELECT t.secret,m.definition FROM mira_tokens t JOIN mira_models m ON m.token_id=t.id
 WHERE t.id=$1 AND NOT `+disabledSQL+` AND m.model_id=$2 AND m.definition->>'video_route'=$3
 AND ($4 OR m.configured)`, c.channel, c.Model, c.Listing, existingJob).Scan(&key, &current)
	if err != nil {
		return "", videoIssue("binding")
	}
	if !existingJob {
		spec, ok := current.videoSpec()
		if !ok || current.isDisabled() || fingerprint(spec) != fingerprint(c.videoSpec) {
			return "", videoIssue("binding")
		}
	}
	return key, nil
}
func (s *service) videoCall(ctx context.Context, c videoChoice, id string, body videoPayload) (videoReply, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	key, err := s.videoKey(ctx, c, id != "")
	if err != nil {
		return videoReply{}, err
	}
	return s.callVideoAPI(ctx, key, id, body)
}
func (s *service) callVideoAPI(ctx context.Context, key, id string, body videoPayload) (videoReply, error) {
	var out videoReply
	method, path := "POST", "/videos"
	if id != "" {
		if !upstreamVideoID.MatchString(id) {
			return out, errors.New("invalid job")
		}
		method, path = "GET", path+"/"+id
	}
	ctx, cancel := context.WithTimeout(ctx, 50*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, s.cfg.BaseURL+path, bytes.NewReader(body.data))
	if err != nil {
		return out, videoIssue("request")
	}
	if method == "POST" {
		req.Header.Set("Content-Type", body.contentType)
	}
	req.Header.Set("Authorization", "Bearer "+key)
	res, err := s.client.Do(req)
	if err != nil {
		return out, videoIssue(issueCode(err))
	}
	defer res.Body.Close()
	err = out.decodeWithKey(res, key)
	return out, err
}

type videoInfo struct {
	Progress   *float64      `json:"progress,omitempty"`
	Seconds    int           `json:"seconds,omitempty"`
	Resolution string        `json:"resolution,omitempty"`
	Ratio      string        `json:"ratio,omitempty"`
	Receipt    *videoReceipt `json:"receipt,omitempty"`
	LastQuery  *videoReceipt `json:"last_query,omitempty"`
	ID         string        `json:"id"`
	Name       string        `json:"name"`
	Status     string        `json:"status"`
	Created    int64         `json:"created"`
	Frames     int           `json:"frames,omitempty"`
	Width      int           `json:"width,omitempty"`
	Height     int           `json:"height,omitempty"`
}
type videoRecord struct {
	Managed                bool                 `json:"managed,omitempty"`
	Prompt                 string               `json:"prompt,omitempty"`
	ProviderElapsedSeconds *int64               `json:"provider_elapsed_seconds,omitempty"`
	Spec                   *videoSpec           `json:"spec,omitempty"`
	Info                   videoInfo            `json:"info"`
	Variant                string               `json:"variant,omitempty"`
	Parameters             generationParameters `json:"parameters,omitzero"`
	UpstreamID             string               `json:"-"`
}

var localVideoID = regexp.MustCompile(`^[a-f0-9]{48}$`)

func (s *service) videoDir(u user, id string) string {
	return filepath.Join(s.db.dir, "videos", fingerprint("owner", u.ID), id)
}

// Keep the public status (including unknown and in_progress) in info. The
// queue phase describes what the dispatcher should do next.
func (rec videoRecord) phase() string {
	switch rec.Info.Status {
	case "submitting":
		return "sending"
	case "queued":
		if rec.UpstreamID == "" {
			return "queued"
		}
		return "polling"
	case "in_progress":
		return "polling"
	case "completed":
		return "done"
	default:
		return "failed"
	}
}

func (rec videoRecord) failure() string {
	if d := rec.Info.LastQuery; d != nil {
		return d.Message
	}
	if d := rec.Info.Receipt; d != nil {
		return d.Message
	}
	return ""
}

// One insert publishes both the video metadata and (when managed) the work.
func (db *store) insertVideo(ctx context.Context, uid string, rec videoRecord, c videoChoice, body videoPayload) error {
	var payload any
	if rec.Managed {
		payload = jobPayload(body.contentType, body.data)
	}
	_, err := db.pool.Exec(ctx, `INSERT INTO mira_generation_jobs
 (id,user_id,kind,phase,channel,selection,content_type,payload,result,upstream_id,error,created_at)
 VALUES ($1,$2,'video',$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
		rec.Info.ID, uid, rec.phase(), c.channel, c.Variant, body.contentType, payload, rec, rec.UpstreamID, rec.failure(), time.UnixMilli(rec.Info.Created))
	return err
}

func (db *store) insertClip(ctx context.Context, uid string, info videoInfo) error {
	return db.insertVideo(ctx, uid, videoRecord{Info: info}, videoChoice{}, videoPayload{})
}

// Frame, waveform and export requests need only the public clip metadata.
func (db *store) completedVideo(ctx context.Context, uid, id string) (videoInfo, error) {
	var info videoInfo
	err := db.pool.QueryRow(ctx, `SELECT result->'info' FROM mira_generation_jobs
 WHERE id=$1 AND user_id=$2 AND kind='video' AND phase='done'`, id, uid).Scan(&info)
	return info, err
}

func (db *store) readVideo(ctx context.Context, uid, id string) (videoRecord, error) {
	var rec videoRecord
	err := db.pool.QueryRow(ctx, `SELECT result,upstream_id FROM mira_generation_jobs
 WHERE id=$1 AND user_id=$2 AND kind='video' AND result ? 'info'`, id, uid).Scan(&rec, &rec.UpstreamID)
	return rec, err
}

// Only direct-mode requests write without a worker lease.
func (db *store) saveVideo(ctx context.Context, uid string, rec videoRecord) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	tag, err := db.pool.Exec(ctx, `UPDATE mira_generation_jobs SET phase=$3,result=$4,upstream_id=$5,error=$6,
 payload=NULL,updated_at=now(),attempts=attempts+1,
 due_at=now()+interval '4 seconds',dispatch_at=now()+interval '4 seconds'
 WHERE id=$1 AND user_id=$2 AND kind='video' AND NOT (result @> '{"managed":true}')`, rec.Info.ID, uid, rec.phase(), rec, rec.UpstreamID, rec.failure())
	if err == nil && tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return err
}

// The canvas asks for just its video nodes. Keep cover bytes out of job
// metadata, workspace saves, and the unfiltered video picker.
func (s *service) listVideoNodes(w http.ResponseWriter, r *http.Request, u user, ids []string) {
	if len(ids) > 24 || slices.ContainsFunc(ids, func(id string) bool { return !localVideoID.MatchString(id) }) {
		fail(w, 400, "视频节点列表无效。")
		return
	}
	type node struct {
		videoInfo
		Poster string `json:"poster,omitempty"`
	}
	infos, err := queryList[videoInfo](r.Context(), s.db.pool, `SELECT result->'info' FROM mira_generation_jobs
 WHERE user_id=$1 AND kind='video' AND result ? 'info' AND id=ANY($2::text[]) ORDER BY array_position($2::text[],id)`, u.ID, ids)
	if dbFailed(w, err) {
		return
	}
	list := make([]node, 0, len(infos))
	for _, info := range infos {
		if r.Context().Err() != nil {
			return
		}
		item := node{videoInfo: info}
		if info.Status == "completed" {
			dir := s.videoDir(u, info.ID)
			if s.db.mirror != nil {
				if err := s.db.ensureMedia(r.Context(), filepath.Join(dir, "poster.jpg")); err != nil {
					_ = s.db.ensureMedia(r.Context(), filepath.Join(dir, "source.mp4"))
				}
			}
			item.Poster = videoPoster(r.Context(), dir)
		}
		list = append(list, item)
	}
	respond(w, list)
}

func (s *service) listVideos(w http.ResponseWriter, r *http.Request, u user) {
	if query := r.URL.Query(); query.Has("ids") {
		s.listVideoNodes(w, r, u, strings.Split(query.Get("ids"), ","))
		return
	}
	list, err := queryList[videoInfo](r.Context(), s.db.pool, `SELECT result->'info' FROM mira_generation_jobs
 WHERE user_id=$1 AND kind='video' AND result ? 'info' ORDER BY created_at DESC,id`, u.ID)
	if !dbFailed(w, err) {
		respond(w, list)
	}
}

func (s *service) submitVideo(w http.ResponseWriter, r *http.Request, u user) {
	var in videoInput
	if !decode(w, r, &in) {
		return
	}
	c, ok := s.findVideo(w, r, in.Variant, false)
	if !ok {
		return
	}
	body, err := c.payload(in)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	s.submitVideoJob(w, r, u, c, in, body)
}

func (s *service) submitVideoJob(w http.ResponseWriter, r *http.Request, u user, c videoChoice, in videoInput, body videoPayload) {
	rec := videoRecord{Prompt: in.Prompt, Spec: &c.videoSpec, Variant: fingerprint("video", c.channel, c.Listing, c.Model), Info: videoInfo{
		ID: randomID(), Name: c.Provider + " · " + c.Model, Created: time.Now().UnixMilli(), Status: "submitting",
		Seconds: in.Seconds, Resolution: in.Resolution, Ratio: in.Ratio,
	}}
	if s.cfg.RedisAddr != "" {
		rec.Managed = true
		rec.Info.Status = "queued"
	}
	rec.Parameters.Submit = generationSubmit("/videos", body.contentType, body.data, "")
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 15*time.Second)
	defer cancel()
	if s.db.insertVideo(ctx, u.ID, rec, c, body) != nil {
		fail(w, 500, "视频任务保存未确认，请核对任务记录。")
		return
	}
	if rec.Managed {
		accepted(w, rec.Info)
		return
	}
	s.sendVideo(context.WithoutCancel(r.Context()), c, body, &rec)
	if s.db.saveVideo(r.Context(), u.ID, rec) != nil {
		fail(w, 500, "任务回执保存失败，请核对上游记录，勿重复提交。")
		return
	}
	respond(w, rec.Info)
}

func (s *service) sendVideo(ctx context.Context, c videoChoice, body videoPayload, rec *videoRecord) {
	start := time.Now()
	out, err := s.videoCall(ctx, c, "", body)
	rec.submitted(c.videoSpec, out, err, start)
	exchange := rec.Parameters.Submit
	if exchange == nil {
		exchange = generationSubmit("/videos", body.contentType, body.data, "")
		rec.Parameters.Submit = exchange
	}
	exchange.HTTP, exchange.Response, exchange.Error = out.meta.HTTP, out.response, rec.Info.Receipt.Message
}

var polling sync.Map

func (s *service) pollVideo(w http.ResponseWriter, r *http.Request, u user) {
	dir := s.videoDir(u, r.PathValue("id"))
	if _, busy := polling.LoadOrStore(dir, true); busy {
		fail(w, 409, "正在查询或下载此任务，请稍后刷新。")
		return
	}
	defer polling.Delete(dir)
	rec, err := s.db.readVideo(r.Context(), u.ID, r.PathValue("id"))
	if errors.Is(err, pgx.ErrNoRows) {
		http.NotFound(w, r)
		return
	}
	if dbFailed(w, err) {
		return
	}
	if rec.Managed || (rec.Info.Status != "queued" && rec.Info.Status != "in_progress") {
		respond(w, rec.Info)
		return
	}
	c, ok := s.findVideo(w, r, rec.Variant, true)
	if !ok {
		return
	}
	if !upstreamVideoID.MatchString(rec.UpstreamID) {
		fail(w, 409, "任务编号异常。")
		return
	}
	s.refreshVideo(r.Context(), dir, &rec, c)
	if s.db.saveVideo(r.Context(), u.ID, rec) != nil {
		fail(w, 500, "保存任务状态失败。")
		return
	}
	if d := rec.Info.LastQuery; d.Code != "ok" && d.Code != "failed" {
		fail(w, 502, d.Message+"。可稍后重新查询，请勿重复生成。")
		return
	}
	respond(w, rec.Info)
}

func (s *service) refreshVideo(ctx context.Context, dir string, rec *videoRecord, c videoChoice) {
	// Keep the original response mapping when a route is edited mid-job.
	if v := rec.Spec; v != nil && v.valid() && v.Listing == c.Listing && v.Model == c.Model {
		c.videoSpec = *v
	}
	start := time.Now()
	out, err := s.videoCall(ctx, c, rec.UpstreamID, videoPayload{})
	var download videoDownloader
	if err == nil && c.useContent(rec.UpstreamID, out) {
		download.content = func(ctx context.Context) (*http.Response, error) {
			key, err := s.videoKey(ctx, c, true)
			if err != nil {
				return nil, err
			}
			return s.videoContent(ctx, rec.UpstreamID, key)
		}
	}
	if err == nil && out.Status == "completed" {
		err = os.MkdirAll(dir, 0700)
	}
	rec.queried(ctx, dir, c.videoSpec, out, err, start, download)
	rec.Parameters.Query = &generationExchange{Method: "GET", Path: "/videos/" + rec.UpstreamID, HTTP: out.meta.HTTP, Response: out.response, Error: rec.Info.LastQuery.Message}
	if rec.Info.Status == "completed" || rec.Info.Status == "failed" {
		rec.ProviderElapsedSeconds = s.videoTaskElapsed(ctx, c, rec.UpstreamID, rec.Info.Status)
	}
}

// A failed GET must never erase the original submission receipt or the ID needed to query again.
func (rec *videoRecord) queried(ctx context.Context, dir string, spec videoSpec, out videoReply, err error, start time.Time, download videoDownloader) {
	stage, code := "poll", "ok"
	switch {
	case err != nil:
		code = issueCode(err)
	case out.Status == "queued", out.Status == "in_progress":
	case out.Status == "failed":
		code = "failed"
	case out.Status == "completed":
		clip := rec.Info
		if err := download.save(ctx, dir, spec.resultURL(out), &clip, &out.meta); err != nil {
			stage, code = "download", issueCode(err)
		} else {
			rec.Info = clip
		}
	default:
		code = "status"
	}
	out.meta.finish(stage, code, start)
	rec.Info.LastQuery = &out.meta
	if code == "ok" || code == "failed" {
		rec.Info.Status = out.Status
		if out.Progress != nil && (rec.Info.Progress == nil || *out.Progress > *rec.Info.Progress) {
			rec.Info.Progress = out.Progress
		}
		if out.Status == "completed" {
			done := 100.0
			rec.Info.Progress = &done
		}
	}
}
