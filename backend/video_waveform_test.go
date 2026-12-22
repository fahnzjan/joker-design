package main

import (
	"bytes"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestVideoWaveform(t *testing.T) {
	s := service{db: &store{dir: t.TempDir()}}
	owner := user{ID: "alice"}
	for _, kind := range []string{"delayed", "silent", "absent"} {
		t.Run(kind, func(t *testing.T) {
			id := randomID()
			dir := s.videoDir(owner, id)
			must(t, os.MkdirAll(dir, 0700))
			file := filepath.Join(dir, "source.mp4")
			args := []string{"-f", "lavfi", "-i", "color=s=160x90:r=10:d=1"}
			switch kind {
			case "delayed":
				args = append(args, "-itsoffset", "0.35", "-f", "lavfi", "-i", "sine=frequency=600:duration=0.4")
			case "silent":
				args = append(args, "-f", "lavfi", "-i", "anullsrc=d=1")
			}
			_, err := mediaTool(t.Context(), "ffmpeg", append(args, "-c:v", "libx264", "-c:a", "aac", file)...)
			must(t, err)
			must(t, saveVideo(dir, videoRecord{Info: videoInfo{ID: id, Status: "completed"}}))
			get := func(u user, code int) []byte {
				r := httptest.NewRequest("GET", "/videos/"+id+"/waveform", nil)
				r.SetPathValue("id", id)
				w := httptest.NewRecorder()
				s.videoMedia(w, r, u)
				if w.Code != code || code == 200 && w.Header().Get("Content-Type") != "application/octet-stream" {
					t.Fatalf("invalid response %d", w.Code)
				}
				return w.Body.Bytes()
			}
			get(user{ID: "bob"}, 404)
			peaks := get(owner, 200)
			switch kind {
			case "delayed":
				if len(peaks) < 700 || slices.Max(peaks[:300]) != 0 || slices.Max(peaks[400:700]) < 10 {
					t.Fatalf("delayed sound misaligned (%d ms)", len(peaks))
				}
			case "silent":
				if len(peaks) < 980 || slices.Max(peaks) != 0 {
					t.Fatal("silent track must be flat")
				}
			case "absent":
				if len(peaks) != 0 {
					t.Fatal("missing audio must yield an empty response")
				}
			}
			must(t, os.Remove(file))
			if !bytes.Equal(peaks, get(owner, 200)) {
				t.Fatal("cached waveform changed")
			}
		})
	}
}
