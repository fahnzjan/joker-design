package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	imglib "image"
	_ "image/jpeg"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const maxVideoBytes = 128 << 20
const maxVideoPixels = 4096 * 2160

// A result URL is untrusted. Do not use the authenticated upstream client,
// environment proxy, cookies, or a second DNS lookup when fetching media.
func publicMediaAddr(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
		return false
	}
	for _, p := range []string{"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4", "2001::/23", "2001:db8::/32", "2002::/16"} {
		if netip.MustParsePrefix(p).Contains(ip) {
			return false
		}
	}
	return ip.Is4() || netip.MustParsePrefix("2000::/3").Contains(ip)
}
func validMediaURL(u *url.URL) bool {
	return u != nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && (u.Port() == "" || u.Port() == "443")
}
func publicMediaTransport() *http.Transport {
	return &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if err != nil {
			return nil, err
		}
		for _, ip := range ips {
			if !publicMediaAddr(ip) {
				continue
			}
			d := net.Dialer{Timeout: 8 * time.Second}
			if conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(ip.String(), port)); err == nil {
				return conn, nil
			}
		}
		return nil, videoIssue("media_host")
	}}
}

func mediaTool(ctx context.Context, name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := mediaCommand(ctx, name, args...)
	var output bytes.Buffer
	cmd.Stdout = &output
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}
func mediaCommand(ctx context.Context, name string, args ...string) *exec.Cmd {
	bin, err := exec.LookPath(name)
	if err != nil {
		bin = filepath.Join("/opt/homebrew/bin", name)
	}
	cmd := exec.CommandContext(ctx, bin, append([]string{"-v", "error", "-max_alloc", "268435456"}, args...)...)
	cmd.Env = []string{"LC_ALL=C"}
	return cmd
}
func videoArgs(file string) []string {
	return []string{"-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0", "-threads", "2", "-max_pixels", strconv.Itoa(maxVideoPixels), "-i", file}
}
func probeVideo(ctx context.Context, file string, info *videoInfo) error {
	args := []string{"-select_streams", "v:0", "-count_frames", "-show_entries", "stream=width,height,nb_read_frames,duration:stream_side_data=rotation", "-of", "json"}
	data, err := mediaTool(ctx, "ffprobe", append(args, videoArgs(file)...)...)
	if err != nil {
		return err
	}
	var report struct {
		Streams []struct {
			Width, Height int
			Duration      string
			Count         string                   `json:"nb_read_frames"`
			Rotation      []struct{ Rotation int } `json:"side_data_list"`
		}
	}
	if json.Unmarshal(data, &report) != nil || len(report.Streams) != 1 {
		return errors.New("invalid stream")
	}
	v := report.Streams[0]
	n, _ := strconv.Atoi(v.Count)
	seconds, _ := strconv.ParseFloat(v.Duration, 64)
	if n < 1 || n > 3600 || !(seconds > 0 && seconds <= 60.1) || v.Width < 2 || v.Height < 2 || v.Width > 4096 || v.Height > 4096 || v.Width*v.Height > maxVideoPixels || v.Width%2 != 0 || v.Height%2 != 0 {
		return videoIssue("media_limits")
	}
	info.Width, info.Height, info.Frames = v.Width, v.Height, n
	for _, r := range v.Rotation {
		if r.Rotation%180 != 0 {
			info.Width, info.Height = v.Height, v.Width
		}
	}
	return nil
}
func storeVideo(ctx context.Context, dir string, src io.Reader, info *videoInfo) error {
	f, err := os.CreateTemp(dir, ".input-*.mp4")
	if err != nil {
		return videoIssue("media_save")
	}
	defer os.Remove(f.Name())
	n, err := io.Copy(f, io.LimitReader(src, maxVideoBytes+1))
	closeErr := f.Close()
	if err != nil {
		var pathErr *os.PathError
		if errors.As(err, &pathErr) {
			return videoIssue("media_save")
		}
		return videoIssue("media_read")
	}
	if closeErr != nil {
		return videoIssue("media_save")
	}
	if n > maxVideoBytes {
		return videoIssue("media_size")
	}
	if n == 0 {
		return videoIssue("media_empty")
	}
	if err = probeVideo(ctx, f.Name(), info); err != nil {
		var issue videoIssue
		if errors.As(err, &issue) {
			return issue
		}
		return videoIssue("media_probe")
	}
	if err = os.Rename(f.Name(), filepath.Join(dir, "source.mp4")); err != nil {
		return videoIssue("media_save")
	}
	// A failed thumbnail must not invalidate a successfully stored original.
	makeVideoPoster(ctx, dir)
	return nil
}

// One small JPEG per immutable source. Older imports are filled on first list.
func makeVideoPoster(ctx context.Context, dir string) []byte {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	args := append(videoArgs(filepath.Join(dir, "source.mp4")), "-map", "0:v:0", "-frames:v", "1",
		"-filter_threads", "1", "-vf", "scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
		"-c:v", "mjpeg", "-q:v", "4", "-threads", "1", "-f", "image2pipe", "pipe:1")
	data, err := mediaTool(ctx, "ffmpeg", args...)
	if err != nil || len(data) == 0 {
		return nil
	}
	_ = writeFile(filepath.Join(dir, "poster.jpg"), func(w io.Writer) error {
		_, err := w.Write(data)
		return err
	})
	return data
}

func videoPoster(ctx context.Context, dir string) string {
	data, err := os.ReadFile(filepath.Join(dir, "poster.jpg"))
	if err != nil || len(data) == 0 {
		data = makeVideoPoster(ctx, dir)
	}
	if len(data) == 0 {
		return ""
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(data)
}

func (s *service) importVideo(w http.ResponseWriter, r *http.Request, u user) {
	info := videoInfo{ID: randomID(), Created: time.Now().UnixMilli(), Name: "导入视频", Status: "completed"}
	dir := s.videoDir(u, info.ID)
	if os.MkdirAll(dir, 0700) != nil {
		fail(w, 500, "无法创建视频目录。")
		return
	}
	if storeVideo(r.Context(), dir, r.Body, &info) != nil {
		os.RemoveAll(dir)
		fail(w, 400, "导入失败。请检查 FFmpeg、格式及限制（MP4、128 MiB、60 秒、3600 帧以内，宽高为偶数）。")
		return
	}
	if dbFailed(w, s.db.insertClip(r.Context(), u.ID, info)) {
		return
	}
	respond(w, info)
}

func extractFrame(ctx context.Context, file string, index int) ([]byte, error) {
	args := append(videoArgs(file), "-map", "0:v:0", "-vf", fmt.Sprintf("select=eq(n\\,%d)", index), "-frames:v", "1", "-c:v", "png", "-threads", "2", "-f", "image2pipe", "pipe:1")
	return mediaTool(ctx, "ffmpeg", args...)
}

var frameNumber = regexp.MustCompile(`^(0|[1-9][0-9]{0,3})$`)

func parseFrame(name string, count int) (int, bool) {
	n, err := strconv.Atoi(name)
	return n, err == nil && frameNumber.MatchString(name) && n < count
}

// Re-encode each upload as a plain PNG before passing it to FFmpeg.
func saveReplacement(dst string, r io.Reader) error {
	data, err := io.ReadAll(io.LimitReader(r, (12<<20)+1))
	if err != nil || len(data) > 12<<20 {
		return errors.New("image too large")
	}
	cfg, _, err := imglib.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 8192 || cfg.Height > 8192 || cfg.Width*cfg.Height > 16<<20 {
		return errors.New("invalid image")
	}
	img, _, err := imglib.Decode(bytes.NewReader(data))
	if err != nil {
		return err
	}
	return writeFile(dst, func(w io.Writer) error { return png.Encode(w, img) })
}

func editInputs(source, tmp string, info videoInfo, indices []int) ([]string, string, string) {
	// The main stream supplies timestamps and frame numbers, including on VFR input.
	args := videoArgs(source)
	var graph strings.Builder
	prev := "[0:v:0]"
	for i, n := range indices {
		args = append(args, "-protocol_whitelist", "file", "-f", "image2", "-pattern_type", "none", "-i", filepath.Join(tmp, strconv.Itoa(n)+".png"))
		fmt.Fprintf(&graph, "[%d:v]scale=%d:%d,setsar=1,format=yuv420p[p%d];%s[p%d]overlay=enable='eq(n,%d)':eof_action=repeat[v%d];", i+1, info.Width, info.Height, i, prev, i, n, i)
		prev = fmt.Sprintf("[v%d]", i)
	}
	return args, graph.String(), prev
}

func exportVideo(ctx context.Context, source, tmp string, info videoInfo, indices []int) (string, error) {
	return trimVideo(ctx, source, tmp, info, indices, 0, info.Frames-1)
}

func (s *service) videoMedia(w http.ResponseWriter, r *http.Request, u user) {
	dir := s.videoDir(u, r.PathValue("id"))
	info, err := s.db.completedVideo(r.Context(), u.ID, r.PathValue("id"))
	if err != nil || info.Status != "completed" {
		http.NotFound(w, r)
		return
	}
	file := filepath.Join(dir, "source.mp4")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if sheet := r.PathValue("sheet"); sheet != "" {
		page, ok := parseFrame(sheet, (info.Frames+sheetSize-1)/sheetSize)
		if !ok {
			fail(w, 400, "缩略图超出范围。")
			return
		}
		if s.db.mirror != nil {
			path := filepath.Join(dir, "thumbnails", fmt.Sprintf("%04d.jpg", page))
			if s.db.ensureMedia(r.Context(), path) != nil {
				_ = s.db.ensureMedia(r.Context(), file)
			}
		}
		src, err := sheetFile(r.Context(), dir, page, info.Frames)
		if err != nil {
			fail(w, 500, "无法生成完整缩略图，请重试。")
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		http.ServeFile(w, r, src)
		return
	}
	if r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/waveform") {
		if s.db.mirror != nil {
			if _, err := os.Stat(filepath.Join(dir, "waveform-v1.bin")); err != nil {
				_ = s.db.ensureMedia(r.Context(), file)
			}
		}
		peaks, err := videoWaveform(r.Context(), dir)
		if err != nil {
			fail(w, 422, "无法读取音频波形。")
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Write(peaks)
		return
	}
	if s.db.mirror != nil {
		if err := s.db.ensureMedia(r.Context(), file); err != nil {
			http.NotFound(w, r)
			return
		}
	}
	if r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/subtitles") {
		generateSubtitles(w, r, dir)
		return
	}
	if r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/timing") {
		times, err := frameTimes(r.Context(), file, info)
		if err != nil {
			fail(w, 422, "无法读取视频时间刻度")
			return
		}
		respond(w, times)
		return
	}
	if name := r.PathValue("frame"); name != "" {
		n, ok := parseFrame(name, info.Frames)
		if !ok {
			fail(w, 400, "帧号超出范围。")
			return
		}
		data, err := extractFrame(r.Context(), file, n)
		if err != nil || len(data) == 0 {
			fail(w, 500, "抽帧失败，请检查 FFmpeg。")
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Write(data)
		return
	}
	if r.Method == "POST" {
		tmp, err := os.MkdirTemp(dir, ".edit-")
		if err != nil {
			fail(w, 500, "无法创建导出目录。")
			return
		}
		defer os.RemoveAll(tmp)
		r.Body = http.MaxBytesReader(w, r.Body, 64<<20)
		reader, err := r.MultipartReader()
		if err != nil {
			fail(w, 400, "缺少替换图片。")
			return
		}
		var indices []int
		var intent *videoInput
		first, last := -1, -1
		for {
			part, err := reader.NextPart()
			if err == io.EOF {
				break
			}
			if err != nil {
				fail(w, 400, "请检查上传大小和格式。")
				return
			}
			if part.FormName() == "intent" && strings.HasSuffix(r.URL.Path, "/reshoot") {
				data, err := io.ReadAll(io.LimitReader(part, 65537))
				if intent != nil || err != nil || len(data) > 65536 || json.Unmarshal(data, &intent) != nil || intent == nil {
					fail(w, 400, "重拍设置无效。")
					return
				}
				continue
			}
			if name := part.FormName(); name == "first" || name == "last" {
				d, err := io.ReadAll(io.LimitReader(part, 5))
				n, ok := parseFrame(string(d), info.Frames)
				if err != nil || !ok || (name == "first" && first != -1) || (name == "last" && last != -1) {
					fail(w, 400, "选区端点无效。")
					return
				}
				if name == "first" {
					first = n
				} else {
					last = n
				}
				continue
			}
			n, ok := parseFrame(part.FormName(), info.Frames)
			if !ok || len(indices) >= 16 || slices.Contains(indices, n) || saveReplacement(filepath.Join(tmp, strconv.Itoa(n)+".png"), part) != nil {
				fail(w, 400, "请提供有效的帧号和 PNG 或 JPEG 图片，每次最多替换 16 帧。")
				return
			}
			indices = append(indices, n)
		}
		switch filepath.Base(r.URL.Path) {
		case "reshoot":
			s.reshoot(w, r, u, info, file, tmp, indices, first, last, intent)
			return
		case "trim", "extract":
			if first < 0 || last < first {
				fail(w, 400, "请选择有效区间。")
				return
			}
			if strings.HasSuffix(r.URL.Path, "/extract") {
				if last-first+1 > zipLimit(info) {
					fail(w, 413, fmt.Sprintf("单包最多 %d 帧，请分批下载。", zipLimit(info)))
					return
				}
				out, err := extractZIP(r.Context(), file, tmp, info, indices, first, last)
				if err != nil {
					fail(w, 500, "抽帧未完整完成，未生成压缩包。")
					return
				}
				w.Header().Set("Content-Type", "application/zip")
				http.ServeFile(w, r, out)
				return
			}
			out, err := trimVideo(r.Context(), file, tmp, info, indices, first, last)
			if err != nil {
				fail(w, 500, "裁剪失败，已保留原片。")
				return
			}
			clip := videoInfo{ID: randomID(), Name: fmt.Sprintf("裁剪 · %d–%d 帧", first+1, last+1), Created: time.Now().UnixMilli(), Status: "completed", Width: info.Width, Height: info.Height, Frames: last - first + 1}
			dst := s.videoDir(u, clip.ID)
			if os.Mkdir(dst, 0700) != nil {
				fail(w, 500, "无法保存裁剪结果。")
				return
			}
			if os.Rename(out, filepath.Join(dst, "source.mp4")) != nil {
				os.RemoveAll(dst)
				fail(w, 500, "无法保存裁剪结果。")
				return
			}
			if dbFailed(w, s.db.insertClip(r.Context(), u.ID, clip)) {
				return
			}
			makeVideoPoster(r.Context(), dst)
			respond(w, clip)
			return
		}
		if len(indices) == 0 || first != -1 || last != -1 {
			fail(w, 400, "请先替换至少一帧。")
			return
		}
		file, err = exportVideo(r.Context(), file, tmp, info, indices)
		if err != nil {
			fail(w, 500, "导出失败，请检查 FFmpeg 或减少替换帧数。")
			return
		}
	}
	w.Header().Set("Content-Type", "video/mp4")
	http.ServeFile(w, r, file)
}
