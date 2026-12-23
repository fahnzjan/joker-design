package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image/png"
	"math"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTimelineExport(t *testing.T) {
	s := service{db: fixtureStore(t), videoSlots: make(chan struct{}, 2)}
	owner := user{ID: "u1"}
	var clips []map[string]any
	var audio []map[string]any
	sources := map[string]any{}
	for i, tint := range []string{"red", "lime", "blue"} {
		info := videoInfo{ID: randomID(), Status: "completed"}
		dir := s.videoDir(owner, info.ID)
		must(t, os.MkdirAll(dir, 0700))
		path := filepath.Join(dir, "source.mp4")
		args := []string{"-f", "lavfi", "-i", fmt.Sprintf("color=black:s=320x180:r=%d:d=0.2[v];color=%s:s=320x180:r=%d:d=2[c];[v][c]concat=n=2:v=1:a=0", 15+i*5, tint, 15+i*5)}
		if i != 1 {
			args = append(args, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.2", "-c:a", "aac")
		}
		_, err := mediaTool(t.Context(), "ffmpeg", append(args, "-c:v", "libx264", path)...)
		must(t, err)
		must(t, probeVideo(t.Context(), path, &info))
		must(t, s.db.insertClip(t.Context(), owner.ID, info))
		key := fmt.Sprintf("source-%d", i)
		url := "/api/mira/videos/" + info.ID + "/source"
		speed := []float64{2, .5, 1}[i]
		clip := map[string]any{"id": key, "sourceId": info.ID, "sourceKey": key, "sourceUrl": url, "start": i, "duration": 1, "speed": speed, "trimIn": .2, "trimOut": .2 + speed, "volume": []float64{2, 1, .5}[i]}
		sources[key] = map[string]any{"sourceId": info.ID, "sourceUrl": url}
		clips = append(clips, clip)
		audio = append(audio, clip)
	}
	caption := "MP4 sample"
	face, closeFont := subtitleFont("sans")
	if glyph, err := face.GlyphIndex(nil, '中'); err == nil && glyph != 0 {
		caption = "中文字幕"
	}
	closeFont()
	req := map[string]any{"resolution": "720p", "timeline": map[string]any{"tracks": []any{
		map[string]any{"type": "video", "clips": clips, "sources": sources},
		map[string]any{"type": "audio", "volume": .5, "clips": audio},
		map[string]any{"type": "subtitle", "clips": []any{
			map[string]any{"text": caption, "start": .3, "duration": .35},
			map[string]any{"text": "test", "start": .9, "duration": .6},
		}},
	}}}
	submit := func(u user) (int, exportJob) {
		data, err := json.Marshal(req)
		must(t, err)
		w := httptest.NewRecorder()
		s.submitExport(w, httptest.NewRequest("POST", "/video-exports", bytes.NewReader(data)), u)
		var job exportJob
		if w.Code == 202 {
			must(t, json.Unmarshal(w.Body.Bytes(), &job))
		}
		return w.Code, job
	}
	other := user{ID: "different"}
	if code, _ := submit(other); code != 400 {
		t.Fatal("foreign source accepted")
	}
	url := clips[0]["sourceUrl"]
	clips[0]["sourceUrl"] = "https://example.org/movie.mp4"
	if code, _ := submit(owner); code != 400 {
		t.Fatal("remote source accepted")
	}
	clips[0]["sourceUrl"] = url
	code, job := submit(owner)
	if code != 202 || !localVideoID.MatchString(job.ID) {
		t.Fatal("job not accepted")
	}
	get := func(u user, suffix string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/video-exports/"+job.ID+suffix, nil)
		r.SetPathValue("id", job.ID)
		s.getExport(w, r, u)
		return w
	}
	if get(other, "").Code != 404 || get(other, "/download").Code != 404 {
		t.Fatal("foreign job visible")
	}
	deadline := time.Now().Add(30 * time.Second)
	for job.Status == "running" && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
		prev := job.Progress
		must(t, json.Unmarshal(get(owner, "").Body.Bytes(), &job))
		if job.Progress < prev || job.Progress > 100 {
			t.Fatal("bad progress")
		}
	}
	if job.Status != "completed" || job.Progress != 100 {
		t.Fatalf("export: %+v", job)
	}
	s.exports.Lock()
	output := s.exports.jobs[job.ID].file
	s.exports.Unlock()
	t.Cleanup(func() { output.Close() })
	if _, err := os.Stat(filepath.Dir(output.Name())); !os.IsNotExist(err) {
		t.Fatal("temporary render directory still exists")
	}
	res := get(owner, "/download")
	if res.Code != 200 || res.Header().Get("Content-Type") != "video/mp4" {
		t.Fatal("download failed")
	}
	path := filepath.Join(t.TempDir(), "test.mp4")
	must(t, os.WriteFile(path, res.Body.Bytes(), 0600))
	probe, err := mediaTool(t.Context(), "ffprobe", "-show_entries", "stream=codec_name,width,height,nb_frames,avg_frame_rate,duration", "-of", "json", path)
	must(t, err)
	var report struct {
		Streams []struct {
			Codec         string `json:"codec_name"`
			Width, Height int
			Frames        string `json:"nb_frames"`
			FPS           string `json:"avg_frame_rate"`
			Duration      string
		}
	}
	must(t, json.Unmarshal(probe, &report))
	if len(report.Streams) != 2 {
		t.Fatal(string(probe))
	}
	v := report.Streams[0]
	if v.Codec != "h264" || v.Width != 1280 || v.Height != 720 || v.Frames != "90" || v.FPS != "30/1" || v.Duration != "3.000000" || report.Streams[1].Codec != "aac" {
		t.Fatal(string(probe))
	}
	for _, at := range []float64{.1, .45, .8, .95, 1.15, 1.85, 2.1} {
		rgb, err := mediaTool(t.Context(), "ffmpeg", "-ss", fmt.Sprint(at), "-i", path, "-vf", "crop=320:80:480:594", "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1")
		must(t, err)
		if len(rgb) != 320*80*3 || rgb[int(at)] < 180 || rgb[(int(at)+1)%3] > 50 {
			t.Fatalf("wrong frame at %v", at)
		}
		white := 0
		for n := 0; n < len(rgb); n += 3 {
			if rgb[n] > 180 && rgb[n+1] > 180 && rgb[n+2] > 180 {
				white++
			}
		}
		if (white > 20) != (at == .45 || at == .95 || at == 1.15) {
			t.Fatalf("subtitle at %v: %d white pixels", at, white)
		}
	}
	pcm, err := mediaTool(t.Context(), "ffmpeg", "-i", path, "-vn", "-f", "s16le", "-ac", "1", "-ar", "48000", "pipe:1")
	must(t, err)
	if math.Abs(float64(len(pcm))/96000-3) > .03 {
		t.Fatal("audio duration")
	}
	var levels [3]float64
	for i := range levels {
		for n := i*96000 + 16000; n < i*96000+80000; n += 2 {
			levels[i] += math.Abs(float64(int16(binary.LittleEndian.Uint16(pcm[n:]))))
		}
	}
	if levels[0] < 1e6 || levels[1] > 100 || math.Abs(levels[2]/levels[0]-.25) > .035 {
		t.Fatalf("audio levels: %v", levels)
	}
	clips[2]["trimOut"] = 3
	clips[2]["duration"] = 2.8
	_, job = submit(owner)
	for job.Status == "running" && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
		must(t, json.Unmarshal(get(owner, "").Body.Bytes(), &job))
	}
	if job.Status != "failed" || !strings.Contains(job.Error, "超出原视频") || get(owner, "/download").Code != 409 {
		t.Fatalf("failed export: %+v", job)
	}
}

func TestTimelineExportLimits(t *testing.T) {
	s := service{db: fixtureStore(t)}
	owner := user{ID: "u1"}
	info := videoInfo{ID: randomID(), Status: "completed", Frames: 90}
	dir := s.videoDir(owner, info.ID)
	must(t, os.MkdirAll(dir, 0700))
	must(t, s.db.insertClip(t.Context(), owner.ID, info))
	clip := exportClip{exportSource: exportSource{SourceID: info.ID, SourceURL: "/api/mira/videos/" + info.ID + "/source"}, TrimOut: 60, Duration: 60}
	req := exportRequest{Resolution: "1080p", FPS: 24}
	check := func(count int, message string) {
		t.Helper()
		video := exportTrack{Type: "video"}
		for i := 0; i < count; i++ {
			clip.Start = float64(i) * clip.Duration
			video.Clips = append(video.Clips, clip)
		}
		req.Timeline.Tracks = []exportTrack{video}
		plan, err := s.planExport(t.Context(), owner, req)
		if message == "" {
			if err != nil || plan.width != 1920 || plan.frames != 24*60*count {
				t.Fatalf("unexpected export plan: %v", err)
			}
		} else if err == nil || !strings.Contains(err.Error(), message) {
			t.Fatalf("expected %q, got %v", message, err)
		}
	}
	check(5, "")
	for _, level := range []float64{0, .5, 2, 2.1} {
		gain := 1.5
		clip.Volume = &gain
		clip.Start = 0
		req.Timeline.Tracks = []exportTrack{
			{Type: "video", Clips: []exportClip{clip}},
			{Type: "audio", Volume: &level, Clips: []exportClip{clip}},
		}
		plan, err := s.planExport(t.Context(), owner, req)
		if level > 2 {
			if err == nil {
				t.Fatal("accepted invalid track volume")
			}
		} else if err != nil || plan.clips[0].volume != level*gain {
			t.Fatalf("incorrect combined gain at %v: %v", level, err)
		}
	}
	check(6, "5 分钟")
	check(21, "20 个视频片段")
	clip.Edits = map[string]string{"0": assetPrefix + "../private"}
	check(1, "图片地址")
	clip.Edits = nil
	clip.Volume = new(float64)
	*clip.Volume = -1
	check(1, "音量")
	req.FPS = 61
	check(1, "帧率")
}

func TestSubtitlePreviewMatchesExport(t *testing.T) {
	s := service{videoSlots: make(chan struct{}, 2)}
	style := subtitleStyle{Font: "bold", FontSize: 72, Color: "#ffff00", StrokeWidth: 3, StrokeColor: "#000000",
		BackgroundColor: "#003366", BackgroundOpacity: 80}
	preview := func() *httptest.ResponseRecorder {
		body, err := json.Marshal(map[string]any{"resolution": "720p", "text": "Sample", "style": style})
		must(t, err)
		w := httptest.NewRecorder()
		s.previewSubtitle(w, httptest.NewRequest("POST", "/subtitle-preview", bytes.NewReader(body)), user{})
		return w
	}
	for _, position := range []string{"top", "middle", "bottom"} {
		style.Position = position
		w := preview()
		if w.Code != 200 || w.Header().Get("Content-Type") != "image/png" {
			t.Fatal(w.Body.String())
		}
		p := renderPlan{width: 1280, height: 720, fps: 30, captions: []exportClip{{Text: "Sample", Duration: 1, Style: &style}}}
		dir := t.TempDir()
		_, err := p.subtitleInput(dir, 0, 30)
		must(t, err)
		layer, err := os.ReadFile(filepath.Join(dir, "cue-0.png"))
		must(t, err)
		if !bytes.Equal(layer, w.Body.Bytes()) {
			t.Fatalf("different %s preview and export layers", position)
		}
		img, err := png.Decode(bytes.NewReader(layer))
		must(t, err)
		ink, outline, background := 0, 0, 0
		for y := 0; y < 720; y++ {
			for x := 0; x < 1280; x++ {
				r, g, b, a := img.At(x, y).RGBA()
				if a == 0 {
					continue
				}
				if []string{"top", "middle", "bottom"}[y/240] != position {
					t.Fatalf("%s caption at y=%d", position, y)
				}
				switch {
				case r == 65535 && g == 65535 && b == 0:
					ink++
				case a == 65535 && r == 0 && g == 0 && b == 0:
					outline++
				case a == 204*257 && b > g && g > r:
					background++
				}
			}
		}
		if min(ink, outline, background) == 0 {
			t.Fatalf("missing subtitle colors: %d %d %d", ink, outline, background)
		}
	}
	style.Font = "../font"
	if preview().Code != 400 {
		t.Fatal("unexpected font accepted")
	}
	style.Font = "sans"
	style.StrokeWidth = 99
	if preview().Code != 400 {
		t.Fatal("invalid outline accepted")
	}
}
