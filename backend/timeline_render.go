package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func exportReplacement(dst, assets, src string) error {
	if name, ok := strings.CutPrefix(src, assetPrefix); ok {
		f, err := os.Open(filepath.Join(assets, name))
		if err != nil {
			return err
		}
		defer f.Close()
		return saveReplacement(dst, f)
	}
	_, data, _ := strings.Cut(src, ",")
	return saveReplacement(dst, base64.NewDecoder(base64.StdEncoding, strings.NewReader(data)))
}

// Normalize each cut separately so decoder memory stays bounded even for 4K sources.
// Intermediate audio stays PCM to avoid introducing AAC encoder delay at every cut.
func (p renderPlan) renderCut(ctx context.Context, c renderClip, tmp, assets, dst string, progress func(int)) error {
	source := filepath.Join(c.dir, "source.mp4")
	input := videoArgs(source)
	probe, err := mediaTool(ctx, "ffprobe", append([]string{"-show_entries", "stream=codec_type,start_time,duration", "-of", "json"}, input...)...)
	var meta struct {
		Streams []struct {
			Kind     string `json:"codec_type"`
			Start    string `json:"start_time"`
			Duration string
		}
	}
	if err != nil || json.Unmarshal(probe, &meta) != nil {
		return errors.New("无法读取原视频，请确认素材完整且已安装 FFprobe。")
	}
	var hasAudio bool
	var duration, start float64
	for _, stream := range meta.Streams {
		if stream.Kind == "audio" {
			hasAudio = true
		}
		if stream.Kind == "video" && duration == 0 {
			duration, _ = strconv.ParseFloat(stream.Duration, 64)
			start, _ = strconv.ParseFloat(stream.Start, 64)
		}
	}
	if !(duration > 0 && duration <= 60.1 && c.out <= duration+0.00001) {
		return errors.New("剪辑范围超出原视频时长。")
	}
	var edits []int
	for key, src := range c.edits {
		n, _ := strconv.Atoi(key)
		if exportReplacement(filepath.Join(tmp, key+".png"), assets, src) != nil {
			return errors.New("替换帧读取失败，请检查图片格式与大小。")
		}
		edits = append(edits, n)
	}
	args, graph, video := editInputs(source, tmp, c.info, edits)
	frames := c.end - c.first
	// Use the original frame indices for replacements, then retime and pad the
	// last picture before enforcing the exact number of output frames.
	graph += fmt.Sprintf("%ssetpts=PTS-STARTPTS,trim=start=%.9f:end=%.9f,settb=AVTB,setpts=(PTS-STARTPTS)/%.9f,scale=%d:%d:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=%d:%d:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=%.9f,fps=%d:round=up,trim=end_frame=%d[cut];",
		video, c.in, c.out, c.speed, p.width, p.height, p.width, p.height, float64(frames)/float64(p.fps)+1, p.fps, frames)
	video = "[cut]"
	captions, err := p.subtitleInput(tmp, c.first, c.end)
	if err != nil {
		return err
	}
	if captions != "" {
		args = append(args, "-protocol_whitelist", "file", "-f", "concat", "-safe", "0", "-i", captions)
		graph += fmt.Sprintf("[cut][%d:v]overlay=repeatlast=1[v];", len(edits)+1)
		video = "[v]"
	}
	// Preserve any leading audio delay relative to the first video frame.
	if hasAudio && c.volume > 0 {
		graph += fmt.Sprintf("[0:a:0]asetpts=PTS-(%.9f)/TB,aresample=48000:async=1:first_pts=0,atrim=start=%.9f:end=%.9f,asetpts=PTS-STARTPTS,", start, c.in, c.out)
		if c.speed != 1 {
			rate := math.Sqrt(c.speed)
			graph += fmt.Sprintf("atempo=%.9f,atempo=%.9f,", rate, rate)
		}
		graph += fmt.Sprintf("volume=%.9f,apad,", c.volume)
	} else {
		graph += "anullsrc=r=48000:cl=stereo,"
	}
	samples := func(n int) int { return (n*48000 + p.fps/2) / p.fps }
	graph += fmt.Sprintf("atrim=end_sample=%d,asetpts=N/SR/TB[a]", samples(c.end)-samples(c.first))
	args = append([]string{"-nostdin", "-progress", "pipe:1", "-copyts"}, args...)
	args = append(args, "-filter_complex_threads", "2", "-filter_complex", graph, "-map", video, "-map", "[a]", "-map_metadata", "-1", "-map_chapters", "-1",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "19", "-maxrate", "12M", "-bufsize", "24M", "-bf", "0", "-threads", "2",
		"-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", "-fs", "536870912", dst)
	cmd := mediaCommand(ctx, "ffmpeg", args...)
	pipe, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		return errors.New("无法启动 FFmpeg，请检查服务端安装。")
	}
	scan := bufio.NewScanner(pipe)
	for scan.Scan() {
		if value, ok := strings.CutPrefix(scan.Text(), "frame="); ok {
			n, _ := strconv.Atoi(strings.TrimSpace(value))
			progress(3 + 92*(c.first+min(n, frames))/p.frames)
		}
	}
	if cmd.Wait() != nil {
		return errors.New("转码失败，请检查素材是否损坏、磁盘空间及 FFmpeg 的 H.264 编码支持。")
	}
	return nil
}

func (p renderPlan) render(ctx context.Context, assets string, progress func(int)) (*os.File, int64, error) {
	tmp, err := os.MkdirTemp("", "mira-export-")
	if err != nil {
		return nil, 0, errors.New("无法创建导出临时目录。")
	}
	defer os.RemoveAll(tmp)
	progress(2)
	var list strings.Builder
	for i, c := range p.clips {
		name := fmt.Sprintf("part-%d.mov", i)
		if err := p.renderCut(ctx, c, tmp, assets, filepath.Join(tmp, name), progress); err != nil {
			return nil, 0, fmt.Errorf("片段 %d 导出失败，%w", i+1, err)
		}
		fmt.Fprintf(&list, "file %s\nduration %.9f\n", name, float64(c.end-c.first)/float64(p.fps))
		progress(3 + 92*c.end/p.frames)
	}
	manifest := filepath.Join(tmp, "parts.txt")
	if os.WriteFile(manifest, []byte(list.String()), 0600) != nil {
		return nil, 0, errors.New("无法写入拼接列表，请检查临时磁盘空间。")
	}
	output := filepath.Join(tmp, "timeline.mp4")
	_, err = mediaTool(ctx, "ffmpeg", "-protocol_whitelist", "file", "-f", "concat", "-safe", "1", "-i", manifest,
		"-map", "0:v:0", "-map", "0:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", output)
	if err != nil {
		return nil, 0, errors.New("MP4 拼接失败，请检查磁盘空间及 AAC 编码支持。")
	}
	data, err := mediaTool(ctx, "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames", "-of", "csv=p=0", output)
	if err != nil || strings.TrimSpace(string(data)) != strconv.Itoa(p.frames) {
		return nil, 0, errors.New("导出帧数与时间轴不一致，请检查片段入点和出点。")
	}
	// Keep just the open result handle for downloads. Removing its directory
	// immediately also releases the result on process exit or expiry.
	file, err := os.Open(output)
	if err != nil {
		return nil, 0, errors.New("无法打开导出文件。")
	}
	info, err := file.Stat()
	if err != nil || info.Size() == 0 {
		file.Close()
		return nil, 0, errors.New("导出文件为空。")
	}
	return file, info.Size(), nil
}
