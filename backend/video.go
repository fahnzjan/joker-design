package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
)

// Protocol settings belong to the token's model definition. Public choices
// carry capabilities only. A nil protocol is never used for submission.
type videoSpec struct {
	Listing     string         `json:"listing"`
	Provider    string         `json:"provider"`
	Model       string         `json:"model"`
	Min         int            `json:"min"`
	Max         int            `json:"max"`
	Resolutions []string       `json:"resolutions"`
	Ratios      []string       `json:"ratios"`
	Audio       bool           `json:"audio"`
	FixedAudio  bool           `json:"fixed_audio,omitempty"`
	Protocol    *videoProtocol `json:"protocol,omitempty"`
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

func (v videoSpec) valid() bool {
	p := v.Protocol
	return listingNumber.MatchString(v.Listing) && validName(v.Provider) && strings.TrimSpace(v.Provider) == v.Provider &&
		!sensitiveField.MatchString(v.Provider) && publicModelName.MatchString(v.Model) && !sensitiveField.MatchString(v.Model) &&
		v.Min > 0 && v.Min <= v.Max && v.Max <= 60 && validOptions(v.Resolutions, parameter) && validOptions(v.Ratios, aspect) &&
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
	Reshoot string `json:"reshoot,omitempty"`
	Variant string `json:"variant"`
	channel string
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
	if strings.TrimSpace(in.Prompt) == "" || len(in.Prompt) > 16000 || in.Seconds < v.Min || in.Seconds > v.Max ||
		!slices.Contains(v.Resolutions, in.Resolution) || !slices.Contains(v.Ratios, in.Ratio) || in.Audio != nil && !v.Audio {
		return errors.New("请检查视频描述、时长、分辨率、画幅和音频选项")
	}
	if !v.valid() {
		return errors.New("视频协议配置无效")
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

// Only media reads can wait for a worker. Job submissions keep their
// immediate busy response and must never be retried automatically.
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
		if !dbFailed(w, err) {
			for i := range list {
				list[i].Reshoot = s.reshootMode(list[i].videoSpec)
				list[i].Protocol = nil
			}
			respond(w, list)
		}
	})
	route := func(pattern string, h func(http.ResponseWriter, *http.Request, user)) {
		mux.HandleFunc(pattern, s.db.required(false, func(w http.ResponseWriter, r *http.Request, u user) {
			w.Header().Set("Cache-Control", "private, no-store")
			if r.PathValue("id") != "" && !localVideoID.MatchString(r.PathValue("id")) {
				http.NotFound(w, r)
				return
			}
			media := strings.HasPrefix(pattern, "GET /videos/{id}/") || pattern == "GET /videos" && r.URL.Query().Has("ids")
			if !s.acquireVideoSlot(r.Context(), media) {
				fail(w, 429, "视频服务忙，请稍后再试。")
				return
			}
			defer func() { <-s.videoSlots }()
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
	Prompt                 string     `json:"prompt,omitempty"`
	ProviderElapsedSeconds *int64     `json:"provider_elapsed_seconds,omitempty"`
	Spec                   *videoSpec `json:"spec,omitempty"`
	Info                   videoInfo
	Variant                string
	UpstreamID             string
}

var localVideoID = regexp.MustCompile(`^[a-f0-9]{48}$`)

func (s *service) videoDir(u user, id string) string {
	return filepath.Join(s.db.dir, "videos", fingerprint("owner", u.ID), id)
}
func saveVideo(dir string, rec videoRecord) error {
	return writeFile(filepath.Join(dir, "job.json"), func(w io.Writer) error { return json.NewEncoder(w).Encode(rec) })
}
func readVideo(dir string) (videoRecord, error) {
	var rec videoRecord
	data, err := os.ReadFile(filepath.Join(dir, "job.json"))
	if err == nil {
		err = json.Unmarshal(data, &rec)
	}
	return rec, err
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
	list := make([]node, 0, len(ids))
	seen := make(map[string]bool)
	for _, id := range ids {
		if r.Context().Err() != nil {
			return
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		dir := s.videoDir(u, id)
		rec, err := readVideo(dir)
		if err != nil || rec.Info.ID != id {
			continue
		}
		item := node{videoInfo: rec.Info}
		if rec.Info.Status == "completed" {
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
	entries, err := os.ReadDir(s.videoDir(u, ""))
	if err != nil && !os.IsNotExist(err) {
		fail(w, 500, "视频列表读取失败。")
		return
	}
	list := []videoInfo{}
	for _, entry := range entries {
		if !localVideoID.MatchString(entry.Name()) {
			continue
		}
		rec, err := readVideo(s.videoDir(u, entry.Name()))
		if err == nil {
			list = append(list, rec.Info)
		}
	}
	slices.SortFunc(list, func(a, b videoInfo) int { return int(b.Created - a.Created) })
	respond(w, list)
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
	dir := s.videoDir(u, rec.Info.ID)
	if os.MkdirAll(dir, 0700) != nil || saveVideo(dir, rec) != nil {
		fail(w, 500, "无法保存视频任务，未提交。")
		return
	}
	exchange := generationSubmit("/videos", body.contentType, body.data, "")
	saveVideoExchange(dir, exchange)
	// Never replay a paid POST. Persist the returned ID even if the browser disconnects.
	start := time.Now()
	out, err := s.videoCall(context.WithoutCancel(r.Context()), c, "", body)
	rec.submitted(c.videoSpec, out, err, start)
	exchange.HTTP, exchange.Response, exchange.Error = out.meta.HTTP, out.response, rec.Info.Receipt.Message
	saveVideoExchange(dir, exchange)
	if saveVideo(dir, rec) != nil {
		fail(w, 500, "任务回执保存失败，请核对上游记录，勿重复提交。")
		return
	}
	respond(w, rec.Info)
}

var polling sync.Map

func (s *service) pollVideo(w http.ResponseWriter, r *http.Request, u user) {
	dir := s.videoDir(u, r.PathValue("id"))
	if _, busy := polling.LoadOrStore(dir, true); busy {
		fail(w, 409, "正在查询或下载此任务，请稍后刷新。")
		return
	}
	defer polling.Delete(dir)
	rec, err := readVideo(dir)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if rec.Info.Status != "queued" && rec.Info.Status != "in_progress" {
		respond(w, rec.Info)
		return
	}
	c, ok := s.findVideo(w, r, rec.Variant, true)
	if !ok {
		return
	}
	// Keep the original response mapping when a route is edited mid-job.
	if v := rec.Spec; v != nil && v.valid() && v.Listing == c.Listing && v.Model == c.Model {
		c.videoSpec = *v
	}
	if !upstreamVideoID.MatchString(rec.UpstreamID) {
		fail(w, 409, "任务编号异常。")
		return
	}
	start := time.Now()
	out, err := s.videoCall(r.Context(), c, rec.UpstreamID, videoPayload{})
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
	rec.queried(r.Context(), dir, c.videoSpec, out, err, start, download)
	saveVideoExchange(dir, &generationExchange{Method: "GET", Path: "/videos/" + rec.UpstreamID, HTTP: out.meta.HTTP, Response: out.response, Error: rec.Info.LastQuery.Message})
	if rec.Info.Status == "completed" || rec.Info.Status == "failed" {
		rec.ProviderElapsedSeconds = s.videoTaskElapsed(r.Context(), c, rec.UpstreamID, rec.Info.Status)
	}
	if saveVideo(dir, rec) != nil {
		fail(w, 500, "保存任务状态失败。")
		return
	}
	if d := rec.Info.LastQuery; d.Code != "ok" && d.Code != "failed" {
		fail(w, 502, d.Message+"。可稍后重新查询，请勿重复生成。")
		return
	}
	respond(w, rec.Info)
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
	}
}
