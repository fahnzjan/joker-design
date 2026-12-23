package main

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestReshootSelectedFrames(t *testing.T) {
	for _, mode := range []string{"url", "file", "needs_url", ""} {
		t.Run("mode_"+mode, func(t *testing.T) {
			db := fixtureStore(t)
			l := videoListing()
			if mode == "url" || mode == "needs_url" {
				l.ParamsDoc += "\n| reference_videos | string[] | 否 | MP4 HTTP(S) |"
			}
			item := describeModel(discoveryEntry{ID: l.Model}, merchantHint{}, []marketplaceListing{l}, true)
			if !item.videoEnabled() {
				t.Fatal("missing test video protocol")
			}
			if mode == "file" {
				item.VideoProfile.Protocol.Format = "multipart"
				item.VideoProfile.Protocol.Reference = "reference_video"
			}
			cfg := config{BaseURL: subRouterVideoBase}
			if mode == "url" {
				cfg.VideoReferenceBase = "https://media.example.test"
			}
			var upload []byte
			var url string
			calls := 0
			h := newServiceWithTransport(cfg, db, videoTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.Method != "POST" || r.URL.Path != "/v1/videos" {
					t.Fatal("unexpected request")
				}
				if mode == "url" {
					var data struct {
						Refs   []string `json:"reference_videos"`
						Prompt string   `json:"prompt"`
					}
					must(t, json.NewDecoder(r.Body).Decode(&data))
					if len(data.Refs) != 1 || data.Prompt != "reshoot" || !strings.HasPrefix(data.Refs[0], cfg.VideoReferenceBase+"/video-references/") {
						t.Fatal("missing selected clip")
					}
					url = strings.TrimPrefix(data.Refs[0], cfg.VideoReferenceBase)
				} else {
					f, header, err := r.FormFile("reference_video")
					must(t, err)
					defer f.Close()
					if header.Header.Get("Content-Type") != "video/mp4" || r.FormValue("prompt") != "reshoot" {
						t.Fatal("missing reference video")
					}
					upload, err = io.ReadAll(f)
					must(t, err)
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":"mock-42","status":"queued"}`))}, nil
			}))
			body, err := json.Marshal(tokenInfo{ID: "fixture-channel", Name: "Fixture", Models: []model{item.model}})
			must(t, err)
			call(t, h, "POST", "/admin/tokens", "application/json", bytes.NewReader(body), 200)
			var routes []videoChoice
			must(t, json.Unmarshal([]byte(call(t, h, "GET", "/video-models", "", nil, 200)), &routes))
			if len(routes) != 1 || routes[0].Reshoot != mode {
				t.Fatalf("missing capability %v", routes)
			}
			file, err := os.Open("../docs/frame-check-48.mp4")
			must(t, err)
			defer file.Close()
			var source videoInfo
			must(t, json.Unmarshal([]byte(call(t, h, "POST", "/videos/import", "video/mp4", file, 200)), &source))
			post := func(first, last, code int) string {
				var buf bytes.Buffer
				w := multipart.NewWriter(&buf)
				must(t, w.WriteField("first", strconv.Itoa(first)))
				must(t, w.WriteField("last", strconv.Itoa(last)))
				must(t, w.WriteField("intent", `{"variant":"`+routes[0].Variant+`","prompt":"reshoot","ratio":"16:9","seconds":5,"resolution":"720p"}`))
				must(t, w.Close())
				return call(t, h, "POST", "/videos/"+source.ID+"/reshoot", w.FormDataContentType(), &buf, code)
			}
			post(-1, 0, 400)
			post(9, 2, 400)
			post(3, 48, 400)
			if mode == "" || mode == "needs_url" {
				post(3, 8, 409)
				post(0, 0, 409)
				if calls != 0 {
					t.Fatal("unexpected generation")
				}
				return
			}
			for i, span := range [][2]int{{3, 8}, {0, 0}, {16, 16}, {47, 47}} {
				first, last := span[0], span[1]
				upload, url = nil, ""
				var result videoInfo
				must(t, json.Unmarshal([]byte(post(first, last, 200)), &result))
				if result.ID == source.ID || result.Status != "queued" || calls != i+1 {
					t.Fatal("expected exactly one new job")
				}
				if mode == "url" {
					res := httptest.NewRecorder()
					h.ServeHTTP(res, httptest.NewRequest("GET", url, nil))
					if res.Code != 200 || res.Header().Get("Cache-Control") != "private, no-store" {
						t.Fatal("temporary clip not accessible")
					}
					upload = res.Body.Bytes()
					call(t, h, "GET", "/video-references/"+source.ID+"/clip.mp4", "", nil, 404)
				}
				rendered := filepath.Join(t.TempDir(), "clip.mp4")
				must(t, os.WriteFile(rendered, upload, 0600))
				var info videoInfo
				must(t, probeVideo(t.Context(), rendered, &info))
				if info.Frames != last-first+1 {
					t.Fatalf("sent %d frames", info.Frames)
				}
			}
		})
	}
}

func TestExpiredReference(t *testing.T) {
	refs := videoReferences{dir: t.TempDir()}
	f, err := os.CreateTemp(t.TempDir(), "clip")
	must(t, err)
	must(t, f.Close())
	old := time.Now().Add(-referenceTTL - time.Second)
	must(t, os.Chtimes(f.Name(), old, old))
	link, err := refs.publish(f.Name())
	must(t, err)
	r := httptest.NewRequest("GET", link, nil)
	r.SetPathValue("token", strings.Split(link, "/")[2])
	w := httptest.NewRecorder()
	refs.serve(w, r)
	if w.Code != 404 {
		t.Fatal("expired reference accessible")
	}
}

func TestSharedReshootReference(t *testing.T) {
	dir := t.TempDir()
	cfg := config{VideoReferenceBase: "https://media.example.test"}
	db := &store{dir: dir}
	first := makeService(cfg, db, nil)
	path := filepath.Join(dir, "rendered.mp4")
	must(t, os.WriteFile(path, []byte("clip"), 0600))
	link, err := first.references.publish(path)
	must(t, err)
	must(t, os.Remove(path))
	worker := makeService(cfg, db, nil)
	payload := []byte(`{"reference_videos":["` + cfg.VideoReferenceBase + link + `"]}`)
	if !worker.validReference(payload) {
		t.Fatal("lost reference after restart")
	}
	h := newService(cfg, db)
	if call(t, h, "GET", link, "", nil, 200) != "clip" {
		t.Fatal("incorrect selected clip")
	}
	old := time.Now().Add(-referenceTTL - time.Second)
	must(t, os.Chtimes(filepath.Join(first.references.dir, strings.Split(link, "/")[2]), old, old))
	if worker.validReference(payload) {
		t.Fatal("worker accepted expired URL")
	}
	call(t, h, "GET", link, "", nil, 404)
}
