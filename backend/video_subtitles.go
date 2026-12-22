package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type speechSegment struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
	Text  string  `json:"text"`
}

func decodeSpeech(data []byte) ([]speechSegment, error) {
	var result struct {
		Transcription []struct {
			Offsets struct{ From, To int }
			Text    string
		}
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return nil, err
	}
	segments := make([]speechSegment, 0, len(result.Transcription))
	for _, item := range result.Transcription {
		start, end := item.Offsets.From, item.Offsets.To
		text := strings.TrimSpace(item.Text)
		if start < 0 || end <= start || text == "" || text == "[BLANK_AUDIO]" {
			continue
		}
		segments = append(segments, speechSegment{float64(start) / 1000, float64(end) / 1000, text})
	}
	return segments, nil
}

func generateSubtitles(w http.ResponseWriter, r *http.Request, dir string) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	args, err := videoAudioArgs(ctx, dir, 16000)
	if err != nil {
		fail(w, 422, "无法读取视频音轨。")
		return
	}
	if args == nil {
		fail(w, 422, "原片没有音轨，可以手动添加字幕。")
		return
	}
	const cli = ".whisper/whisper-cli"
	const model = ".whisper/ggml-small-q5_1.bin"
	const vad = ".whisper/ggml-silero-v5.1.2.bin"
	for _, path := range []string{cli, model, vad} {
		if _, err := os.Stat(path); err != nil {
			fail(w, 503, "字幕识别组件未安装。请在项目根目录运行 sh backend/setup-whisper.sh。")
			return
		}
	}
	tmp, err := os.MkdirTemp(dir, ".subtitles-")
	if err != nil {
		fail(w, 500, "无法创建字幕临时文件。")
		return
	}
	defer os.RemoveAll(tmp)
	audio, output := filepath.Join(tmp, "speech.wav"), filepath.Join(tmp, "speech")
	args = append(args, "-ac", "1", "-c:a", "pcm_s16le", audio)
	if _, err := mediaTool(ctx, "ffmpeg", args...); err != nil {
		fail(w, 422, "无法提取视频音频。")
		return
	}
	cmd := exec.CommandContext(ctx, cli, "-m", model, "--vad", "-vm", vad, "-l", "auto",
		"-t", "4", "-ml", "48", "-np", "-f", audio, "-oj", "-of", output)
	cmd.Env = []string{"LC_ALL=C"}
	if err := cmd.Run(); err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			fail(w, 504, "语音识别超时，请稍后重试。")
			return
		}
		fail(w, 500, "本地语音识别失败，请检查字幕识别组件。")
		return
	}
	data, err := os.ReadFile(output + ".json")
	if err != nil {
		fail(w, 500, "未能读取识别结果。")
		return
	}
	segments, err := decodeSpeech(data)
	if err != nil {
		fail(w, 500, "无法解析识别结果。")
		return
	}
	respond(w, segments)
}
