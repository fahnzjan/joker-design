package main

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"sync"
)

// The UI addresses an 8 x 6 sheet by page number. Never sample by time or FPS.
const sheetSize = 48

var sheetLocks [32]sync.Mutex

func sheetFile(ctx context.Context, dir string, page, count int) (string, error) {
	cache := filepath.Join(dir, "thumbnails")
	target := filepath.Join(cache, fmt.Sprintf("%04d.jpg", page))
	lock := &sheetLocks[dir[len(dir)-1]%32]
	lock.Lock()
	defer lock.Unlock()
	if _, err := os.Stat(target); err == nil {
		return target, nil
	}
	tmp, err := os.MkdirTemp(dir, ".sheets-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	args := append(videoArgs(filepath.Join(dir, "source.mp4")), "-map", "0:v:0", "-filter_threads", "2", "-vf",
		"scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,setsar=1,tile=8x6",
		"-fps_mode", "passthrough", "-q:v", "3", "-threads", "2", "-start_number", "0", filepath.Join(tmp, "%04d.jpg"))
	if _, err := mediaTool(ctx, "ffmpeg", args...); err != nil {
		return "", err
	}
	for n := 0; n < (count+sheetSize-1)/sheetSize; n++ {
		f, err := os.Stat(filepath.Join(tmp, fmt.Sprintf("%04d.jpg", n)))
		if err != nil || f.Size() == 0 {
			return "", errors.New("incomplete thumbnail sequence")
		}
	}
	if err = os.Rename(tmp, cache); err != nil {
		return "", err
	}
	return target, nil
}

// Presentation times relative to the first picture, plus the exclusive stream
// end. The ruler and the audio cut use the same boundaries, even for VFR.
func frameTimes(ctx context.Context, source string, info videoInfo) ([]float64, error) {
	args := []string{"-select_streams", "v:0", "-show_entries", "frame=best_effort_timestamp_time:stream=duration", "-of", "json"}
	data, err := mediaTool(ctx, "ffprobe", append(args, videoArgs(source)...)...)
	if err != nil {
		return nil, err
	}
	var report struct {
		Frames []struct {
			PTS string `json:"best_effort_timestamp_time"`
		}
		Streams []struct{ Duration string }
	}
	if json.Unmarshal(data, &report) != nil || info.Frames < 1 || len(report.Frames) != info.Frames || len(report.Streams) != 1 {
		return nil, errors.New("invalid frame timestamps")
	}
	duration, err := strconv.ParseFloat(report.Streams[0].Duration, 64)
	if err != nil || !(duration > 0 && duration <= 60.1) {
		return nil, errors.New("invalid video duration")
	}
	times := make([]float64, info.Frames+1)
	var origin float64
	for i, frame := range report.Frames {
		pts, err := strconv.ParseFloat(frame.PTS, 64)
		if i == 0 {
			origin = pts
		}
		times[i] = pts - origin
		if err != nil || !(times[i] >= 0 && times[i] < duration) || (i > 0 && times[i] <= times[i-1]) {
			return nil, errors.New("invalid frame timestamp")
		}
	}
	times[info.Frames] = duration
	return times, nil
}

func audioWindow(ctx context.Context, source string, info videoInfo, first, last int) (string, error) {
	times, err := frameTimes(ctx, source, info)
	if err != nil || first < 0 || last < first || last >= info.Frames {
		return "", errors.New("invalid audio window")
	}
	return fmt.Sprintf("atrim=start=%.9f:end=%.9f,asetpts=PTS-STARTPTS", times[first], times[last+1]), nil
}

func trimVideo(ctx context.Context, source, tmp string, info videoInfo, indices []int, first, last int) (string, error) {
	args, graph, prev := editInputs(source, tmp, info, indices)
	out := filepath.Join(tmp, "edited.mp4")
	graph += fmt.Sprintf("%strim=start_frame=%d:end_frame=%d,setpts=PTS-STARTPTS[vout]", prev, first, last+1)
	args = append(args, "-filter_complex_threads", "2", "-filter_complex", graph, "-map", "[vout]", "-map", "0:a:0?")
	if first != 0 || last != info.Frames-1 {
		audio, err := audioWindow(ctx, source, info, first, last)
		if err != nil {
			return "", err
		}
		args = append(args, "-af", audio)
	}
	// Preserve the filter timebase and avoid B-frame reordering: the MP4 muxer
	// can otherwise shorten the final long VFR sample to one nominal frame.
	args = append(args, "-map_metadata", "-1", "-map_chapters", "-1", "-fps_mode", "passthrough", "-enc_time_base:v", "filter", "-c:v", "libx264", "-bf", "0", "-pix_fmt", "yuv420p", "-crf", "16", "-preset", "veryfast", "-threads", "2", "-c:a", "aac", "-movflags", "+faststart", "-fs", "268435456", out)
	if _, err := mediaTool(ctx, "ffmpeg", args...); err != nil {
		return "", err
	}
	var check videoInfo
	if probeVideo(ctx, out, &check) != nil || check.Frames != last-first+1 {
		return "", errors.New("frame count mismatch")
	}
	return out, nil
}

// Bound the raw work per batch as well as the file count. The client shows
// contiguous, inclusive batches and the server rejects oversized requests.
func zipLimit(info videoInfo) int {
	return max(1, min(120, (128<<20)/(4*info.Width*info.Height)))
}
func extractZIP(ctx context.Context, source, tmp string, info videoInfo, indices []int, first, last int) (string, error) {
	if first < 0 || last >= info.Frames || first > last || last-first+1 > zipLimit(info) {
		return "", errors.New("invalid batch")
	}
	args, graph, prev := editInputs(source, tmp, info, indices)
	graph += fmt.Sprintf("%strim=start_frame=%d:end_frame=%d,setpts=PTS-STARTPTS[vout]", prev, first, last+1)
	args = append(args, "-filter_complex_threads", "2", "-filter_complex", graph, "-map", "[vout]", "-fps_mode", "passthrough", "-c:v", "png", "-threads", "2", "-start_number", strconv.Itoa(first+1), filepath.Join(tmp, "frame-%06d.png"))
	if _, err := mediaTool(ctx, "ffmpeg", args...); err != nil {
		return "", err
	}
	out := filepath.Join(tmp, "frames.zip")
	err := writeFile(out, func(dst io.Writer) error {
		z := zip.NewWriter(dst)
		for n := first; n <= last; n++ {
			name := fmt.Sprintf("frame-%06d.png", n+1)
			data, err := os.ReadFile(filepath.Join(tmp, name))
			if err != nil || len(data) == 0 {
				return errors.New("missing frame")
			}
			entry, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
			if err != nil {
				return err
			}
			if _, err = entry.Write(data); err != nil {
				return err
			}
		}
		return z.Close()
	})
	return out, err
}
