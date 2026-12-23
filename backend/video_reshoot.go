package main

import (
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"os"
	"path/filepath"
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
const referenceTTL = 15 * time.Minute

type videoReferences struct {
	mu  sync.Mutex
	dir string
}

// The API and worker share this directory. Re-arm cleanup after API restarts.
// Enforce expiration on every read, including when cleanup has been delayed.
func (refs *videoReferences) scheduleRemoval(path string, modified time.Time) {
	remaining := time.Until(modified.Add(referenceTTL))
	if remaining <= 0 {
		_ = os.Remove(path)
		return
	}
	time.AfterFunc(remaining, func() { _ = os.Remove(path) })
}
func (refs *videoReferences) recover() {
	entries, _ := os.ReadDir(refs.dir)
	for _, entry := range entries {
		if info, err := entry.Info(); err == nil && info.Mode().IsRegular() && localVideoID.MatchString(entry.Name()) {
			refs.scheduleRemoval(filepath.Join(refs.dir, entry.Name()), info.ModTime())
		}
	}
}
func (refs *videoReferences) publish(source string) (string, error) {
	refs.mu.Lock()
	defer refs.mu.Unlock()
	if err := os.MkdirAll(refs.dir, 0700); err != nil {
		return "", errors.New("无法创建临时片段目录")
	}
	entries, err := os.ReadDir(refs.dir)
	if err != nil || len(entries) >= 16 {
		return "", errors.New("临时片段数量已达上限，请稍后重试")
	}
	info, err := os.Stat(source)
	token := randomID()
	target := filepath.Join(refs.dir, token)
	// Keep only the freshly rendered selection after the edit directory is removed.
	if err != nil || os.Link(source, target) != nil {
		return "", errors.New("无法保存临时片段")
	}
	refs.scheduleRemoval(target, info.ModTime())
	return "/video-references/" + token + "/clip.mp4", nil
}
func (refs *videoReferences) available(token string, reserve time.Duration) bool {
	if !localVideoID.MatchString(token) {
		return false
	}
	info, err := os.Stat(filepath.Join(refs.dir, token))
	return err == nil && info.Mode().IsRegular() && time.Until(info.ModTime().Add(referenceTTL)) > reserve
}
func (refs *videoReferences) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	token := r.PathValue("token")
	if !refs.available(token, 0) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeFile(w, r, filepath.Join(refs.dir, token))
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
		file.Close()
		link, e := s.references.publish(path)
		if e != nil {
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
