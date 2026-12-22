package main

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image/png"
	"math"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

func TestVideoTimingBoundaries(t *testing.T) {
	for _, tc := range []struct {
		name, filter string
		times        []float64
	}{
		{"constant", "setpts=PTS", []float64{0, .1, .2, .3, .4, .5, .6, .7, .8}},
		{"variable", "setpts=2*N-mod(N\\,2)", []float64{0, .1, .4, .5, .8, .9, 1.2, 1.3, 1.4}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			s := service{db: &store{dir: t.TempDir()}}
			owner := user{ID: "test-owner"}
			info := videoInfo{ID: randomID(), Status: "completed"}
			dir := s.videoDir(owner, info.ID)
			must(t, os.MkdirAll(dir, 0700))
			source := filepath.Join(dir, "source.mp4")
			_, err := mediaTool(ctx, "ffmpeg", "-f", "lavfi", "-i", "nullsrc=s=160x90:r=10:d=0.8,geq=lum=16+25*N:cb=128:cr=128",
				"-f", "lavfi", "-i", fmt.Sprintf("aevalsrc=0.2*sin(2*PI*(320*t+250*t*t)):s=48000:d=%.1f", tc.times[8]),
				"-vf", tc.filter, "-fps_mode", "passthrough", "-bf", "0", "-c:v", "libx264", "-crf", "0", "-c:a", "aac", source)
			must(t, err)
			must(t, probeVideo(ctx, source, &info))
			must(t, saveVideo(dir, videoRecord{Info: info}))
			original, err := os.ReadFile(source)
			must(t, err)
			// A chirp has a distinct frequency at every point. Compare decoded
			// samples to catch an equal-length audio cut from the wrong offset.
			pcm := func(file string) []byte {
				b, err := mediaTool(ctx, "ffmpeg", "-i", file, "-map", "0:a:0", "-f", "s16le", "-ar", "48000", "-ac", "1", "pipe:1")
				must(t, err)
				return b
			}
			originalAudio := pcm(source)
			checkTimes := func(got, want []float64) {
				t.Helper()
				if len(got) != len(want) {
					t.Fatalf("got %v, want %v", got, want)
				}
				for i, n := range want {
					if math.Abs(got[i]-(n-want[0])) > .0001 {
						t.Fatalf("timestamp %d: got %v, expected relative to %v", i, got, want)
					}
				}
			}
			req := httptest.NewRequest("GET", "/videos/"+info.ID+"/timing", nil)
			req.SetPathValue("id", info.ID)
			res := httptest.NewRecorder()
			s.videoMedia(res, req, owner)
			var got []float64
			must(t, json.Unmarshal(res.Body.Bytes(), &got))
			checkTimes(got, tc.times)
			// Full interval, both endpoints, a long final sample and an interior range.
			for _, pair := range [][2]int{{0, 7}, {0, 0}, {7, 7}, {0, 3}, {1, 4}} {
				first, last := pair[0], pair[1]
				zpath, err := extractZIP(ctx, source, t.TempDir(), info, nil, first, last)
				must(t, err)
				z, err := zip.OpenReader(zpath)
				must(t, err)
				if len(z.File) != last-first+1 {
					t.Fatal("wrong ZIP length")
				}
				for i, file := range z.File {
					reader, err := file.Open()
					must(t, err)
					img, err := png.Decode(reader)
					must(t, err)
					reader.Close()
					r, _, _, _ := img.At(80, 45).RGBA()
					if file.Name != fmt.Sprintf("frame-%06d.png", first+i+1) || math.Abs(float64(r>>8)-float64(first+i)*25*255/219) > 3 {
						t.Fatalf("ZIP frame mismatch at %d", first+i)
					}
				}
				must(t, z.Close())
				dest, err := trimVideo(ctx, source, t.TempDir(), info, nil, first, last)
				must(t, err)
				var clip videoInfo
				must(t, probeVideo(ctx, dest, &clip))
				times, err := frameTimes(ctx, dest, clip)
				must(t, err)
				checkTimes(times, tc.times[first:last+2])
				for i := 0; i < clip.Frames; i++ {
					data, err := extractFrame(ctx, dest, i)
					must(t, err)
					img, err := png.Decode(bytes.NewReader(data))
					must(t, err)
					r, _, _, _ := img.At(80, 45).RGBA()
					if math.Abs(float64(r>>8)-float64(first+i)*25*255/219) > 4 {
						t.Fatalf("crop frame mismatch at %d", first+i)
					}
				}
				samples := pcm(dest)
				offset := int(math.Round(tc.times[first]*48000)) * 2
				limit := int(math.Round(tc.times[last+1]*48000))*2 - offset
				if len(samples) < limit-960 || len(originalAudio) < offset+limit-960 {
					t.Fatal("missing audio samples")
				}
				var xy, xx, yy float64
				for i := 960; i < limit-960; i += 2 {
					x := float64(int16(binary.LittleEndian.Uint16(originalAudio[offset+i:])))
					y := float64(int16(binary.LittleEndian.Uint16(samples[i:])))
					xy += x * y
					xx += x * x
					yy += y * y
				}
				if !(xy/math.Sqrt(xx*yy) > .95) {
					t.Fatalf("audio offset mismatch %v, correlation %.4f", pair, xy/math.Sqrt(xx*yy))
				}
				audio, err := mediaTool(ctx, "ffprobe", "-select_streams", "a:0", "-show_entries", "stream=duration", "-of", "csv=p=0", dest)
				must(t, err)
				secs, err := strconv.ParseFloat(string(bytes.TrimSpace(audio)), 64)
				must(t, err)
				if math.Abs(secs-(tc.times[last+1]-tc.times[first])) > .023 {
					t.Fatalf("audio mismatch: %v %.6f", pair, secs)
				}
			}
			after, err := os.ReadFile(source)
			must(t, err)
			if !bytes.Equal(after, original) {
				t.Fatal("source changed")
			}
		})
	}
}
