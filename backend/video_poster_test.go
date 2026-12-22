package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image/jpeg"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVideoNodePosters(t *testing.T) {
	s := service{db: &store{dir: t.TempDir()}}
	owner := user{ID: "alice"}
	file, err := os.Open("../docs/frame-check-48.mp4")
	must(t, err)
	defer file.Close()
	w := httptest.NewRecorder()
	s.importVideo(w, httptest.NewRequest("POST", "/videos/import", file), owner)
	var info videoInfo
	must(t, json.Unmarshal(w.Body.Bytes(), &info))
	dir := s.videoDir(owner, info.ID)
	path := filepath.Join(dir, "poster.jpg")
	data, err := os.ReadFile(path)
	must(t, err)
	img, err := jpeg.Decode(bytes.NewReader(data))
	must(t, err)
	if img.Bounds().Dx() != 640 || img.Bounds().Dy() != 360 {
		t.Fatalf("poster size %v", img.Bounds())
	}
	list := func(u user, query string, code int) string {
		r := httptest.NewRequest("GET", "/videos"+query, nil)
		w := httptest.NewRecorder()
		s.listVideos(w, r, u)
		if w.Code != code {
			t.Fatalf("status %d", w.Code)
		}
		return w.Body.String()
	}
	query := "?ids=" + info.ID + "," + info.ID
	if strings.Contains(list(owner, "", 200), "poster") {
		t.Fatal("full library should stay lightweight")
	}
	if strings.TrimSpace(list(user{ID: "bob"}, query, 200)) != "[]" {
		t.Fatal("another account can see the poster")
	}
	list(owner, "?ids=../invalid", 400)
	list(owner, "?ids="+strings.Repeat(info.ID+",", 24)+info.ID, 400)
	check := func() {
		var nodes []struct{ ID, Poster string }
		must(t, json.Unmarshal([]byte(list(owner, query, 200)), &nodes))
		if len(nodes) != 1 || nodes[0].ID != info.ID || nodes[0].Poster != "data:image/jpeg;base64,"+base64.StdEncoding.EncodeToString(data) {
			t.Fatal("missing or incorrect inline poster")
		}
	}
	must(t, os.Remove(path))
	check()
	// A cached list read needs neither the source nor another FFmpeg invocation.
	must(t, os.Remove(filepath.Join(dir, "source.mp4")))
	check()
}
