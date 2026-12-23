package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func downloadTestResponse(r *http.Request, status int, location string, data []byte) *http.Response {
	res := &http.Response{Request: r, StatusCode: status, Body: io.NopCloser(bytes.NewReader(data)), ContentLength: int64(len(data)), Header: make(http.Header)}
	if location != "" {
		res.Header.Set("Location", location)
	}
	return res
}

func TestVideoResultContentEndpoint(t *testing.T) {
	spec := videoSpec{Protocol: &videoProtocol{Result: "video_url"}}
	const endpoint = "https://subrouter.ai/v1/videos/job42/content"
	for _, tc := range []struct {
		name, url string
		want      bool
	}{
		{"current job", endpoint, true},
		{"missing result", "", true},
		{"different job", "https://subrouter.ai/v1/videos/job43/content", false},
		{"other origin", "https://cdn.invalid/v1/videos/job42/content", false},
		{"signed link", endpoint + "?signature=example", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out := videoReply{Status: "completed", VideoURL: tc.url}
			if got := spec.useContent("job42", out); got != tc.want {
				t.Fatalf("useContent = %v, want %v", got, tc.want)
			}
		})
	}
	if spec.useContent("job42", videoReply{Status: "in_progress", VideoURL: endpoint}) {
		t.Fatal("download before completion")
	}
}

// Both transports are in-memory. Never access a real API, user, or credential.
func TestVideoContentRecovery(t *testing.T) {
	db := fixtureStore(t)
	sample, err := os.ReadFile("../docs/frame-check-48.mp4")
	must(t, err)
	const cdn = "https://cdn.invalid/movie.mp4"
	const backup = "https://files.invalid/backup.mp4"
	for _, tc := range []struct {
		name             string
		status           int
		location, direct string
		mediaCalls       int
	}{
		{"302 without direct link", 302, cdn, "", 1},
		{"200 file", 200, "", backup, 0},
		{"separate direct fallback", 404, "", backup, 1},
		{"unavailable redirect falls back", 302, cdn, backup, 2},
		{"invalid file falls back", 200, "", backup, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			apiCalls, mediaCalls := 0, 0
			s := service{cfg: config{BaseURL: subRouterVideoBase}, client: &http.Client{Transport: videoTransport(func(r *http.Request) (*http.Response, error) {
				apiCalls++
				if r.Method != "GET" || r.URL.String() != subRouterVideoBase+"/videos/test_job/content" || apiCalls > 1 {
					t.Fatal("unexpected API request")
				}
				if _, present := r.Header["Authorization"]; !present {
					t.Fatal("missing API authorization header")
				}
				var body []byte
				if tc.status == 200 {
					body = sample
				}
				if tc.name == "invalid file falls back" {
					body = []byte("opaque")
				}
				return downloadTestResponse(r, tc.status, tc.location, body), nil
			})}}
			dl := videoDownloader{
				content: func(ctx context.Context) (*http.Response, error) { return s.videoContent(ctx, "test_job", "") },
				mediaTransport: videoTransport(func(r *http.Request) (*http.Response, error) {
					mediaCalls++
					if r.Method != "GET" || (r.URL.String() != cdn && r.URL.String() != backup) {
						t.Fatal("unexpected media request")
					}
					for _, name := range []string{"Authorization", "Cookie", "Referer"} {
						if _, present := r.Header[name]; present {
							t.Fatal("private header on media request")
						}
					}
					if r.URL.String() == cdn && tc.direct == backup {
						return downloadTestResponse(r, 403, "", nil), nil
					}
					return downloadTestResponse(r, 200, "", sample), nil
				}),
			}
			rec := videoRecord{Info: videoInfo{ID: randomID(), Status: "in_progress", Receipt: &videoReceipt{Stage: "submit", Code: "accepted"},
				LastQuery: &videoReceipt{Stage: "download", Code: "download", HTTP: 200}}, UpstreamID: "test_job"}
			must(t, db.insertVideo(t.Context(), "u1", rec, videoChoice{}, videoPayload{}))
			rec, err := db.readVideo(t.Context(), "u1", rec.Info.ID)
			must(t, err)
			out := videoReply{Status: "completed", meta: videoReceipt{HTTP: 200}}
			if tc.direct != "" {
				must(t, json.Unmarshal([]byte(`{"videos":[{"url":"`+tc.direct+`"}]}`), &out.Result))
			}
			rec.queried(t.Context(), dir, videoSpecs[0], out, nil, time.Now(), dl)
			must(t, db.saveVideo(t.Context(), "u1", rec))
			got, err := db.readVideo(t.Context(), "u1", rec.Info.ID)
			must(t, err)
			if got.Info.Status != "completed" || got.Info.Frames != 48 || got.Info.Width != 960 || got.Info.Height != 540 ||
				got.Info.LastQuery.ContentHTTP != tc.status || got.Info.LastQuery.Code != "ok" || got.Info.Receipt.Code != "accepted" || got.UpstreamID != "test_job" {
				t.Fatalf("bad recovery status=%s code=%s", got.Info.Status, got.Info.LastQuery.Code)
			}
			if apiCalls != 1 || mediaCalls != tc.mediaCalls {
				t.Fatalf("unexpected GET counts %d %d", apiCalls, mediaCalls)
			}
			b, err := os.ReadFile(filepath.Join(dir, "source.mp4"))
			must(t, err)
			if !bytes.Equal(b, sample) {
				t.Fatal("downloaded file differs")
			}
			var job []byte
			must(t, db.pool.QueryRow(t.Context(), "SELECT result FROM mira_generation_jobs WHERE id=$1", rec.Info.ID).Scan(&job))
			if bytes.Contains(job, []byte(".invalid")) {
				t.Fatal("media URL persisted")
			}
		})
	}
}

func TestVideoDownloadFailures(t *testing.T) {
	const cdn = "https://cdn.invalid/media"
	for _, tc := range []struct {
		name, location, code string
		mediaCalls, status   int
	}{
		{"non TLS", "http://cdn.invalid/test", "media_redirect", 0, 302},
		{"nonstandard port", "https://cdn.invalid:8443/test", "media_redirect", 0, 302},
		{"loopback", "https://127.0.0.1/test", "media_host", 0, 0},
		{"private IPv6", "https://[fd00::1]/test", "media_host", 0, 0},
		{"same URL", "https://cdn.invalid/media", "media_http", 1, 403},
		{"relative redirect loop", cdn, "media_redirect", 1, 0},
		{"too large", cdn, "media_size", 1, 200},
		{"empty", cdn, "media_empty", 1, 200},
		{"invalid MP4", cdn, "media_probe", 1, 200},
		{"timeout", cdn, "media_timeout", 1, 0},
		{"read interrupted", cdn, "media_read", 1, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			count := 0
			dl := videoDownloader{
				content: func(ctx context.Context) (*http.Response, error) {
					r, _ := http.NewRequestWithContext(ctx, "GET", "https://api.invalid/content", nil)
					return downloadTestResponse(r, 302, tc.location, nil), nil
				},
				mediaTransport: videoTransport(func(r *http.Request) (*http.Response, error) {
					count++
					if count > 1 || r.Method != "GET" || r.URL.String() != cdn {
						t.Fatal("unexpected media request")
					}
					res := downloadTestResponse(r, 200, "", nil)
					switch tc.name {
					case "same URL":
						res.StatusCode = 403
					case "relative redirect loop":
						res.StatusCode = 302
						res.Header.Set("Location", "/media")
					case "too large":
						res.ContentLength = maxVideoBytes + 1
					case "invalid MP4":
						res = downloadTestResponse(r, 200, "", []byte("opaque"))
					case "timeout":
						return nil, context.DeadlineExceeded
					case "read interrupted":
						res.Body = io.NopCloser(brokenMediaReader{})
					}
					return res, nil
				}),
			}
			rec := videoRecord{Info: videoInfo{Status: "in_progress", Receipt: &videoReceipt{Code: "accepted"}}, UpstreamID: "test_job"}
			out := videoReply{Status: "completed", meta: videoReceipt{HTTP: 200}}
			if tc.name == "same URL" {
				must(t, json.Unmarshal([]byte(`{"videos":[{"url":"`+cdn+`"}]}`), &out.Result))
			}
			rec.queried(t.Context(), dir, videoSpecs[0], out, nil, time.Now(), dl)
			d := rec.Info.LastQuery
			if count != tc.mediaCalls || d.Stage != "download" || d.Code != tc.code || d.HTTP != tc.status || d.ContentHTTP != 302 || d.PollHTTP != 200 || d.Message == "" {
				t.Fatalf("unexpected failure code %s http %d calls %d", d.Code, d.HTTP, count)
			}
			if rec.Info.Status != "in_progress" || rec.UpstreamID != "test_job" || rec.Info.Receipt.Code != "accepted" {
				t.Fatal("lost retryable job")
			}
			fields, err := json.Marshal(rec.Info)
			must(t, err)
			for _, value := range []string{"test_job", ".invalid", "opaque", "127.0.0.1", "HTTP 200"} {
				if strings.Contains(string(fields), value) {
					t.Fatal("unsafe or misleading diagnostic")
				}
			}
			files, err := os.ReadDir(dir)
			must(t, err)
			if len(files) != 0 {
				t.Fatal("failed download left media on disk")
			}
		})
	}
}

type brokenMediaReader struct{}

func (brokenMediaReader) Read([]byte) (int, error) { return 0, io.ErrUnexpectedEOF }

func TestVideoContentBinding(t *testing.T) {
	s := service{cfg: config{BaseURL: "https://unrelated.invalid/v1"}, client: &http.Client{Transport: videoTransport(func(*http.Request) (*http.Response, error) { t.Fatal("unexpected request"); return nil, nil })}}
	if _, err := s.videoContent(t.Context(), "test_job", ""); err == nil {
		t.Fatal("wrong origin accepted")
	}
	s.cfg.BaseURL = subRouterVideoBase
	if _, err := s.videoContent(t.Context(), "../other", ""); err == nil {
		t.Fatal("wrong job id accepted")
	}
	dl := videoDownloader{content: func(context.Context) (*http.Response, error) { return nil, videoIssue("binding") }, mediaTransport: s.client.Transport}
	if err := dl.save(t.Context(), t.TempDir(), "https://cdn.invalid/test", &videoInfo{}, &videoReceipt{}); err != videoIssue("binding") {
		t.Fatal("disabled channel went to fallback")
	}
}

func TestMissingURLDownloadAndAdminRecovery(t *testing.T) {
	db := fixtureStore(t)
	l := videoListing()
	item := describeModel(discoveryEntry{ID: l.Model}, merchantHint{}, []marketplaceListing{l}, true)
	sample, err := os.ReadFile("../docs/frame-check-48.mp4")
	must(t, err)
	submits, downloads := 0, 0
	h := newServiceWithTransport(config{BaseURL: subRouterVideoBase}, db, videoTransport(func(r *http.Request) (*http.Response, error) {
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/videos":
			submits++
			return downloadTestResponse(r, 200, "", []byte(`{"id":"job42","status":"queued"}`)), nil
		case "GET /v1/videos/job42":
			return downloadTestResponse(r, 200, "", []byte(`{"status":"completed","progress":100}`)), nil
		case "GET /v1/videos/job42/content":
			downloads++
			if downloads == 1 {
				return downloadTestResponse(r, 503, "", nil), nil
			}
			return downloadTestResponse(r, 200, "", sample), nil
		case "GET /v1/tasks/job42":
			return downloadTestResponse(r, 200, "", []byte(`{"id":"job42","type":"video","status":"completed","created_at":1000,"completed_at":1040}`)), nil
		default:
			t.Fatal("unexpected call")
			return nil, nil
		}
	}))
	body, err := json.Marshal(tokenInfo{ID: "fixture-channel", Name: "Fixture", Models: []model{item.model}})
	must(t, err)
	call(t, h, "POST", "/admin/tokens", "application/json", bytes.NewReader(body), 200)
	var routes []videoChoice
	must(t, json.Unmarshal([]byte(call(t, h, "GET", "/video-models", "", nil, 200)), &routes))
	var clip videoInfo
	must(t, json.Unmarshal([]byte(call(t, h, "POST", "/videos", "application/json", strings.NewReader(`{"variant":"`+routes[0].Variant+`","prompt":"sample","seconds":5,"resolution":"720p","ratio":"16:9"}`), 200)), &clip))
	path := "/videos/" + clip.ID
	call(t, h, "GET", path, "", nil, 502)
	history := func(status string) generationRecord {
		t.Helper()
		var page struct {
			Records []generationRecord
			Stats   generationStats
		}
		must(t, json.Unmarshal([]byte(call(t, h, "GET", "/admin/generations?kind=video&status="+status, "", nil, 200)), &page))
		if len(page.Records) != 1 || page.Records[0].Status != status || page.Stats.Processing != 0 {
			t.Fatal("incorrect delivery state")
		}
		return page.Records[0]
	}
	if row := history("failed"); row.Error == "" || row.LastQuery.Stage != "download" {
		t.Fatal("download failure not shown")
	}
	must(t, json.Unmarshal([]byte(call(t, h, "GET", path, "", nil, 200)), &clip))
	if row := history("completed"); row.Error != "" || clip.Status != "completed" || clip.Frames == 0 || submits != 1 || downloads != 2 {
		t.Fatal("lost recovery or resubmitted")
	}
}
