package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
)

// One unsigned peak per millisecond. Preserve both channels so opposite
// phases cannot cancel each other. An empty file denotes a missing audio track.
func audioPeaks(pcm []byte) []byte {
	const bytesPerMS = 12 * 2 * 2 // 12 kHz, stereo, signed 16-bit
	peaks := make([]byte, (len(pcm)+bytesPerMS-1)/bytesPerMS)
	for i := 0; i+1 < len(pcm); i += 2 {
		sample := int(int16(binary.LittleEndian.Uint16(pcm[i:])))
		magnitude := max(sample, -sample)
		peaks[i/bytesPerMS] = max(peaks[i/bytesPerMS], byte(min(255, magnitude>>7)))
	}
	return peaks
}

// Audio for both the waveform and speech recognition starts at video frame zero.
func videoAudioArgs(ctx context.Context, dir string, rate int) ([]string, error) {
	input := videoArgs(filepath.Join(dir, "source.mp4"))
	args := []string{"-show_entries", "stream=codec_type,start_time", "-of", "json"}
	data, err := mediaTool(ctx, "ffprobe", append(args, input...)...)
	if err != nil {
		return nil, err
	}
	var report struct {
		Streams []struct {
			Kind  string `json:"codec_type"`
			Start string `json:"start_time"`
		}
	}
	if err := json.Unmarshal(data, &report); err != nil {
		return nil, err
	}
	hasAudio, hasVideo := false, false
	var start float64
	for _, stream := range report.Streams {
		if stream.Kind == "audio" {
			hasAudio = true
		}
		if stream.Kind == "video" && !hasVideo {
			hasVideo = true
			start, _ = strconv.ParseFloat(stream.Start, 64)
		}
	}
	if !hasAudio {
		return nil, nil
	}
	filter := fmt.Sprintf("asetpts=PTS-(%.9f)/TB,aresample=%d:async=1:first_pts=0", start, rate)
	args = append([]string{"-copyts"}, input...)
	return append(args, "-map", "0:a:0", "-af", filter, "-t", "60.1"), nil
}

func videoWaveform(ctx context.Context, dir string) ([]byte, error) {
	cache := filepath.Join(dir, "waveform-v1.bin")
	if peaks, err := os.ReadFile(cache); err == nil {
		return peaks, nil
	}
	args, err := videoAudioArgs(ctx, dir, 12000)
	if err != nil {
		return nil, err
	}
	var peaks []byte
	if args != nil {
		args = append(args, "-ac", "2", "-f", "s16le", "pipe:1")
		pcm, err := mediaTool(ctx, "ffmpeg", args...)
		if err != nil {
			return nil, err
		}
		peaks = audioPeaks(pcm)
	}
	// Source videos are immutable. A cache write failure needn't block playback.
	_ = writeFile(cache, func(w io.Writer) error {
		_, err := w.Write(peaks)
		return err
	})
	return peaks, nil
}
