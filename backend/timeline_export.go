package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type exportSource struct {
	SourceID, SourceURL string
	Edits               map[string]string
}

type exportClip struct {
	exportSource
	Style                            *subtitleStyle
	SourceKey, Text                  string
	Start, Duration, TrimIn, TrimOut float64
	Speed, Volume                    *float64
}

type exportTrack struct {
	Type    string
	Volume  *float64
	Clips   []exportClip
	Source  *exportSource
	Sources map[string]exportSource
}

type exportRequest struct {
	Resolution string
	FPS        int
	Timeline   struct{ Tracks []exportTrack }
}

type renderClip struct {
	dir                    string
	info                   videoInfo
	edits                  map[string]string
	in, out, speed, volume float64
	first, end             int
}

type renderPlan struct {
	width, height, fps, frames int
	clips                      []renderClip
	captions                   []exportClip
}

func (src exportSource) valid() bool {
	return localVideoID.MatchString(src.SourceID) && src.SourceURL == "/api/mira/videos/"+src.SourceID+"/source"
}

func valueOrOne(v *float64) float64 {
	if v == nil {
		return 1
	}
	return *v
}

func exportSize(resolution string) (int, int) {
	switch resolution {
	case "720p":
		return 1280, 720
	case "1080p":
		return 1920, 1080
	default:
		return 0, 0
	}
}

func (s *service) planExport(ctx context.Context, u user, req exportRequest) (renderPlan, error) {
	p := renderPlan{fps: req.FPS}
	if p.fps == 0 {
		p.fps = 30
	}
	if p.fps < 1 || p.fps > 60 {
		return p, errors.New("帧率须为 1 到 60 的整数。")
	}
	p.width, p.height = exportSize(req.Resolution)
	if p.width == 0 {
		return p, errors.New("分辨率仅支持 720p 或 1080p。")
	}
	tracks := make(map[string]exportTrack)
	for _, t := range req.Timeline.Tracks {
		if tracks[t.Type].Type != "" || (t.Type != "video" && t.Type != "audio" && t.Type != "subtitle") {
			return p, errors.New("时间轴轨道重复或类型无效。")
		}
		tracks[t.Type] = t
	}
	video, audio := tracks["video"], tracks["audio"].Clips
	trackVolume := valueOrOne(tracks["audio"].Volume)
	if trackVolume < 0 || trackVolume > 2 {
		return p, errors.New("整轨音量须在 0 到 2 之间。")
	}
	p.captions = tracks["subtitle"].Clips
	if len(video.Clips) < 1 || len(video.Clips) > 20 || len(video.Sources) > 20 || len(p.captions) > 300 {
		return p, errors.New("请导出 1 到 20 个视频片段，字幕最多 300 条。")
	}
	if len(audio) > 0 && len(audio) != len(video.Clips) {
		return p, errors.New("音轨与视频片段数量不一致。")
	}
	for _, src := range video.Sources {
		if !src.valid() {
			return p, errors.New("视频素材地址无效。")
		}
	}
	var duration float64
	var replacements int
	for i, c := range video.Clips {
		src := c.exportSource
		if video.Sources != nil {
			src = video.Sources[c.SourceKey]
		} else if video.Source != nil {
			src = *video.Source
		}
		if !c.valid() || !src.valid() || src.SourceID != c.SourceID {
			return p, fmt.Errorf("片段 %d 的素材地址无效，仅支持当前账号的视频。", i+1)
		}
		dir := s.videoDir(u, c.SourceID)
		info, err := s.db.completedVideo(ctx, u.ID, c.SourceID)
		if err != nil || info.ID != c.SourceID || info.Status != "completed" {
			return p, fmt.Errorf("片段 %d 的原视频不存在或尚未就绪。", i+1)
		}
		speed, volume := valueOrOne(c.Speed), valueOrOne(c.Volume)
		if len(audio) > 0 {
			a := audio[i]
			if !a.valid() || a.SourceID != c.SourceID || math.Abs(a.Start-c.Start) > 0.001 || math.Abs(a.TrimIn-c.TrimIn) > 0.001 || math.Abs(a.TrimOut-c.TrimOut) > 0.001 {
				return p, fmt.Errorf("片段 %d 的音轨与视频不匹配。", i+1)
			}
			if volume == 1 {
				volume = valueOrOne(a.Volume)
			}
			if valueOrOne(a.Volume) < 0 || valueOrOne(a.Volume) > 2 {
				return p, errors.New("音频片段音量须在 0% 到 200% 之间。")
			}
		}
		if speed < 0.25 || speed > 4 || volume < 0 || volume > 2 {
			return p, fmt.Errorf("片段 %d 的速度须在 0.25 到 4 倍之间，音量须在 0%% 到 200%% 之间。", i+1)
		}
		length := (c.TrimOut - c.TrimIn) / speed
		if c.TrimIn < 0 || c.TrimOut > 60.1 || length <= 0 || math.Abs(c.Duration-length) > 0.001 || math.Abs(c.Start-duration) > 0.001 {
			return p, fmt.Errorf("片段 %d 的入点、出点、时长或衔接位置无效。", i+1)
		}
		duration += length
		if duration > 300.000001 {
			return p, errors.New("导出总时长不能超过 5 分钟。")
		}
		end := int(math.Round(duration * float64(p.fps)))
		replacements += len(src.Edits)
		if replacements > 32 {
			return p, errors.New("导出包含的替换帧过多，最多 32 帧。")
		}
		for frame, asset := range src.Edits {
			_, ok := parseFrame(frame, info.Frames)
			name, local := strings.CutPrefix(asset, assetPrefix)
			if !ok || !(local && assetName.MatchString(name) || strings.HasPrefix(asset, "data:image/png;base64,") || strings.HasPrefix(asset, "data:image/jpeg;base64,")) {
				return p, errors.New("替换帧编号或图片地址无效。")
			}
		}
		// Round cumulative boundaries so fractional frames never accumulate drift.
		if end == p.frames {
			return p, fmt.Errorf("片段 %d 在当前帧率下不足一帧，请提高帧率或延长片段。", i+1)
		}
		p.clips = append(p.clips, renderClip{
			dir: dir, info: info, edits: src.Edits, in: c.TrimIn, out: c.TrimOut,
			speed: speed, volume: volume * trackVolume, first: p.frames, end: end,
		})
		p.frames = end
	}
	var last float64
	for i, c := range p.captions {
		if !c.Style.valid() {
			return p, fmt.Errorf("第 %d 条字幕样式无效，请检查字体、字号和颜色。", i+1)
		}
		if (c.SourceURL != "" && !c.valid()) || c.Start < 0 || c.Start < last-0.000001 || c.Duration <= 0 || c.Start+c.Duration > duration+0.000001 || strings.TrimSpace(c.Text) == "" || utf8.RuneCountInString(c.Text) > 240 {
			return p, fmt.Errorf("第 %d 条字幕时间或内容无效，请检查字幕是否重叠或超长。", i+1)
		}
		last = c.Start + c.Duration
	}
	return p, nil
}

type timelineExports struct {
	sync.Mutex
	jobs map[string]*exportJob
}

type exportJob struct {
	ID       string `json:"id"`
	Status   string `json:"status"`
	Progress int    `json:"progress"`
	Error    string `json:"error,omitempty"`
	owner    string
	file     *os.File
	size     int64
}

func (s *service) submitExport(w http.ResponseWriter, r *http.Request, u user) {
	if !s.acquireVideoSlot(r.Context(), true) {
		fail(w, 429, "视频服务忙，请稍后再试。")
		return
	}
	defer func() { <-s.videoSlots }()
	var req exportRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 24<<20))
	if dec.Decode(&req) != nil || dec.Decode(&struct{}{}) != io.EOF {
		fail(w, 400, "时间轴 JSON 无效或超过 24 MB。")
		return
	}
	plan, err := s.planExport(r.Context(), u, req)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if s.db.mirror != nil {
		for _, clip := range plan.clips {
			if s.db.ensureMedia(r.Context(), filepath.Join(clip.dir, "source.mp4")) != nil {
				fail(w, 503, "无法读取视频素材。")
				return
			}
			for _, src := range clip.edits {
				if name, ok := strings.CutPrefix(src, assetPrefix); ok && s.db.ensureMedia(r.Context(), filepath.Join(s.db.workspaceDir(u), name)) != nil {
					fail(w, 503, "无法读取替换帧。")
					return
				}
			}
		}
	}
	e := &s.exports
	e.Lock()
	if e.jobs == nil {
		e.jobs = make(map[string]*exportJob)
	}
	running := 0
	for _, job := range e.jobs {
		if job.Status == "running" {
			running++
			if job.owner == u.ID {
				e.Unlock()
				fail(w, 429, "已有导出任务正在进行，请等待完成。")
				return
			}
		}
	}
	if running >= 2 || len(e.jobs) >= 24 {
		e.Unlock()
		fail(w, 429, "导出服务繁忙，请稍后重试。")
		return
	}
	job := &exportJob{ID: randomID(), Status: "running", owner: u.ID}
	e.jobs[job.ID] = job
	initial := *job
	e.Unlock()
	go e.run(job, plan, s.db.workspaceDir(u))
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, no-store")
	w.WriteHeader(http.StatusAccepted)
	json.NewEncoder(w).Encode(initial)
}

func (e *timelineExports) run(job *exportJob, p renderPlan, assets string) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	file, size, err := p.render(ctx, assets, func(percent int) {
		e.Lock()
		job.Progress = max(job.Progress, min(percent, 99))
		e.Unlock()
	})
	lifetime := 30 * time.Minute
	e.Lock()
	if err != nil {
		lifetime = time.Minute
		job.Status, job.Error = "failed", err.Error()
		if ctx.Err() != nil {
			job.Error = "导出超时，请缩短时间轴或降低分辨率。"
		}
	} else {
		job.Status, job.Progress, job.file, job.size = "completed", 100, file, size
	}
	e.Unlock()
	time.AfterFunc(lifetime, func() {
		e.Lock()
		delete(e.jobs, job.ID)
		e.Unlock()
		if file != nil {
			file.Close()
		}
	})
}

func (s *service) getExport(w http.ResponseWriter, r *http.Request, u user) {
	w.Header().Set("Cache-Control", "private, no-store")
	e := &s.exports
	e.Lock()
	job := e.jobs[r.PathValue("id")]
	if job == nil || job.owner != u.ID {
		e.Unlock()
		fail(w, 404, "导出任务不存在或已过期，请重新导出。")
		return
	}
	snapshot := *job
	e.Unlock()
	if !strings.HasSuffix(r.URL.Path, "/download") {
		respond(w, snapshot)
		return
	}
	if snapshot.file == nil {
		fail(w, 409, "导出未完成，暂时无法下载。")
		return
	}
	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Content-Disposition", `attachment; filename="timeline.mp4"`)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "timeline.mp4", time.Time{}, io.NewSectionReader(snapshot.file, 0, snapshot.size))
}
