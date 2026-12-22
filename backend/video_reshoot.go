package main

import (
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"os"
	"sync"
	"time"
)

// Only explicitly configured reference-video protocols may receive a selection.
func (s *service) reshootMode(v videoSpec) string {
	if v.Protocol == nil {
		return ""
	}
	switch v.Protocol.Reference {
	case "reference_videos":
		if s.cfg.VideoReferenceBase == "" {
			return "needs_url"
		}
		return "url"
	case "reference_video", "input_reference":
		return "file"
	}
	return ""
}

func writeVideoPart(form *multipart.Writer, field string, clip io.Reader) error {
	part, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {fmt.Sprintf(`form-data; name="%s"; filename="clip.mp4"`, field)},
		"Content-Type":        {"video/mp4"},
	})
	if err != nil {
		return err
	}
	_, err = io.Copy(part, clip)
	return err
}

// A merchant that accepts only URLs gets a temporary capability for the
// rendered selection. Never expose the user's source path or session.
type videoReference struct {
	file    *os.File
	size    int64
	expires time.Time
}
type videoReferences struct {
	mu    sync.Mutex
	clips map[string]videoReference
}

func (refs *videoReferences) publish(file *os.File, size int64, ttl time.Duration) (string, error) {
	refs.mu.Lock()
	defer refs.mu.Unlock()
	if len(refs.clips) >= 16 {
		return "", errors.New("临时片段数量已达上限，请稍后重试")
	}
	if refs.clips == nil {
		refs.clips = make(map[string]videoReference)
	}
	token := randomID()
	refs.clips[token] = videoReference{file, size, time.Now().Add(ttl)}
	time.AfterFunc(ttl, func() {
		refs.mu.Lock()
		delete(refs.clips, token)
		refs.mu.Unlock()
		file.Close()
	})
	return "/video-references/" + token + "/clip.mp4", nil
}

func (refs *videoReferences) serve(w http.ResponseWriter, r *http.Request) {
	refs.mu.Lock()
	ref, ok := refs.clips[r.PathValue("token")]
	refs.mu.Unlock()
	w.Header().Set("Cache-Control", "private, no-store")
	if !ok || !time.Now().Before(ref.expires) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "clip.mp4", time.Time{}, io.NewSectionReader(ref.file, 0, ref.size))
}

func (s *service) reshoot(w http.ResponseWriter, r *http.Request, u user, info videoInfo, source, tmp string, indices []int, first, last int, in *videoInput) {
	if in == nil || first < 0 || last < first || last >= info.Frames {
		fail(w, 400, "请选择至少一帧并填写重拍设置。")
		return
	}
	for _, n := range indices {
		if n < first || n > last {
			fail(w, 400, "替换帧超出选区。")
			return
		}
	}
	c, ok := s.findVideo(w, r, in.Variant, false)
	if !ok {
		return
	}
	mode := s.reshootMode(c.videoSpec)
	if mode != "url" && mode != "file" {
		fail(w, 409, "该通道未配置视频片段输入，请重新选择重拍模型。")
		return
	}
	if err := c.validateInput(*in); err != nil {
		fail(w, 400, err.Error())
		return
	}
	path, err := trimVideo(r.Context(), source, tmp, info, indices, first, last)
	if err != nil {
		fail(w, 422, "无法截取所选视频片段，未提交重拍。")
		return
	}
	file, err := os.Open(path)
	if err != nil {
		fail(w, 500, "无法读取重拍片段。")
		return
	}
	stat, err := file.Stat()
	if err != nil || stat.Size() <= 0 || stat.Size() > maxVideoBytes {
		file.Close()
		fail(w, 413, "请缩短重拍片段，文件不能超过 128 MiB。")
		return
	}
	var body videoPayload
	if mode == "url" {
		// videoMedia removes the temporary directory on return. Only the
		// open descriptor survives, bounded by the reference lifetime.
		link, e := s.references.publish(file, stat.Size(), 15*time.Minute)
		if e != nil {
			file.Close()
			fail(w, 429, e.Error())
			return
		}
		body, err = c.videoBody(*in, s.cfg.VideoReferenceBase+link, nil)
	} else {
		body, err = c.videoBody(*in, "", file)
		file.Close()
	}
	if err != nil {
		fail(w, 500, "无法准备重拍请求。")
		return
	}
	if r.Context().Err() != nil {
		return
	}
	s.submitVideoJob(w, r, u, c, *in, body)
}
