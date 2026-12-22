package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestGenerationRecordsLifecycleAndAssets(t *testing.T) {
	pngBytes := []byte("\x89PNG\r\n\x1a\nfake-png-body")
	pngB64 := base64.StdEncoding.EncodeToString(pngBytes)

	up := mockTransport(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/images/generations":
			var f fields
			_ = json.NewDecoder(r.Body).Decode(&f)
			if strings.Contains(f.Prompt, "fail") {
				w.WriteHeader(500)
				fmt.Fprintf(w, `{"error":{"message":"provider boom %s"}}`, mockKey)
				return
			}
			w.WriteHeader(202)
			fmt.Fprint(w, `{"id":"job_99","status":"pending"}`)
		case "/v1/tasks/job_99":
			fmt.Fprintf(w, `{"status":"completed","created_at":1797759208,"completed_at":1797759220,"result":{"quality":"high","images":[{"b64_json":"%s"}],"usage":{"input_tokens":120,"output_tokens":880,"total_tokens":1000}}}`, pngB64)
		case "/v1/images/edits":
			fmt.Fprintf(w, `{"quality":"medium","data":[{"b64_json":"%s"}],"usage":{"prompt_tokens":310,"completion_tokens":690}}`, pngB64)
		default:
			w.WriteHeader(404)
		}
	})

	db := fixtureStore(t)
	h := newServiceWithTransport(config{BaseURL: "https://mock.invalid/v1"}, db, up)

	// 1. Async generation -> pending -> completed with usage + local archived asset
	var queued imageResponse
	rawQueued := call(t, h, "POST", "/images/generations", "application/json",
		strings.NewReader(generationBody(fixtureModel().public("fixture-channel"), "sunset mountain")), 202)
	if err := json.Unmarshal([]byte(rawQueued), &queued); err != nil || queued.ID == "" {
		t.Fatalf("expected queued task id, got %s", rawQueued)
	}

	// Verify pending record recorded
	mid := call(t, h, "GET", "/admin/generations?status=pending", "", nil, 200)
	if !strings.Contains(mid, `"status":"processing"`) || !strings.Contains(mid, `"prompt":"sunset mountain"`) || !strings.Contains(mid, `"user_name":"alice"`) {
		t.Fatalf("missing pending record: %s", mid)
	}

	// Poll task -> completed
	if response := call(t, h, "GET", "/tasks/"+queued.ID, "", nil, 200); strings.Contains(response, "completed_at") {
		t.Fatal("task metadata reached image response")
	}

	// 2. Image edit with reference image -> archives both reference and output asset + normalizes prompt/completion tokens
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for k, v := range map[string]string{"prompt": "make it cyberpunk", "model": "gpt-image-2", "option": fixtureModel().public("fixture-channel").Options[1].Code, "n": "1"} {
		_ = mw.WriteField(k, v)
	}
	part, _ := mw.CreateFormFile("image", "ref.png")
	_, _ = part.Write(pngBytes)
	_ = mw.Close()
	call(t, h, "POST", "/images/edits", mw.FormDataContentType(), &body, 200)

	// 3. Failed generation -> recorded with status=failed
	call(t, h, "POST", "/images/generations", "application/json",
		strings.NewReader(generationBody(fixtureModel().public("fixture-channel"), "please fail")), 502)

	// Inspect /admin/generations
	var resp struct {
		Records []generationRecord `json:"records"`
		Stats   generationStats    `json:"stats"`
	}
	listRaw := call(t, h, "GET", "/admin/generations", "", nil, 200)
	if err := json.Unmarshal([]byte(listRaw), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Records) != 3 {
		t.Fatalf("expected 3 records, got %d", len(resp.Records))
	}
	if elapsed := resp.Records[2].ProviderElapsedSeconds; elapsed == nil || *elapsed != 12 {
		t.Fatal("missing provider timing")
	}
	if resp.Stats.Total != 3 || resp.Stats.Completed != 2 || resp.Stats.Failed != 1 || resp.Stats.TotalToks != 2000 {
		t.Fatalf("unexpected stats: %+v", resp.Stats)
	}

	if strings.Contains(listRaw, "parameters") || strings.Contains(listRaw, "provider boom") {
		t.Fatal("list included admin detail payloads")
	}
	detail := func(row generationRecord) generationParameters {
		t.Helper()
		var params generationParameters
		data := call(t, h, "GET", "/admin/generations?user_id=u1&detail="+row.ID, "", nil, 200)
		if strings.Contains(data, pngB64) || strings.Contains(data, "fake-png-body") {
			t.Fatal("media in diagnostic")
		}
		must(t, json.Unmarshal([]byte(data), &params))
		return params
	}
	async := detail(resp.Records[2])
	if async.Submit == nil || async.Query == nil || async.Submit.HTTP != 202 || async.Query.HTTP != 200 ||
		!strings.Contains(async.Submit.Request, "sunset mountain") || strings.Contains(async.Submit.Request, "option") ||
		!strings.Contains(async.Submit.Response, "job_99") || async.Query.Path != "/tasks/job_99" ||
		!strings.Contains(async.Query.Response, "completed_at") || !strings.Contains(async.Query.Response, "total_tokens") {
		t.Fatal("missing image request, submission or poll")
	}
	if e := detail(resp.Records[1]).Submit; e == nil || !strings.Contains(e.Request, "reference.png") || !strings.Contains(e.Request, "make it cyberpunk") {
		t.Fatal("multipart request missing")
	}
	if e := detail(resp.Records[0]).Submit; e == nil || e.HTTP != 500 || !strings.Contains(e.Response, "provider boom") {
		t.Fatal("missing sanitized error response")
	}
	call(t, h, "GET", "/admin/generations?user_id=other&detail="+resp.Records[0].ID, "", nil, 404)

	// Verify asset download works for admin and blocks invalid names
	editRec := resp.Records[1]
	if editRec.Quality != "medium" || resp.Records[2].Quality != "high" || resp.Records[2].Size != "1024x1024" || resp.Records[0].Quality != "" {
		t.Fatal("incorrect generation or edit metadata")
	}
	if editRec.Kind != "edit" || editRec.ReferenceAsset == "" || len(editRec.Assets) != 1 {
		t.Fatalf("unexpected edit record: %+v", editRec)
	}
	assetRaw := call(t, h, "GET", "/admin/assets/"+editRec.ReferenceAsset, "", nil, 200)
	if assetRaw != string(pngBytes) {
		t.Fatal("archived reference asset mismatch")
	}
	call(t, h, "GET", "/admin/assets/not-a-valid-asset.png", "", nil, 404)

	// Verify persistence across store reload
	reloaded := reopenStore(t, db)
	records, err := queryList[generationRecord](t.Context(), reloaded.pool, "SELECT document FROM mira_generations ORDER BY position DESC")
	must(t, err)
	if len(records) != 3 {
		t.Fatalf("expected 3 persisted generations after reload, got %d", len(records))
	}
	if records[2].Quality != "high" || records[1].Quality != "medium" {
		t.Fatal("missing persisted quality")
	}
}

func TestTaskElapsedSeconds(t *testing.T) {
	for _, input := range []string{
		`{"created_at":1797759208,"started_at":1797759230}`,
		`{"created_at":1797759208,"completed_at":1797759207}`,
		`{"created_at":1797759208000,"completed_at":1797759499000}`,
		`{"created_at":null,"completed_at":1797759499}`,
		`{"created_at":"unknown","completed_at":1797759499}`,
	} {
		var times taskTimes
		must(t, json.Unmarshal([]byte(input), &times))
		if times.elapsedSeconds() != nil {
			t.Fatalf("accepted invalid timing %s", input)
		}
	}
	var times taskTimes
	must(t, json.Unmarshal([]byte(`{"created_at":1797759208,"completed_at":1797759208}`), &times))
	if got := times.elapsedSeconds(); got == nil || *got != 0 {
		t.Fatal("zero seconds is a valid recorded duration")
	}
}

func TestGenerationQualityMetadata(t *testing.T) {
	for _, tc := range []struct{ payload, want string }{
		{`{"data":[{"quality":"HD"}]}`, "hd"},
		{`{"result":{"images":[{"quality":"low"}]}}`, "low"},
		{`{"quality":"unexpected provider text"}`, ""},
		{`{}`, ""},
	} {
		if _, got, _ := extractGenerationInfo([]byte(tc.payload)); got != tc.want {
			t.Fatalf("quality = %q, want %q", got, tc.want)
		}
	}
	usage, quality, _ := extractGenerationInfo([]byte(`{"quality":90,"usage":{"total_tokens":12}}`))
	if quality != "" || usage == nil || usage.TotalTokens != 12 {
		t.Fatal("non-string quality must not invalidate usage")
	}
}

func TestGenerationTimeRangeBoundariesAndTokenReorder(t *testing.T) {

	db := fixtureStore(t)
	// Seed 3 records around exact UTC day boundaries
	t1 := time.Date(2026, 12, 15, 23, 59, 59, 999000000, time.UTC)
	t2 := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	t3 := time.Date(2026, 12, 16, 23, 59, 59, 999000000, time.UTC)
	t4 := time.Date(2026, 12, 17, 0, 0, 0, 0, time.UTC)
	for i, ts := range []time.Time{t1, t2, t3, t4} {
		must(t, db.addGeneration(t.Context(), generationRecord{
			ID:        randomID(),
			UserID:    "u1",
			UserName:  "alice",
			Kind:      "generation",
			Model:     "gpt-image-2",
			Prompt:    fmt.Sprintf("p-%d", i+1),
			Size:      "1024x1024",
			Status:    "completed",
			CreatedAt: ts,
			UpdatedAt: ts,
		}))
	}
	h := newService(config{BaseURL: "https://example.invalid/v1"}, db)

	// Inclusive RFC3339 range [t2, t3] must match exactly p-2 and p-3
	var res struct {
		Records []generationRecord `json:"records"`
	}
	raw := call(t, h, "GET", "/admin/generations?from=2026-12-16T00:00:00Z&to=2026-12-16T23:59:59.999Z", "", nil, 200)
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		t.Fatal(err)
	}
	if len(res.Records) != 2 {
		t.Fatalf("expected 2 records inside inclusive range, got %d", len(res.Records))
	}

	// Invalid / inverted ranges return 400
	call(t, h, "GET", "/admin/generations?from=2026-12-17T00:00:00Z&to=2026-12-16T00:00:00Z", "", nil, 400)
	call(t, h, "GET", "/admin/generations?from=not-a-date", "", nil, 400)

	// Token reorder changes selectKey priority
	const secondKey = "second-priority-key"
	rawTok := call(t, h, "POST", "/admin/tokens", "application/json",
		strings.NewReader(`{"name":"backup","key":"`+secondKey+`","models":[{"id":"gpt-image-2","profile":{"provider":"test","rules":[{"kind":"generation","tier":"small","ratio":"1:1","size":"1024x1024"}]}}]}`), 200)
	var tok tokenInfo
	if err := json.Unmarshal([]byte(rawTok), &tok); err != nil || tok.ID == "" {
		t.Fatal("failed to create second token")
	}
	if got := selectKey(enabled(t, db), "gpt-image-2", false); got != mockKey {
		t.Fatalf("expected first configured channel before reorder")
	}
	call(t, h, "POST", "/admin/tokens/reorder", "application/json",
		strings.NewReader(`{"ids":["`+tok.ID+`","fixture-channel"]}`), 200)
	if got := selectKey(enabled(t, db), "gpt-image-2", false); got != secondKey {
		t.Fatalf("expected reordered key first after reorder")
	}
	// Mismatched ID list rejected
	call(t, h, "POST", "/admin/tokens/reorder", "application/json",
		strings.NewReader(`{"ids":["fixture-channel"]}`), 400)
}

func TestArchiveRetention(t *testing.T) {
	db := testStore(t, t.TempDir())
	ctx := t.Context()
	oldID, newID := randomID(), randomID()
	oldAsset, err := db.writeAsset(oldID+"-ref.png", []byte("old"))
	must(t, err)
	newAsset, err := db.writeAsset(newID+"-0.png", []byte("new"))
	must(t, err)
	must(t, db.addGeneration(ctx, generationRecord{ID: oldID, ReferenceAsset: oldAsset, Assets: []string{"https://example.invalid/test", newAsset}}))
	_, err = db.pool.Exec(ctx, `INSERT INTO mira_generations(id,created_at,document)
 SELECT i::text,now(),jsonb_build_object('id',i::text) FROM generate_series(1,$1::int) i`, maxGenerationRecords-1)
	must(t, err)
	newest := generationRecord{ID: newID, Assets: []string{newAsset}}
	must(t, db.addGeneration(ctx, newest))
	var count int
	must(t, db.pool.QueryRow(ctx, "SELECT count(*) FROM mira_generations WHERE id<>$1", oldID).Scan(&count))
	if count != maxGenerationRecords {
		t.Fatal("wrong number of retained records")
	}
	if _, err := os.Stat(filepath.Join(db.dir, "assets", oldAsset)); !os.IsNotExist(err) {
		t.Fatal("expired reference retained")
	}
	_, err = os.Stat(filepath.Join(db.dir, "assets", newAsset))
	must(t, err)
}

func TestConcurrentArchiveUpdates(t *testing.T) {
	db := testStore(t, t.TempDir())
	ctx := t.Context()
	id := randomID()
	must(t, db.addGeneration(ctx, generationRecord{ID: id}))
	done := make(chan struct{}, 2)
	for i := range 2 {
		go func() {
			db.updateGeneration(id, func(rec *generationRecord) {
				rec.Assets = append(rec.Assets, fmt.Sprint(i))
			})
			done <- struct{}{}
		}()
	}
	<-done
	<-done
	var rec generationRecord
	must(t, db.pool.QueryRow(ctx, "SELECT document FROM mira_generations WHERE id=$1", id).Scan(&rec))
	if len(rec.Assets) != 2 || rec.Assets[0] == rec.Assets[1] {
		t.Fatal("lost concurrent archive update")
	}
}
