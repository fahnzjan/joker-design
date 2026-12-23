package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/hibiken/asynq"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type generationJob struct {
	ID, UserID, Kind, Channel, Selection, ContentType string
	UpstreamID                                        string
	LeaseUntil                                        time.Time
	Progress                                          *float64
	Payload                                           []byte
	Created                                           time.Time
	Disabled                                          bool
}

type jobWriter interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

func jobPayload(contentType string, body []byte) any {
	if body == nil {
		return nil
	}
	if contentType == "application/json" {
		return json.RawMessage(body)
	}
	return struct {
		Body []byte `json:"body_base64"`
	}{body}
}

func (j generationJob) insert(ctx context.Context, q jobWriter) error {
	_, err := q.Exec(ctx, `INSERT INTO mira_generation_jobs(id,user_id,kind,channel,selection,content_type,payload)
 VALUES ($1,$2,$3,$4,$5,$6,$7)`, j.ID, j.UserID, j.Kind, j.Channel, j.Selection, j.ContentType, jobPayload(j.ContentType, j.Payload))
	return err
}

func accepted(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	json.NewEncoder(w).Encode(v)
}

func (s *service) runWorker(parent context.Context) error {
	if s.cfg.RedisAddr == "" {
		return errors.New("请配置 MIRA_REDIS_ADDR 或 redis_addr")
	}
	ctx, stop := signal.NotifyContext(parent, os.Interrupt, syscall.SIGTERM)
	defer stop()
	redis := asynq.RedisClientOpt{Addr: s.cfg.RedisAddr}
	client := asynq.NewClient(redis)
	defer client.Close()
	for _, kind := range []string{"image", "video"} {
		srv := asynq.NewServer(redis, asynq.Config{
			Concurrency: generationConcurrency, Queues: map[string]int{"mira_" + kind: 1},
			TaskCheckInterval: 250 * time.Millisecond, ShutdownTimeout: 10*time.Minute + 30*time.Second,
		})
		if err := srv.Start(asynq.HandlerFunc(s.processJob)); err != nil {
			return err
		}
		defer srv.Shutdown()
	}
	log.Printf("生成 Worker 已启动，图片和视频各 %d 路并发", generationConcurrency)
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	recovery := time.NewTicker(time.Minute)
	defer recovery.Stop()
	cleanup := time.NewTicker(time.Hour)
	defer cleanup.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-recovery.C:
			if err := s.compensateJobs(ctx); err != nil && ctx.Err() == nil {
				log.Print("生成任务补偿扫描失败")
			}
		case <-cleanup.C:
			if _, err := s.db.pool.Exec(ctx, `DELETE FROM mira_generation_jobs WHERE kind='image' AND phase IN ('done','failed') AND due_at < now()-interval '30 days'`); err != nil {
				log.Print("清理队列回执失败")
			}
		case <-tick.C:
			if err := s.dispatchJobs(ctx, client); err != nil && ctx.Err() == nil {
				log.Print("暂时无法投递生成任务，将自动重试")
			}
		}
	}
}

const (
	maxJobAttempts      = 5
	managedJob          = `(kind='image' OR result @> '{"managed":true}')`
	uncertainSubmission = "未能确认上游是否受理，请核对上游记录，勿重复提交。"
	closedRoute         = "账号或生成通道已停用或发生变更，未提交。"
	retryLimit          = "任务超过最大重试次数，请核对上游记录。"
)

var errLostLease = errors.New("job lease lost")

type jobOffer struct{ ID, Kind string }

// Only queued jobs are claimable. A scheduled poll has no active lease and
// becomes queued when due. Infinity means an offer is already outstanding.
func (s *service) offerJobs(ctx context.Context) ([]jobOffer, error) {
	rows, err := s.db.pool.Query(ctx, `WITH batch AS (
 SELECT id FROM mira_generation_jobs WHERE phase IN ('queued','polling') AND lease_until IS NULL
 AND `+managedJob+` AND attempts<$1 AND dispatch_at<=now() AND due_at<=now()
 ORDER BY dispatch_at LIMIT 64 FOR UPDATE SKIP LOCKED)
 UPDATE mira_generation_jobs j SET phase='queued',dispatch_at='infinity',updated_at=now()
 FROM batch WHERE batch.id=j.id RETURNING j.id,j.kind`, maxJobAttempts)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[jobOffer])
}

func (s *service) dispatchJobs(ctx context.Context, client *asynq.Client) error {
	items, err := s.offerJobs(ctx)
	if err != nil {
		return err
	}
	for i, item := range items {
		queue := "mira_" + item.Kind
		_, err = client.EnqueueContext(ctx, asynq.NewTask(queue, []byte(item.ID)), asynq.Queue(queue),
			asynq.TaskID(item.ID), asynq.Timeout(11*time.Minute))
		if err != nil && !errors.Is(err, asynq.ErrTaskIDConflict) {
			// Tasks after this one never reached Redis. Do not spend their
			// retry budgets waiting for the outstanding-offer timeout.
			if i+1 < len(items) {
				var unsent []string
				for _, other := range items[i+1:] {
					unsent = append(unsent, other.ID)
				}
				_, resetErr := s.db.pool.Exec(ctx, `UPDATE mira_generation_jobs SET dispatch_at=now()
 WHERE id=ANY($1) AND phase='queued' AND dispatch_at='infinity'`, unsent)
				return errors.Join(err, resetErr)
			}
			return err
		}
	}
	return nil
}

// The returned lease timestamp fences all writes by this delivery. A stale
// handler cannot finish a later attempt even when both use the same task ID.
func (s *service) claimJob(ctx context.Context, t *asynq.Task) (generationJob, error) {
	var j generationJob
	err := s.db.pool.QueryRow(ctx, `UPDATE mira_generation_jobs j
 SET phase=CASE WHEN upstream_id='' THEN 'sending' ELSE 'polling' END,
 attempts=attempts+1,updated_at=now(),lease_until=now()+interval '12 minutes'
 WHERE id=$1 AND phase='queued' AND lease_until IS NULL AND due_at<=now()
 AND 'mira_'||kind=$2 AND attempts<$3 AND `+managedJob+`
 RETURNING id,user_id,kind,channel,selection,content_type,
 CASE WHEN upstream_id<>'' THEN NULL
 WHEN content_type='application/json' THEN convert_to(payload::text,'UTF8')
 ELSE decode(payload->>'body_base64','base64') END,
 upstream_id,lease_until,created_at,result->'progress',(SELECT disabled FROM mira_users WHERE id=j.user_id)`,
		string(t.Payload()), t.Type(), maxJobAttempts).Scan(&j.ID, &j.UserID, &j.Kind, &j.Channel, &j.Selection, &j.ContentType, &j.Payload, &j.UpstreamID, &j.LeaseUntil, &j.Created, &j.Progress, &j.Disabled)
	return j, err
}

func (s *service) processJob(ctx context.Context, t *asynq.Task) error {
	j, err := s.claimJob(ctx, t)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return errors.New("无法获取生成任务")
	}
	if j.Kind == "image" {
		err = s.workImage(ctx, j)
	} else {
		err = s.workVideo(ctx, j)
	}
	if err != nil && !errors.Is(err, errLostLease) {
		// A failed receipt write is ambiguous. Only the database may release this claim.
		log.Printf("生成任务处理中断 id=%s，将由补偿扫描恢复", j.ID)
	}
	return nil
}

// Consume the POST body in the database immediately before sending. After
// this point a crash without an upstream receipt requires manual review.
func (j generationJob) beginSubmission(ctx context.Context, db *store) error {
	tag, err := db.pool.Exec(ctx, `UPDATE mira_generation_jobs SET payload=NULL,updated_at=now()
 WHERE id=$1 AND phase='sending' AND upstream_id='' AND payload IS NOT NULL
 AND lease_until=$2 AND lease_until>now()`, j.ID, j.LeaseUntil)
	return checkLease(tag, err)
}

func checkLease(tag pgconn.CommandTag, err error) error {
	if err == nil && tag.RowsAffected() != 1 {
		return errLostLease
	}
	return err
}

// A new receipt starts the poll budget with one successful submission.
// A healthy poll clears prior failures so long videos can keep progressing.
func (j generationJob) transition(ctx context.Context, q jobWriter, phase string, result any, message string, progress bool) error {
	tag, err := q.Exec(ctx, `UPDATE mira_generation_jobs SET phase=$3,result=$4,error=$5,
 upstream_id=$6,payload=NULL,lease_until=NULL,updated_at=now(),
 attempts=CASE WHEN $7 THEN 0 WHEN phase='sending' AND $6<>'' THEN 1 ELSE attempts END,
 due_at=now()+interval '4 seconds',dispatch_at=now()+interval '4 seconds'
 WHERE id=$1 AND lease_until=$2 AND lease_until>now() AND phase IN ('sending','polling')`,
		j.ID, j.LeaseUntil, phase, result, message, j.UpstreamID, progress)
	return checkLease(tag, err)
}

// Re-offer expired or lost deliveries. Keep the upstream receipt and never
// reconstruct a consumed POST body. Failure and the credit refund commit together.
func (s *service) compensateJobs(ctx context.Context) error {
	return pgx.BeginFunc(ctx, s.db.pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE mira_generation_jobs SET phase='queued',lease_until=NULL,
 due_at=now(),dispatch_at=now(),updated_at=now(),
 attempts=attempts+CASE WHEN phase='queued' THEN 1 ELSE 0 END
 WHERE `+managedJob+` AND (
 (phase IN ('sending','polling') AND lease_until<=now())
 OR (phase='queued' AND dispatch_at='infinity' AND updated_at<=now()-interval '1 minute'))`)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `WITH failed AS (
 UPDATE mira_generation_jobs SET phase='failed',lease_until=NULL,payload=NULL,error=$2,updated_at=now(),
 result=CASE WHEN kind='video' THEN
 jsonb_set(jsonb_set(result,'{info,status}','"failed"'),'{info,last_query}',
 jsonb_build_object('stage','poll','code','retry_limit','message',$2::text))
 ELSE result END
 WHERE `+managedJob+` AND phase IN ('queued','polling') AND lease_until IS NULL AND attempts>=$1
 RETURNING id,kind)
 UPDATE mira_generations g SET document=g.document||jsonb_build_object('status','failed','error',$2::text,'updated_at',now())
 FROM failed f WHERE f.kind='image' AND g.id=f.id`, maxJobAttempts, retryLimit)
		return err
	})
}
