package main

import (
	"bytes"
	"encoding/json"
	"image/jpeg"
	"image/png"
	"io"
	"math"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Optional end-to-end mode exercises a built Next app as an HTTP proxy. The
// loopback test server uses a synthetic owner, with no logins or API credentials.
func videoTestOrigin(t *testing.T, backend string) string {
	t.Helper()
	project := os.Getenv("MIRA_VIDEO_TEST_FRONTEND")
	if project == "" {
		return backend
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	addr := ln.Addr().String()
	port := strconv.Itoa(ln.Addr().(*net.TCPAddr).Port)
	must(t, ln.Close())
	cmd := exec.CommandContext(t.Context(), "node", "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", port)
	cmd.Dir = project
	cmd.Env = []string{"HOME=/var/empty", "NODE_ENV=production", "NEXT_TELEMETRY_DISABLED=1", "MIRA_BACKEND_URL=" + backend, "PATH=" + os.Getenv("PATH")}
	must(t, cmd.Start())
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	for i := 0; i < 120; i++ {
		conn, err := net.DialTimeout("tcp", addr, 100*time.Millisecond)
		if err == nil {
			conn.Close()
			return "http://" + addr + "/api/mira"
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("Next test server did not start")
	return ""
}

func TestVideoWorkspaceExportRecovery(t *testing.T) {
	t.Run("constant", func(t *testing.T) { checkVideoRecovery(t, false) })
	t.Run("variable", func(t *testing.T) { checkVideoRecovery(t, true) })
}

func checkVideoRecovery(t *testing.T, variable bool) {
	ctx := t.Context()
	pool := testPool(t)
	dir := t.TempDir()
	owner := user{ID: "test-video-owner"}
	_, err := pool.Exec(ctx, `INSERT INTO mira_users(id,name,folded_name,sort_key,admin,disabled,salt,password_hash)
 VALUES ($1,$1,$1,'',false,true,'','')`, owner.ID)
	must(t, err)

	// Reopen state from disk/database on every request, never from a shared in-memory draft.
	mux := http.NewServeMux()
	mux.HandleFunc("POST /videos/import", func(w http.ResponseWriter, r *http.Request) {
		s := service{db: &store{dir: dir, pool: pool}}
		s.importVideo(w, r, owner)
	})
	media := func(w http.ResponseWriter, r *http.Request) {
		s := service{db: &store{dir: dir, pool: pool}}
		s.videoMedia(w, r, owner)
	}
	mux.HandleFunc("GET /videos/{id}/frames/{frame}", media)
	mux.HandleFunc("POST /videos/{id}/trim", media)
	mux.HandleFunc("POST /videos/{id}/export", media)
	mux.HandleFunc("GET /videos/{id}/source", media)
	mux.HandleFunc("GET /videos/{id}/timing", media)
	mux.HandleFunc("POST /workspace/assets", func(w http.ResponseWriter, r *http.Request) {
		db := &store{dir: dir, pool: pool}
		db.uploadWorkspaceAsset(w, r, owner)
	})
	mux.HandleFunc("GET /workspace/assets/{name}", func(w http.ResponseWriter, r *http.Request) {
		db := &store{dir: dir, pool: pool}
		db.workspaceAsset(w, r, owner)
	})
	mux.HandleFunc("POST /workspace", func(w http.ResponseWriter, r *http.Request) {
		db := &store{dir: dir, pool: pool}
		db.saveWorkspace(w, r, owner)
	})
	mux.HandleFunc("GET /workspace", func(w http.ResponseWriter, r *http.Request) {
		db := &store{dir: dir, pool: pool}
		db.getWorkspace(w, r, owner)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	origin := videoTestOrigin(t, server.URL)
	client := http.Client{Timeout: 30 * time.Second}
	request := func(path, contentType string, b []byte) []byte {
		t.Helper()
		method := "GET"
		if b != nil {
			method = "POST"
		}
		req, err := http.NewRequestWithContext(ctx, method, origin+path, bytes.NewReader(b))
		must(t, err)
		req.Header.Set("X-Mira-User", owner.ID)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		if b != nil {
			req.Header.Set("Content-Type", contentType)
			if strings.HasPrefix(path, "/videos") {
				req.Header.Set("X-Mira-Request", "video")
			} else {
				req.Header.Set("X-Mira-Request", "image")
			}
		}
		resp, err := client.Do(req)
		must(t, err)
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			t.Fatalf("%s %s failed with %d", method, filepath.Base(path), resp.StatusCode)
		}
		data, err := io.ReadAll(resp.Body)
		must(t, err)
		return data
	}
	input := "../docs/frame-check-48.mp4"
	want := []float64{0, 1.0 / 12, 2.0 / 12, 3.0 / 12, 4.0 / 12}
	if variable {
		src := filepath.Join(dir, "vfr.mp4")
		_, err := mediaTool(ctx, "ffmpeg", "-i", input, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=9.4",
			"-map", "0:v", "-map", "1:a", "-vf", `settb=1/10,setpts=2*N-mod(N\,2)`, "-fps_mode", "passthrough",
			"-enc_time_base:v", "filter", "-bf", "0", "-c:v", "libx264", "-crf", "16", "-c:a", "aac", src)
		must(t, err)
		input = src
		want = []float64{0, .3, .4, .7, .8}
	}
	original, err := os.ReadFile(input)
	must(t, err)
	var full, clip videoInfo
	must(t, json.Unmarshal(request("/videos/import", "video/mp4", original), &full))
	path := "/videos/" + full.ID
	var body bytes.Buffer
	m := multipart.NewWriter(&body)
	must(t, m.WriteField("first", "1"))
	must(t, m.WriteField("last", "4"))
	must(t, m.Close())
	must(t, json.Unmarshal(request(path+"/trim", m.FormDataContentType(), body.Bytes()), &clip))
	if full.Frames != 48 || clip.Frames != 4 {
		t.Fatal("wrong input or trim frame count")
	}
	cut := "/videos/" + clip.ID
	before := request(cut+"/source", "", nil)
	var times []float64
	must(t, json.Unmarshal(request(cut+"/timing", "", nil), &times))
	check := func(got []float64) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatal("wrong number of frame timestamps")
		}
		for i, v := range want {
			if math.Abs(got[i]-v) > .0001 {
				t.Fatalf("wrong timestamps: got %v want %v", got, want)
			}
		}
	}
	check(times)
	storeAsset := func(data []byte, typ string) string {
		var ref struct{ Src string }
		must(t, json.Unmarshal(request("/workspace/assets", typ, data), &ref))
		if !strings.HasPrefix(ref.Src, assetPrefix) {
			t.Fatal("reference missing")
		}
		return ref.Src
	}
	ref := storeAsset(request(cut+"/frames/0", "", nil), "image/png")
	replacement, err := png.Decode(bytes.NewReader(request(path+"/frames/23", "", nil)))
	must(t, err)
	var jpg bytes.Buffer
	must(t, jpeg.Encode(&jpg, replacement, &jpeg.Options{Quality: 98}))
	edit := storeAsset(jpg.Bytes(), "image/jpeg")

	type draft struct {
		Video     *videoInfo        `json:"video,omitempty"`
		Reference string            `json:"reference"`
		Edits     map[string]string `json:"videoEdits,omitempty"`
	}
	type node struct {
		ID      int      `json:"id"`
		Draft   draft    `json:"draft"`
		Results []string `json:"results"`
	}
	nodes := []node{{1, draft{Video: &full}, []string{}}, {2, draft{Video: &clip}, []string{}}, {3, draft{Reference: ref}, []string{}}}
	board := map[string]any{"active": 2, "nodes": nodes, "next": 4}
	item := map[string]any{"id": "sample", "board": board, "title": "test"}
	workspace := map[string]any{"currentId": "sample", "items": []any{item}, "history": []any{}, "favorites": []any{}}
	for revision := 0; revision < 2; revision++ {
		if revision == 1 {
			nodes[1].Draft.Edits = map[string]string{"3": edit}
		}
		payload, err := json.Marshal(map[string]any{"workspace": workspace, "revision": revision})
		must(t, err)
		request("/workspace", "application/json", payload)
	}
	var restored struct {
		Revision  int
		Workspace struct {
			Items []struct{ Board struct{ Nodes []node } }
		}
	}
	must(t, json.Unmarshal(request("/workspace", "", nil), &restored))
	saved := restored.Workspace.Items[0].Board.Nodes
	if restored.Revision != 2 || len(saved) != 3 || saved[0].Draft.Video.ID != full.ID || saved[1].Draft.Video.ID != clip.ID || saved[2].Draft.Reference != ref || saved[1].Draft.Edits["3"] != edit {
		t.Fatal("workspace recovery mismatch")
	}
	var restoredTimes []float64
	must(t, json.Unmarshal(request("/videos/"+saved[1].Draft.Video.ID+"/timing", "", nil), &restoredTimes))
	check(restoredTimes)
	imageData := request(strings.TrimPrefix(saved[1].Draft.Edits["3"], "/api/mira"), "", nil)
	if !bytes.Equal(imageData, jpg.Bytes()) {
		t.Fatal("edited image bytes changed")
	}
	body.Reset()
	m = multipart.NewWriter(&body)
	part, err := m.CreateFormFile("3", "frame")
	must(t, err)
	_, err = part.Write(imageData)
	must(t, err)
	must(t, m.Close())
	output := request(cut+"/export", m.FormDataContentType(), body.Bytes())
	dest := filepath.Join(dir, "edited.mp4")
	must(t, os.WriteFile(dest, output, 0600))
	var info videoInfo
	must(t, probeVideo(ctx, dest, &info))
	if info.Frames != 4 || info.Width != 960 || info.Height != 540 {
		t.Fatal("export dimensions/count")
	}
	exportTimes, err := frameTimes(ctx, dest, info)
	must(t, err)
	check(exportTimes)
	for i, expected := range []int{2, 3, 4, 24} {
		data, err := extractFrame(ctx, dest, i)
		must(t, err)
		img, err := png.Decode(bytes.NewReader(data))
		must(t, err)
		for k := range 48 {
			r, g, b, _ := img.At(96+16*k+6, 404).RGBA()
			if (r+g+b > 85000) != (k+1 == expected) {
				t.Fatalf("export frame %d is not sample %02d", i+1, expected)
			}
		}
	}
	audio, err := mediaTool(ctx, "ffprobe", "-select_streams", "a:0", "-show_entries", "stream=duration", "-of", "csv=p=0", dest)
	must(t, err)
	secs, err := strconv.ParseFloat(string(bytes.TrimSpace(audio)), 64)
	must(t, err)
	if math.Abs(secs-want[4]) > .023 {
		t.Fatalf("bad audio duration: %f", secs)
	}
	if !bytes.Equal(original, request(path+"/source", "", nil)) || !bytes.Equal(before, request(cut+"/source", "", nil)) {
		t.Fatal("source changed")
	}
	t.Logf("workspace revision 2: 3 nodes, 1 replacement; output 02 03 04 24, audio %.3f s, both originals identical", secs)
}
