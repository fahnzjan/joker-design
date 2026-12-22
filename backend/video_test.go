package main

import (
	"bytes"
	"context"
	"encoding/json"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type videoTransport func(*http.Request) (*http.Response, error)

func (f videoTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestVideoRoutes(t *testing.T) {
	for _, v := range videoSpecs {
		m := model{ID: v.Model, Routes: []string{"openai-video"}}
		if m.videoEnabled() {
			t.Fatal("implicit binding")
		}
		m.VideoRoute = v.Listing
		list := normalizeModels([]model{m})
		if len(list) != 1 || !list[0].videoEnabled() {
			t.Fatal("missing route")
		}
		channels := []credential{{tokenInfo: tokenInfo{ID: "a", Models: list}}, {tokenInfo: tokenInfo{ID: "b", Models: list}}}
		items := videoCatalog(channels)
		if len(items) != 2 || items[0].Variant == items[1].Variant || len(catalog(channels)) != 0 {
			t.Fatal("catalog isolation")
		}
		channels[0].Disabled = true
		if len(videoCatalog(channels)) != 1 {
			t.Fatal("disabled route")
		}
		m.ID = "unrelated"
		if m.videoEnabled() {
			t.Fatal("listing/model mismatch")
		}
		in := videoInput{Prompt: "test", Seconds: 5, Ratio: "16:9", Resolution: v.Resolutions[0]}
		audio := false
		if v.Audio {
			in.Audio = &audio
		}
		b, err := v.payload(in)
		must(t, err)
		var fields map[string]any
		if v.Listing == "6225" {
			req := httptest.NewRequest(http.MethodPost, "/v1/videos", bytes.NewReader(b.data))
			req.Header.Set("Content-Type", b.contentType)
			must(t, req.ParseMultipartForm(1<<20))
			fields = map[string]any{}
			for k, values := range req.MultipartForm.Value {
				fields[k] = values[0]
			}
		} else {
			if b.contentType != "application/json" {
				t.Fatal("unexpected encoding for other listing")
			}
			must(t, json.Unmarshal(b.data, &fields))
		}
		if (fields["duration"] != nil) != (v.Listing == "30657") || (fields["ratio"] != nil) != (v.Listing == "30657") || (fields["size"] != nil) == (v.Listing == "30657") || (fields["seconds"] != nil) == (v.Listing == "30657") || (fields["generate_audio"] != nil) != v.Audio || fields["resolution"] != v.Resolutions[0] {
			t.Fatal("wrong wire fields")
		}
		var reply videoReply
		must(t, json.Unmarshal([]byte(`{"id":"platform","task_id":"other","status":"completed","video_url":"seven","task_result":{"videos":[{"url":"pix"}]}}`), &reply))
		if v.jobID(reply) != "platform" || v.resultURL(reply) != map[bool]string{true: "seven", false: "pix"}[v.Listing == "30657"] {
			t.Fatal("response field")
		}
		reply.Status = "failed"
		if v.resultURL(reply) != "" {
			t.Fatal("failed result")
		}
		in.Seconds = v.Max + 1
		if _, err := v.payload(in); err == nil {
			t.Fatal("duration")
		}
		in.Seconds = 5
		in.Resolution = "unsupported"
		if _, err := v.payload(in); err == nil {
			t.Fatal("resolution")
		}
		in.Resolution = v.Resolutions[0]
		in.Ratio = "invalid"
		if _, err := v.payload(in); err == nil {
			t.Fatal("ratio")
		}
		if !v.Audio {
			in.Ratio = "1:1"
			in.Audio = &audio
			if _, err := v.payload(in); err == nil {
				t.Fatal("audio")
			}
		}
	}
}
func TestVideoHTTP(t *testing.T) {
	calls := 0
	s := service{cfg: config{BaseURL: "https://example.invalid/v1"}, client: &http.Client{Transport: videoTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		want := []string{"POST /v1/videos", "GET /v1/videos/test_job"}
		if r.Method+" "+r.URL.Path != want[calls-1] {
			t.Fatal("wrong request")
		}
		if r.Method == "POST" {
			if !strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data; boundary=") {
				t.Fatal("missing multipart boundary")
			}
			must(t, r.ParseMultipartForm(1<<20))
			fields := r.MultipartForm.Value
			expected := map[string]string{"model": "minimax-h3", "prompt": "镜头向前 & 风+水\n第二行", "resolution": "480p", "seconds": "5", "size": "16:9"}
			if len(fields) != len(expected) || len(r.MultipartForm.File) != 0 {
				t.Fatal("unexpected multipart fields")
			}
			for k, v := range expected {
				if len(fields[k]) != 1 || fields[k][0] != v {
					t.Fatalf("incorrect form field %s", k)
				}
			}
		} else if r.Header.Get("Content-Type") != "" || r.ContentLength != 0 {
			t.Fatal("poll must remain bodyless")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"status":"queued","id":"test_job"}`))}, nil
	})}}
	body, err := videoSpecs[0].payload(videoInput{Prompt: "镜头向前 & 风+水\n第二行", Seconds: 5, Resolution: "480p", Ratio: "16:9"})
	must(t, err)
	reply, err := s.callVideoAPI(t.Context(), "", "", body)
	must(t, err)
	_, err = s.callVideoAPI(t.Context(), "", reply.ID, videoPayload{})
	must(t, err)
	if _, err = s.callVideoAPI(t.Context(), "", "../other", videoPayload{}); err == nil || calls != 2 {
		t.Fatal("invalid poll")
	}
	for _, ip := range []string{"127.0.0.1", "::1", "::ffff:192.168.1.1", "169.254.169.254", "100.64.1.1", "fc00::1", "0.0.0.0"} {
		if publicMediaAddr(netip.MustParseAddr(ip)) {
			t.Fatal("private media host")
		}
	}
	_ = newService(config{}, &store{})
}
func TestVideoFrameWorkflow(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	file := filepath.Join(dir, "test.mp4")
	_, err := mediaTool(ctx, "ffmpeg", "-f", "lavfi", "-i", "color=c=red:s=128x96:r=6:d=1", "-f", "lavfi", "-i", "anullsrc=d=1", "-c:v", "libx264", "-c:a", "aac", file)
	must(t, err)
	s := service{db: &store{dir: dir}}
	original, err := os.ReadFile(file)
	must(t, err)
	u := user{ID: "alice"}
	w := httptest.NewRecorder()
	s.importVideo(w, httptest.NewRequest("POST", "/videos/import", bytes.NewReader(original)), u)
	var info videoInfo
	must(t, json.Unmarshal(w.Body.Bytes(), &info))
	if info.Frames != 6 || info.Width != 128 || !localVideoID.MatchString(info.ID) {
		t.Fatalf("import status %d", w.Code)
	}
	media := func(owner user, frame string, body io.Reader, ct string) *httptest.ResponseRecorder {
		method := "GET"
		if ct != "" {
			method = "POST"
		}
		req := httptest.NewRequest(method, "/videos/"+info.ID+"/source", body)
		req.SetPathValue("id", info.ID)
		req.SetPathValue("frame", frame)
		req.Header.Set("Content-Type", ct)
		out := httptest.NewRecorder()
		s.videoMedia(out, req, owner)
		return out
	}
	if media(user{ID: "bob"}, "0", nil, "").Code != 404 || media(u, "6", nil, "").Code != 400 || media(u, "0", nil, "").Code != 200 {
		t.Fatal("owner or bounds")
	}
	blue, err := mediaTool(ctx, "ffmpeg", "-f", "lavfi", "-i", "color=c=blue:s=64x64", "-frames:v", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1")
	must(t, err)
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for _, n := range []string{"0", "3", "5"} {
		part, err := form.CreateFormFile(n, "input.png")
		must(t, err)
		_, err = part.Write(blue)
		must(t, err)
	}
	must(t, form.Close())
	res := media(u, "", &body, form.FormDataContentType())
	if res.Code != 200 {
		t.Fatalf("export %d", res.Code)
	}
	output := filepath.Join(dir, "out.mp4")
	must(t, os.WriteFile(output, res.Body.Bytes(), 0600))
	for i := 0; i < 6; i++ {
		b, err := extractFrame(ctx, output, i)
		must(t, err)
		img, err := png.Decode(bytes.NewReader(b))
		must(t, err)
		red, _, blue, _ := img.At(36, 36).RGBA()
		if (blue > red) != (i == 0 || i == 3 || i == 5) {
			t.Errorf("frame %d changed incorrectly", i)
		}
	}
	audio, err := mediaTool(ctx, "ffprobe", "-select_streams", "a:0", "-show_entries", "stream=codec_name", output)
	must(t, err)
	if !bytes.Contains(audio, []byte("aac")) {
		t.Fatal("audio lost")
	}
	if !bytes.Equal(media(u, "", nil, "").Body.Bytes(), original) {
		t.Fatal("source changed")
	}
}

func TestVideoEmptyCatalogAndAdmin(t *testing.T) {
	db := &store{pool: testPool(t), dir: t.TempDir()}
	s := newService(config{BaseURL: "https://subrouter.ai/v1"}, db)
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest("GET", "/video-models", nil))
	if w.Code != 200 || strings.TrimSpace(w.Body.String()) != "[]" {
		t.Fatal("unexpected video availability")
	}
	for _, path := range []string{"/videos", "/videos/import", "/videos/" + strings.Repeat("a", 48) + "/export"} {
		w = httptest.NewRecorder()
		s.ServeHTTP(w, httptest.NewRequest("POST", path, nil))
		if w.Code != 401 {
			t.Errorf("unguarded %s", path)
		}
	}
	w = httptest.NewRecorder()
	db.listTokens(w, httptest.NewRequest("GET", "/admin/tokens", nil), user{Admin: true})
	var response struct {
		Routes []videoSpec `json:"video_routes"`
	}
	must(t, json.Unmarshal(w.Body.Bytes(), &response))
	if len(response.Routes) != 4 {
		t.Fatal("missing video options")
	}
	for i, expected := range []string{"6225", "11101", "30657", "31020"} {
		if response.Routes[i].Listing != expected {
			t.Fatal("wrong video listing")
		}
	}
}

func TestVideoNumberedSample(t *testing.T) {
	ctx := t.Context()
	src, err := os.Open("../docs/frame-check-48.mp4")
	must(t, err)
	defer src.Close()
	tmp := t.TempDir()
	var info videoInfo
	must(t, storeVideo(ctx, tmp, src, &info))
	if info.Frames != 48 || info.Width != 960 || info.Height != 540 {
		t.Fatal("sample metadata")
	}
	source := filepath.Join(tmp, "source.mp4")
	first, err := extractFrame(ctx, source, 0)
	must(t, err)
	must(t, saveReplacement(filepath.Join(tmp, "24.png"), bytes.NewReader(first)))
	output, err := exportVideo(ctx, source, tmp, info, []int{24})
	must(t, err)
	// Frame 25 shows two at left, and its neighbors do too. Sample the top
	// left segment of the leading zero in frame 01, absent in the digit two.
	for _, i := range []int{23, 24, 25} {
		b, err := extractFrame(ctx, output, i)
		must(t, err)
		img, err := png.Decode(bytes.NewReader(b))
		must(t, err)
		r, _, _, _ := img.At(351, 204).RGBA()
		if (r > 32768) != (i == 24) {
			t.Fatalf("wrong number on frame %d", i+1)
		}
	}
}
