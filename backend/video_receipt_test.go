package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestVideoReceipt(t *testing.T) {
	db := fixtureStore(t)
	spec := videoSpecs[0]
	body, err := spec.payload(videoInput{Prompt: "sample", Seconds: 5, Resolution: "480p", Ratio: "16:9"})
	must(t, err)
	for _, tc := range []struct {
		code  string
		http  int
		input string
		state string
	}{
		{"accepted", 200, `{"id":"fake_job","status":"queued","seconds":"5","task_id":42,"task_result":"opaque"}`, "queued"},
		{"error_field", 200, `{"error":{"message":"opaque"}}`, "unknown"},
		{"missing_id", 200, `{"task_id":"opaque","status":"queued"}`, "unknown"},
		{"invalid_id", 200, `{"id":42}`, "unknown"},
		{"invalid_id", 200, `{"id":"../opaque"}`, "unknown"},
		{"failed", 200, `{"status":"failed","error":"opaque"}`, "failed"},
		{"json", 200, `{"id":"opaque"} trailing`, "unknown"},
		{"json", 204, "", "unknown"},
		{"large", 200, strings.Repeat(" ", 1<<20+1), "unknown"},
		{"redirect", 307, "opaque", "unknown"},
		{"parameters", 400, "opaque", "unknown"},
		{"auth", 401, "opaque", "unknown"},
		{"billing", 402, "opaque", "unknown"},
		{"auth", 403, "opaque", "unknown"},
		{"endpoint", 404, "opaque", "unknown"},
		{"timeout", 408, "opaque", "unknown"},
		{"parameters", 422, "opaque", "unknown"},
		{"rate", 429, "opaque", "unknown"},
		{"server", 503, "opaque", "unknown"},
		{"timeout", 0, "", "unknown"},
		{"network", 0, "", "unknown"},
	} {
		t.Run(tc.code, func(t *testing.T) {
			calls := 0
			s := service{cfg: config{BaseURL: "https://example.invalid/v1"}, client: &http.Client{Transport: videoTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.Method != "POST" || r.URL.Path != "/v1/videos" {
					t.Fatal("unexpected request")
				}
				if tc.code == "network" {
					return nil, errors.New("opaque")
				}
				if tc.http == 0 {
					return nil, context.DeadlineExceeded
				}
				return &http.Response{StatusCode: tc.http, Body: io.NopCloser(strings.NewReader(tc.input))}, nil
			})}}
			start := time.Now()
			out, err := s.callVideoAPI(t.Context(), "", "", body)
			rec := videoRecord{Info: videoInfo{ID: randomID(), Status: "submitting"}}
			rec.submitted(spec, out, err, start)
			d := rec.Info.Receipt
			if calls != 1 || d.Stage != "submit" || d.Code != tc.code || d.HTTP != tc.http || rec.Info.Status != tc.state || d.ElapsedMS < 0 {
				t.Fatalf("wrong outcome %s %s", d.Code, rec.Info.Status)
			}
			if (rec.UpstreamID == "fake_job") != (tc.code == "accepted") || tc.code != "accepted" && (rec.UpstreamID != "" || d.Message == "") {
				t.Fatal("unsafe task state")
			}
			if tc.code == "missing_id" && (!d.HasTaskID || d.HasID || videoSpecs[2].jobID(out) != "opaque") {
				t.Fatal("provider-specific ID rules")
			}
			must(t, db.insertVideo(t.Context(), "u1", rec, videoChoice{}, videoPayload{}))
			restored, err := db.readVideo(t.Context(), "u1", rec.Info.ID)
			must(t, err)
			if *restored.Info.Receipt != *d {
				t.Fatal("receipt lost on reload")
			}
			public, err := json.Marshal(restored.Info)
			must(t, err)
			for _, bad := range []string{"opaque", "fake_job", "example.invalid", "sample"} {
				if bytes.Contains(public, []byte(bad)) {
					t.Fatal("unexpected upstream data")
				}
			}
		})
	}
	var rec videoRecord
	rec.submitted(spec, videoReply{}, videoIssue("binding"), time.Now())
	if rec.Info.Status != "failed" || rec.Info.Receipt.Code != "binding" || rec.Info.Receipt.HTTP != 0 {
		t.Fatal("binding is local")
	}
}

func TestVideoParameterReceipt(t *testing.T) {
	for _, tc := range []struct {
		status     int
		body, want string
	}{
		{400, `{"error":{"param":"seconds","message":"opaque"},"id":"opaque"}`, "seconds"},
		{422, `{"param":"resolution","message":"opaque"}`, "resolution"},
		{400, `{"error":{"message":"opaque: json: cannot unmarshal number into Go struct field VideoRequest.seconds of type string"}}`, "seconds"},
		{400, `{"error":"opaque: cannot unmarshal number into Go struct field VideoRequest.Seconds of type string"}`, "seconds"},
		{400, `{"error":{"message":"invalid parameter: generate_audio (opaque)"}}`, "generate_audio"},
		{400, `{"message":"reference_videos must be an array: opaque"}`, "reference_videos"},
		{400, `{"error":"invalid parameter: opaque"}`, ""},
		{400, `{"error":{"param":"seconds opaque"}}`, ""},
		{400, `{"error":{"message":"opaque seconds"}}`, ""},
		{400, `{"error":{"param":"size"}}` + strings.Repeat(" ", 16<<10), ""},
		{400, `{"error":{"param":"size"}} trailing`, ""},
		{403, `{"error":{"param":"seconds"}}`, ""},
	} {
		var out videoReply
		err := out.decode(&http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))})
		var rec videoRecord
		rec.submitted(videoSpecs[0], out, err, time.Now())
		d := rec.Info.Receipt
		if d.Parameter != tc.want || d.Code != string(httpIssue(tc.status)) || rec.Info.Status != "unknown" || rec.UpstreamID != "" {
			t.Fatalf("unexpected receipt %+v", d)
		}
		if tc.want != "" && !strings.HasSuffix(d.Message, " "+tc.want) {
			t.Fatal("missing field in user-facing message")
		}
		data, err := json.Marshal(rec)
		must(t, err)
		if bytes.Contains(data, []byte("opaque")) {
			t.Fatal("upstream data in job record")
		}
	}
}

func TestVideoHistory(t *testing.T) {
	db := &store{pool: testPool(t), dir: t.TempDir()}
	ctx := t.Context()
	u := user{ID: "test-owner"}
	_, err := db.pool.Exec(ctx, `INSERT INTO mira_users(id,name,folded_name,sort_key,admin,disabled,salt,password_hash)
 VALUES ($1,$1,$1,'',false,true,'','')`, u.ID)
	must(t, err)
	_, err = db.pool.Exec(ctx, `INSERT INTO mira_generations(id,created_at,document) VALUES('image','2026-01-01',
 '{"id":"image","kind":"generation","model":"photo","status":"completed","user_id":"test-owner","created_at":"2026-01-01T00:00:00Z","usage":{"total_tokens":7}}')`)
	must(t, err)
	type page struct {
		Records []generationRecord
		Stats   generationStats
		Overall generationStats
		Recent  []generationRecord `json:"recent_generations"`
	}
	query := func(path string) page {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", path, nil)
		if strings.Contains(path, "overview") {
			db.overview(w, r, user{Admin: true})
		} else {
			db.listGenerations(w, r, user{Admin: true})
		}
		if w.Code != 200 || strings.Contains(w.Body.String(), "opaque") {
			t.Fatalf("bad or unsafe history HTTP %d", w.Code)
		}
		var resp page
		must(t, json.Unmarshal(w.Body.Bytes(), &resp))
		return resp
	}
	if p := query("/admin/generations"); p.Stats.Total != 1 || p.Records[0].ID != "image" {
		t.Fatal("image-only regression")
	}
	id := randomID()
	old := videoRecord{Info: videoInfo{ID: id, Name: "PixStudio · minimax-h3", Status: "unknown", Created: time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC).UnixMilli()}, Variant: "opaque"}
	must(t, db.insertVideo(ctx, u.ID, old, videoChoice{}, videoPayload{}))
	snapshot := func() []byte {
		var data []byte
		must(t, db.pool.QueryRow(ctx, "SELECT to_jsonb(j) FROM mira_generation_jobs j WHERE id=$1 AND user_id=$2", id, u.ID).Scan(&data))
		return data
	}
	before := snapshot()
	for i, status := range []string{"queued", "failed", "completed", "in_progress", "import", "cut"} {
		rec := old
		rec.Info.ID = randomID()
		rec.Info.Status = status
		rec.Prompt = "云海" + status
		rec.Info.Created += int64(i+1) * 1000
		rec.Info.Resolution, rec.Info.Ratio, rec.Info.Seconds = "480p", "16:9", 5
		rec.UpstreamID = "opaque"
		rec.Info.Receipt = &videoReceipt{HTTP: 200, Code: "accepted", Stage: "submit", HasID: true}
		if status == "import" || status == "cut" {
			rec.Variant = ""
			rec.Info.Status = "completed"
		}
		must(t, db.insertVideo(ctx, u.ID, rec, videoChoice{}, videoPayload{}))
	}
	const list = "/admin/generations?"
	p := query(list + "kind=video&status=failed&model=minimax-h3&user_id=test-owner&q=" + id)
	if len(p.Records) != 1 || p.Records[0].ID != id || p.Records[0].Error == "" || p.Records[0].Receipt != nil || p.Stats.Failed != 1 || p.Stats.Processing != 0 {
		t.Fatal("legacy unknown not visible")
	}
	if p.Overall.Total != 6 || p.Overall.Completed != 2 || p.Overall.Processing != 2 || p.Overall.Failed != 2 || p.Overall.TotalToks != 7 {
		t.Fatal("mixed counts")
	}
	p = query(list + "kind=video&sort=oldest&page_size=1&page=2")
	if len(p.Records) != 1 || p.Records[0].Status != "processing" || p.Records[0].Receipt.HTTP != 200 || p.Records[0].Seconds != 5 {
		t.Fatal("video pagination")
	}
	p = query(list + "kind=video&status=processing&q=云海")
	if len(p.Records) != 2 || p.Records[1].Prompt != "云海queued" || p.Stats.Processing != 2 {
		t.Fatal("processing must include queued tasks and support video prompt search")
	}
	p = query(list + "sort=most&page_size=1")
	if p.Records[0].ID != "image" {
		t.Fatal("image token sorting")
	}
	p = query(list + "from=2026-01-02T00:00:00Z&to=2026-01-02T00:00:00Z")
	if len(p.Records) != 1 || p.Records[0].ID != id {
		t.Fatal("time boundary")
	}
	p = query("/admin/overview?summary=1")
	if len(p.Recent) != 6 || p.Recent[0].Status != "processing" || p.Stats.Failed != 2 {
		t.Fatal("overview differs")
	}
	after := snapshot()
	if !bytes.Equal(before, after) {
		t.Fatal("rewrote old jobs")
	}
	var count int
	must(t, db.pool.QueryRow(ctx, "SELECT count(*) FROM mira_generations").Scan(&count))
	if count != 1 {
		t.Fatal("history wrote to image table")
	}
	_, err = db.pool.Exec(ctx, `INSERT INTO mira_generations(id,created_at,document) VALUES('edit','2026-01-03',
 '{"id":"edit","kind":"edit","status":"completed","user_id":"test-owner","created_at":"2026-01-03T00:00:00Z"}')`)
	must(t, err)
	p = query(list + "kind=image&status=completed&sort=oldest")
	if p.Stats.Total != 2 || len(p.Records) != 2 || p.Records[0].Kind != "generation" || p.Records[1].Kind != "edit" {
		t.Fatal("image filter must include both image types and exclude videos")
	}
}

func TestVideoReceiptPollRecovery(t *testing.T) {
	spec := videoSpecs[0]
	rec := videoRecord{Info: videoInfo{ID: randomID()}}
	rec.submitted(spec, videoReply{ID: "fake_job", meta: videoReceipt{HTTP: 201, HasID: true}}, nil, time.Now())
	initial := *rec.Info.Receipt
	db := fixtureStore(t)
	must(t, db.insertVideo(t.Context(), "u1", rec, videoChoice{}, videoPayload{}))
	dir := t.TempDir()
	for _, tc := range []struct {
		http               int
		body, code, status string
	}{
		{503, "opaque", "server", "queued"},
		{200, `{"status":"unexpected"}`, "status", "queued"},
		{200, `{"status":"in_progress"}`, "ok", "in_progress"},
		{200, `{"status":"completed"}`, "media_url", "in_progress"},
		{200, `{"status":"failed"}`, "failed", "failed"},
	} {
		var out videoReply
		err := out.decode(&http.Response{StatusCode: tc.http, Body: io.NopCloser(strings.NewReader(tc.body))})
		rec.queried(t.Context(), dir, spec, out, err, time.Now(), videoDownloader{})
		must(t, db.saveVideo(t.Context(), "u1", rec))
		rec, err = db.readVideo(t.Context(), "u1", rec.Info.ID)
		must(t, err)
		if *rec.Info.Receipt != initial || rec.UpstreamID != "fake_job" || rec.Info.LastQuery.Code != tc.code || rec.Info.Status != tc.status {
			t.Fatal("query lost submission or changed recovery state")
		}
	}
}
