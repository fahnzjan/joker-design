package main

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVideoSubtitleTiming(t *testing.T) {
	segments, err := decodeSpeech([]byte(`{"transcription":[
 {"offsets":{"from":110,"to":1780},"text":"  你好  "},
 {"offsets":{"from":1800,"to":2200},"text":"[BLANK_AUDIO]"},
 {"offsets":{"from":1800,"to":2200},"text":"  "},
 {"offsets":{"from":2000,"to":2000},"text":"bad"}]}`))
	must(t, err)
	if len(segments) != 1 || segments[0] != (speechSegment{0.11, 1.78, "你好"}) {
		t.Fatalf("invalid speech: %+v", segments)
	}
}

func TestVideoSubtitlesNoAudio(t *testing.T) {
	s := service{db: &store{dir: t.TempDir()}}
	owner := user{ID: "alice"}
	id := randomID()
	dir := s.videoDir(owner, id)
	must(t, os.MkdirAll(dir, 0700))
	_, err := mediaTool(t.Context(), "ffmpeg", "-f", "lavfi", "-i", "color=s=160x90:r=10:d=1", "-c:v", "libx264", filepath.Join(dir, "source.mp4"))
	must(t, err)
	must(t, saveVideo(dir, videoRecord{Info: videoInfo{ID: id, Status: "completed"}}))
	for _, tc := range []struct {
		u    user
		code int
	}{{user{ID: "bob"}, 404}, {owner, 422}} {
		r := httptest.NewRequest("POST", "/videos/"+id+"/subtitles", nil)
		r.SetPathValue("id", id)
		w := httptest.NewRecorder()
		s.videoMedia(w, r, tc.u)
		if w.Code != tc.code || (tc.code == 422 && !strings.Contains(w.Body.String(), "没有音轨")) {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
	}
}
