package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hibiken/asynq"
	"github.com/jackc/pgx/v5"
)

func queueImage(t *testing.T, h http.Handler) string {
	t.Helper()
	var out imageResponse
	must(t, json.Unmarshal([]byte(call(t, h, "POST", "/images/generations", "application/json", strings.NewReader(generation), 202)), &out))
	id := strings.TrimPrefix(out.ID, "mira_")
	if !localVideoID.MatchString(id) || out.Status != "pending" {
		t.Fatal("invalid queued image")
	}
	return id
}

func nextJob(t *testing.T, s *service, kind, id string) {
	t.Helper()
	_, err := s.db.pool.Exec(t.Context(), "UPDATE mira_generation_jobs SET due_at=now(),dispatch_at=now() WHERE id=$1", id)
	must(t, err)
	_, err = s.offerJobs(t.Context())
	must(t, err)
	must(t, s.processJob(t.Context(), asynq.NewTask("mira_"+kind, []byte(id))))
}

func TestOfflineImageJob(t *testing.T) {
	db := fixtureStore(t)
	cfg := config{BaseURL: "https://mock.invalid/v1", RedisAddr: "unused"}
	var posts, polls int
	transport := mockTransport(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/images/generations":
			posts++
			fmt.Fprint(w, `{"id":"provider1","status":"pending","progress":"12%"}`)
		case "GET /v1/tasks/provider1":
			polls++
			if polls == 1 {
				w.WriteHeader(503)
				return
			}
			if polls == 2 {
				fmt.Fprint(w, `{"status":"processing","progress":63.5}`)
				return
			}
			fmt.Fprint(w, `{"data":[{"b64_json":"iVBORw0KGgpmYWtl"}]}`)
		default:
			t.Error("unexpected upstream request")
		}
	})
	h := newServiceWithTransport(cfg, db, transport)
	id := queueImage(t, h)
	path := "/tasks/mira_" + id
	call(t, h, "GET", path, "", nil, 200)
	if posts != 0 || polls != 0 {
		t.Fatal("API performed paid work")
	}
	s := makeService(cfg, db, transport)
	nextJob(t, s, "image", id)
	checkProgress := func(want float64) {
		t.Helper()
		var status imageResponse
		must(t, json.Unmarshal([]byte(call(t, h, "GET", path, "", nil, 200)), &status))
		if status.Progress == nil || *status.Progress != want {
			t.Fatalf("image progress: %+v, want %v", status, want)
		}
	}
	checkProgress(12)
	// Simulate a crash after writing the receipt but before releasing the lease.
	_, err := db.pool.Exec(t.Context(), "UPDATE mira_generation_jobs SET phase='sending',lease_until=now()-interval '1 second',payload=NULL WHERE id=$1", id)
	must(t, err)
	s = makeService(cfg, reopenStore(t, db), transport)
	must(t, s.compensateJobs(t.Context()))
	nextJob(t, s, "image", id)
	checkProgress(12)
	nextJob(t, s, "image", id)
	checkProgress(63.5)
	nextJob(t, s, "image", id)
	checkProgress(100)
	nextJob(t, s, "image", id)
	if posts != 1 || polls != 3 {
		t.Fatalf("posts %d polls %d", posts, polls)
	}
	var out imageResponse
	must(t, json.Unmarshal([]byte(call(t, h, "GET", path, "", nil, 200)), &out))
	if out.Status != "completed" || len(out.Data) != 1 || !strings.HasPrefix(out.Data[0].URL, assetPrefix) {
		t.Fatalf("missing result %+v", out)
	}
	var workspace json.RawMessage
	must(t, db.pool.QueryRow(t.Context(), "SELECT document FROM mira_workspaces WHERE user_id='u1'").Scan(&workspace))
	if !validWorkspace(db.workspaceDir(user{ID: "u1"}), workspace) || bytes.Count(workspace, []byte("mira_"+id)) != 1 {
		t.Fatal("missing or duplicate artwork")
	}
	w := httptest.NewRecorder()
	s.imageJobStatus(w, httptest.NewRequest("GET", path, nil), user{ID: "a1"}, id)
	if w.Code != 404 {
		t.Fatal("leaked private task")
	}
}

func TestUnconfirmedPostNeverReplayed(t *testing.T) {
	db := fixtureStore(t)
	cfg := config{BaseURL: "https://mock.invalid/v1", RedisAddr: "unused"}
	h := newService(cfg, db)
	id := queueImage(t, h)
	_, err := db.pool.Exec(t.Context(), "UPDATE mira_generation_jobs SET phase='sending',lease_until=now()-interval '1 second',payload=NULL WHERE id=$1", id)
	must(t, err)
	s := makeService(cfg, db, mockTransport(func(w http.ResponseWriter, r *http.Request) { t.Fatal("replayed paid POST") }))
	must(t, s.compensateJobs(t.Context()))
	nextJob(t, s, "image", id)
	call(t, h, "GET", "/tasks/mira_"+id, "", nil, 502)
}

func TestOfflineVideoJob(t *testing.T) {
	db := fixtureStore(t)
	l := videoListing()
	item := describeModel(discoveryEntry{ID: l.Model}, merchantHint{}, []marketplaceListing{l}, true)
	sample, err := os.ReadFile("../docs/frame-check-48.mp4")
	must(t, err)
	posts, polls := 0, 0
	cfg := config{BaseURL: subRouterVideoBase, RedisAddr: "unused"}
	transport := videoTransport(func(r *http.Request) (*http.Response, error) {
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/videos":
			posts++
			return downloadTestResponse(r, 200, "", []byte(`{"id":"job42","status":"queued"}`)), nil
		case "GET /v1/videos/job42":
			polls++
			if polls == 1 {
				return downloadTestResponse(r, 200, "", []byte(`{"status":"in_progress","progress":47}`)), nil
			}
			return downloadTestResponse(r, 200, "", []byte(`{"status":"completed"}`)), nil
		case "GET /v1/videos/job42/content":
			return downloadTestResponse(r, 200, "", sample), nil
		case "GET /v1/tasks/job42":
			return downloadTestResponse(r, 200, "", []byte(`{"status":"completed"}`)), nil
		default:
			t.Fatal("unexpected video call")
			return nil, nil
		}
	})
	h := newServiceWithTransport(cfg, db, transport)
	body, err := json.Marshal(tokenInfo{ID: "fixture-channel", Name: "Fixture", Models: []model{item.model}})
	must(t, err)
	call(t, h, "POST", "/admin/tokens", "application/json", bytes.NewReader(body), 200)
	var routes []videoChoice
	must(t, json.Unmarshal([]byte(call(t, h, "GET", "/video-models", "", nil, 200)), &routes))
	var clip videoInfo
	must(t, json.Unmarshal([]byte(call(t, h, "POST", "/videos", "application/json", strings.NewReader(`{"variant":"`+routes[0].Variant+`","prompt":"sample","seconds":5,"resolution":"720p","ratio":"16:9"}`), 202)), &clip))
	if clip.Status != "queued" || posts != 0 {
		t.Fatal("API submitted directly")
	}
	nextJob(t, makeService(cfg, db, transport), "video", clip.ID)
	call(t, h, "GET", "/videos/"+clip.ID, "", nil, 200)
	if polls != 0 {
		t.Fatal("API should only read local receipt")
	}
	nextJob(t, makeService(cfg, db, transport), "video", clip.ID)
	must(t, json.Unmarshal([]byte(call(t, h, "GET", "/videos/"+clip.ID, "", nil, 200)), &clip))
	if clip.Status != "in_progress" || clip.Progress == nil || *clip.Progress != 47 {
		t.Fatal("missing video progress")
	}
	nextJob(t, makeService(cfg, db, transport), "video", clip.ID)
	must(t, json.Unmarshal([]byte(call(t, h, "GET", "/videos/"+clip.ID, "", nil, 200)), &clip))
	if posts != 1 || polls != 2 || clip.Progress == nil || *clip.Progress != 100 || clip.Status != "completed" || clip.Frames == 0 {
		t.Fatalf("video %d %d %+v", posts, polls, clip)
	}
}

func TestRedisWorker(t *testing.T) {
	addr := os.Getenv("MIRA_TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("requires dedicated test Redis")
	}
	db := fixtureStore(t)
	cfg := config{BaseURL: "https://mock.invalid/v1", RedisAddr: addr}
	id := queueImage(t, newService(cfg, db))
	var posts atomic.Int32
	s := makeService(cfg, db, mockTransport(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			posts.Add(1)
			fmt.Fprint(w, `{"id":"abc","status":"pending"}`)
			return
		}
		fmt.Fprint(w, `{"data":[{"b64_json":"iVBORw0KGgpmYWtl"}]}`)
	}))
	// Offering the same job again while Redis still has it must be a no-op.
	opt := asynq.RedisClientOpt{Addr: addr}
	client := asynq.NewClient(opt)
	defer client.Close()
	must(t, s.dispatchJobs(t.Context(), client))
	_, err := db.pool.Exec(t.Context(), "UPDATE mira_generation_jobs SET updated_at=now()-interval '2 minutes' WHERE id=$1", id)
	must(t, err)
	must(t, s.compensateJobs(t.Context()))
	must(t, s.dispatchJobs(t.Context(), client))
	inspector := asynq.NewInspector(opt)
	defer inspector.Close()
	pending, err := inspector.ListPendingTasks("mira_image")
	must(t, err)
	if len(pending) != 1 || pending[0].ID != id {
		t.Fatal("Redis should contain one task named by job ID")
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- s.runWorker(ctx) }()
	defer func() { cancel(); must(t, <-done) }()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		var ok bool
		must(t, db.pool.QueryRow(ctx, "SELECT phase='done' AND payload IS NULL FROM mira_generation_jobs WHERE id=$1", id).Scan(&ok))
		if ok && posts.Load() == 1 {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("worker did not finish")
}

// Hold all upstream calls open at the same time. The two ninth jobs have to
// wait for a slot and no browser polls the API to make progress.
func TestRedisWorkerConcurrency(t *testing.T) {
	addr := os.Getenv("MIRA_TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("requires dedicated test Redis")
	}
	db := fixtureStore(t)
	cfg := config{BaseURL: subRouterVideoBase, RedisAddr: addr}
	listing := videoListing()
	video := describeModel(discoveryEntry{ID: listing.Model}, merchantHint{}, []marketplaceListing{listing}, true).model
	_, err := db.pool.Exec(t.Context(), `INSERT INTO mira_models(token_id,model_id,position,definition,configured)
 VALUES ('fixture-channel',$1,10,$2,true)`, video.ID, video)
	must(t, err)
	started := make(chan string, 20)
	gate := make(chan struct{})
	release := sync.OnceFunc(func() { close(gate) })
	sample, err := os.ReadFile("../docs/frame-check-48.mp4")
	must(t, err)
	transport := mockTransport(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			started <- r.URL.Path
			<-gate
		}
		switch r.URL.Path {
		case "/v1/images/generations":
			fmt.Fprint(w, `{"data":[{"b64_json":"iVBORw0KGgpmYWtl"}]}`)
		case "/v1/videos":
			fmt.Fprint(w, `{"id":"job42","status":"queued"}`)
		case "/v1/videos/job42", "/v1/tasks/job42":
			fmt.Fprint(w, `{"status":"completed"}`)
		case "/v1/videos/job42/content":
			w.Write(sample)
		default:
			t.Error("unexpected mock request")
			w.WriteHeader(500)
		}
	})
	h := newServiceWithTransport(cfg, db, transport)
	s := makeService(cfg, db, transport)
	routes, err := s.videoChoices(t.Context(), false)
	must(t, err)
	for range 9 {
		queueImage(t, h)
		call(t, h, "POST", "/videos", "application/json", strings.NewReader(`{"variant":"`+routes[0].Variant+`","prompt":"sample","seconds":5,"resolution":"720p","ratio":"16:9"}`), 202)
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- s.runWorker(ctx) }()
	defer func() { release(); cancel(); must(t, <-done) }()
	counts := map[string]int{}
	deadline := time.After(15 * time.Second)
	for range 16 {
		select {
		case path := <-started:
			counts[path]++
		case <-deadline:
			t.Fatalf("Worker stalled: %v", counts)
		}
	}
	if counts["/v1/videos"] != 8 || counts["/v1/images/generations"] != 8 {
		t.Fatalf("wrong concurrency %v", counts)
	}
	select {
	case path := <-started:
		t.Fatalf("allowed extra job %s", path)
	case <-time.After(400 * time.Millisecond):
	}
	release()
	for range 2 {
		select {
		case path := <-started:
			counts[path]++
		case <-deadline:
			t.Fatal("queued task never started")
		}
	}
	for {
		var finished int
		must(t, db.pool.QueryRow(ctx, `SELECT count(*) FROM mira_generation_jobs WHERE phase='done' AND payload IS NULL`).Scan(&finished))
		if finished == 18 {
			break
		}
		select {
		case <-deadline:
			t.Fatalf("only %d tasks finished", finished)
		case <-time.After(100 * time.Millisecond):
		}
	}
	var works int
	must(t, db.pool.QueryRow(ctx, "SELECT jsonb_array_length(document->'history') FROM mira_workspaces WHERE user_id='u1'").Scan(&works))
	if works != 9 || counts["/v1/videos"] != 9 || counts["/v1/images/generations"] != 9 {
		t.Fatalf("lost results: %d artworks, %v", works, counts)
	}
}

func TestVideoJobMetadata(t *testing.T) {
	db := fixtureStore(t)
	ctx := t.Context()
	cfg := config{BaseURL: subRouterVideoBase, RedisAddr: "unused"}
	l := videoListing()
	m := describeModel(discoveryEntry{ID: l.Model}, merchantHint{}, []marketplaceListing{l}, true).model
	m.VideoProfile.Protocol.Format = "multipart"
	m.VideoProfile.Protocol.Reference = "reference_video"
	_, err := db.pool.Exec(ctx, `INSERT INTO mira_models(token_id,model_id,position,definition,configured)
 VALUES ('fixture-channel',$1,10,$2,true)`, m.ID, m)
	must(t, err)
	var wire videoPayload
	posts := 0
	transport := mockTransport(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			posts++
			data, err := io.ReadAll(r.Body)
			if err != nil || !bytes.Equal(data, wire.data) || r.Header.Get("Content-Type") != wire.contentType {
				t.Fatal("multipart payload changed in PostgreSQL")
			}
			fmt.Fprint(w, `{"id":"provider42","status":"queued"}`)
			return
		}
		fmt.Fprint(w, `{"status":"failed"}`)
	})
	s := makeService(cfg, db, transport)
	routes, err := s.videoChoices(ctx, false)
	must(t, err)
	choice := routes[0]
	in := videoInput{Variant: choice.Variant, Prompt: "prompt", Seconds: 5, Resolution: "720p", Ratio: "16:9"}
	wire, err = choice.videoBody(in, "", bytes.NewReader([]byte{0, 255, 0, 1}))
	must(t, err)
	res := httptest.NewRecorder()
	s.submitVideoJob(res, httptest.NewRequest("POST", "/videos", nil), user{ID: "u1"}, choice, in, wire)
	var info videoInfo
	must(t, json.Unmarshal(res.Body.Bytes(), &info))
	if res.Code != 202 || info.Status != "queued" {
		t.Fatal("missing queued clip")
	}
	check := func(phase, upstream, status string, attempts int) {
		t.Helper()
		var ok bool
		must(t, db.pool.QueryRow(ctx, `SELECT phase=$2 AND upstream_id=$3 AND result->'info'->>'status'=$4
 AND attempts=$5 AND updated_at>=created_at AND (payload IS NULL)=($2<>'queued')
 AND (error<>'')=($2='failed') FROM mira_generation_jobs WHERE id=$1 AND user_id='u1' AND kind='video'`,
			info.ID, phase, upstream, status, attempts).Scan(&ok))
		if !ok {
			t.Fatalf("inconsistent %s metadata", phase)
		}
	}
	check("queued", "", "queued", 0)
	checkJobCredits(t, db, info.ID, 1, -1)
	// A receipt on the last permitted submission still needs a first poll.
	_, err = db.pool.Exec(ctx, "UPDATE mira_generation_jobs SET attempts=$2 WHERE id=$1", info.ID, maxJobAttempts-1)
	must(t, err)
	nextJob(t, s, "video", info.ID)
	check("polling", "provider42", "queued", 1)
	nextJob(t, makeService(cfg, reopenStore(t, db), transport), "video", info.ID)
	check("failed", "provider42", "failed", 2)
	checkJobCredits(t, db, info.ID, 2, 0)
	if posts != 1 {
		t.Fatal("unexpected paid replay")
	}
	if _, err := os.Stat(s.videoDir(user{ID: "u1"}, info.ID)); !os.IsNotExist(err) {
		t.Fatal("metadata created a local video directory")
	}
	if _, err := db.readVideo(ctx, "a1", info.ID); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("cross-account read")
	}
	if err := db.saveVideo(ctx, "a1", videoRecord{Info: info}); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("cross-account update")
	}
	check("failed", "provider42", "failed", 2)
}

func checkJobCredits(t *testing.T, db *store, id string, entries, balance int) {
	t.Helper()
	var count, total int
	must(t, db.pool.QueryRow(t.Context(), `SELECT count(*),coalesce(sum(amount),0)
 FROM mira_credit_ledger WHERE job_id=$1 AND user_id='u1'`, id).Scan(&count, &total))
	if count != entries || total != balance {
		t.Fatalf("ledger count=%d amount=%d, want %d and %d", count, total, entries, balance)
	}
}

func TestDuplicateDelivery(t *testing.T) {
	db := fixtureStore(t)
	cfg := config{BaseURL: "https://mock.invalid/v1", RedisAddr: "unused"}
	id := queueImage(t, newService(cfg, db))
	var calls atomic.Int32
	s := makeService(cfg, db, mockTransport(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		fmt.Fprint(w, `{"id":"one","status":"pending"}`)
	}))
	var group sync.WaitGroup
	for range 12 {
		group.Go(func() {
			if err := s.processJob(t.Context(), asynq.NewTask("mira_image", []byte(id))); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	var ok bool
	must(t, db.pool.QueryRow(t.Context(), `SELECT phase='polling' AND upstream_id='one'
 AND attempts=1 AND lease_until IS NULL AND payload IS NULL FROM mira_generation_jobs WHERE id=$1`, id).Scan(&ok))
	if !ok || calls.Load() != 1 {
		t.Fatalf("duplicate delivery: upstream calls=%d, valid receipt=%t", calls.Load(), ok)
	}
	checkJobCredits(t, db, id, 1, -1)
}

func TestJobLeaseTransitions(t *testing.T) {
	db := fixtureStore(t)
	ctx := t.Context()
	cfg := config{BaseURL: "https://mock.invalid/v1", RedisAddr: "unused"}
	id := queueImage(t, newService(cfg, db))
	task := asynq.NewTask("mira_image", []byte(id))
	polls := 0
	s := makeService(cfg, db, mockTransport(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/v1/tasks/saved" {
			t.Fatal("did not resume saved task")
		}
		polls++
		fmt.Fprint(w, `{"status":"pending"}`)
	}))
	expire := func() {
		t.Helper()
		_, err := db.pool.Exec(ctx, "UPDATE mira_generation_jobs SET lease_until=now()-interval '1 second' WHERE id=$1", id)
		must(t, err)
		must(t, s.compensateJobs(ctx))
	}
	_, err := db.pool.Exec(ctx, "UPDATE mira_generation_jobs SET attempts=$2 WHERE id=$1", id, maxJobAttempts-2)
	must(t, err)
	first, err := s.claimJob(ctx, task)
	must(t, err)
	must(t, s.compensateJobs(ctx))
	if _, err := s.claimJob(ctx, task); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("live lease was reclaimed: %v", err)
	}
	expire()
	second, err := s.claimJob(ctx, task)
	must(t, err)
	if len(second.Payload) == 0 || !errors.Is(first.beginSubmission(ctx, db), errLostLease) {
		t.Fatal("expired sender could consume the new lease's payload")
	}
	must(t, second.beginSubmission(ctx, db))
	must(t, second.recordUpstream(ctx, db, "saved"))
	expire()
	resumed, err := s.claimJob(ctx, task)
	must(t, err)
	if resumed.UpstreamID != "saved" || resumed.Payload != nil {
		t.Fatal("lost receipt on recovery")
	}
	if err := second.transition(ctx, db.pool, "failed", nil, "stale", false); !errors.Is(err, errLostLease) {
		t.Fatalf("stale handler could finish new lease: %v", err)
	}
	must(t, s.workImage(ctx, resumed))
	for range maxJobAttempts {
		nextJob(t, s, "image", id)
		must(t, s.compensateJobs(ctx))
	}
	if polls != maxJobAttempts+1 {
		t.Fatalf("healthy polls exhausted retry budget after %d", polls)
	}
	checkJobCredits(t, db, id, 1, -1)
}

func TestJobRedeliveryAndDuplicateRefund(t *testing.T) {
	db := fixtureStore(t)
	ctx := t.Context()
	cfg := config{BaseURL: "https://mock.invalid/v1", RedisAddr: "unused"}
	id := queueImage(t, newService(cfg, db))
	s := makeService(cfg, db, nil)
	for range maxJobAttempts {
		offers, err := s.offerJobs(ctx)
		must(t, err)
		if len(offers) != 1 || offers[0].ID != id {
			t.Fatal("lost delivery was not re-offered")
		}
		_, err = db.pool.Exec(ctx, "UPDATE mira_generation_jobs SET updated_at=now()-interval '2 minutes' WHERE id=$1", id)
		must(t, err)
		must(t, s.compensateJobs(ctx))
	}
	var failed bool
	must(t, db.pool.QueryRow(ctx, `SELECT phase='failed' AND error=$2 AND g.document->>'status'='failed'
 FROM mira_generation_jobs j JOIN mira_generations g USING(id) WHERE j.id=$1`, id, retryLimit).Scan(&failed))
	if !failed {
		t.Fatal("exhausted job was not marked failed")
	}
	checkJobCredits(t, db, id, 2, 0)
	_, err := db.pool.Exec(ctx, "UPDATE mira_generation_jobs SET phase='failed' WHERE id=$1", id)
	must(t, err)
	must(t, s.compensateJobs(ctx))
	must(t, s.processJob(ctx, asynq.NewTask("mira_image", []byte(id))))
	checkJobCredits(t, db, id, 2, 0)
}

func TestJobLedgerRollbackAndUnbilledClip(t *testing.T) {
	db := fixtureStore(t)
	ctx := t.Context()
	j := generationJob{ID: randomID(), UserID: "u1", Kind: "image"}
	tx, err := db.pool.Begin(ctx)
	must(t, err)
	defer tx.Rollback(ctx)
	must(t, j.insert(ctx, tx))
	var amount int
	must(t, tx.QueryRow(ctx, "SELECT amount FROM mira_credit_ledger WHERE job_id=$1 AND kind='debit'", j.ID).Scan(&amount))
	if amount != -1 {
		t.Fatal("wrong debit in job transaction")
	}
	must(t, tx.Rollback(ctx))
	checkJobCredits(t, db, j.ID, 0, 0)
	must(t, db.insertClip(ctx, "u1", videoInfo{ID: j.ID, Status: "completed", Created: time.Now().UnixMilli()}))
	checkJobCredits(t, db, j.ID, 0, 0)
}

func TestExhaustedVideoLease(t *testing.T) {
	db := fixtureStore(t)
	ctx := t.Context()
	id := randomID()
	rec := videoRecord{Managed: true, Info: videoInfo{ID: id, Status: "queued", Created: time.Now().UnixMilli()}}
	must(t, db.insertVideo(ctx, "u1", rec, videoChoice{}, videoPayload{}))
	_, err := db.pool.Exec(ctx, `UPDATE mira_generation_jobs SET attempts=$2, phase='polling',
 upstream_id='saved',lease_until=now()-interval '1 second' WHERE id=$1`, id, maxJobAttempts)
	must(t, err)
	s := makeService(config{}, db, nil)
	must(t, s.compensateJobs(ctx))
	got, err := db.readVideo(ctx, "u1", id)
	must(t, err)
	if got.UpstreamID != "saved" || got.Info.Status != "failed" || got.failure() != retryLimit {
		t.Fatalf("unexpected recovery result: %+v", got)
	}
	checkJobCredits(t, db, id, 2, 0)
}

func TestImageChargeEstimate(t *testing.T) {
	db := fixtureStore(t)
	ctx := t.Context()
	cfg := config{BaseURL: "https://mock.invalid/v1", RedisAddr: "unused"}
	h := newService(cfg, db)
	id := queueImage(t, h)
	path := "/tasks/mira_" + id
	check := func(estimate bool) {
		t.Helper()
		var out struct {
			Progress *float64 `json:"progress"`
			Estimate *float64 `json:"estimated_progress"`
		}
		must(t, json.Unmarshal([]byte(call(t, h, "GET", path, "", nil, 200)), &out))
		if out.Progress != nil || (out.Estimate != nil) != estimate {
			t.Fatalf("unexpected pending response: %+v", out)
		}
		if estimate && (*out.Estimate < 52 || *out.Estimate > 55) {
			t.Fatalf("wrong charge for half the usual wait: %v", *out.Estimate)
		}
	}
	check(false)
	s := makeService(cfg, db, nil)
	job, err := s.claimJob(ctx, asynq.NewTask("mira_image", []byte(id)))
	must(t, err)
	must(t, job.beginSubmission(ctx, db))
	check(false)
	_, err = db.pool.Exec(ctx, `INSERT INTO mira_generation_jobs(id,user_id,kind,phase,channel,selection,content_type,created_at,updated_at)
 SELECT $1,user_id,kind,'done',channel,selection,content_type,now()-interval '300 seconds',now()-interval '200 seconds'
 FROM mira_generation_jobs WHERE id=$2`, randomID(), id)
	must(t, err)
	_, err = db.pool.Exec(ctx, `UPDATE mira_generation_jobs SET updated_at=now()-interval '50 seconds' WHERE id=$1`, id)
	must(t, err)
	check(true)
	must(t, job.recordUpstream(ctx, db, "provider"))
	check(false)
}
