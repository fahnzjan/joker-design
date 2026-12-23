package main

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func (s *service) imageJobStatus(w http.ResponseWriter, r *http.Request, u user, id string) {
	var phase, result string
	out := struct {
		imageResponse
		EstimatedProgress *float64 `json:"estimated_progress,omitempty"`
	}{imageResponse: imageResponse{ID: "mira_" + id, Status: "pending"}}
	// Synchronous providers give us no intermediate receipts. Estimate only
	// during a live POST, using this user's recent successful requests.
	err := s.db.pool.QueryRow(r.Context(), `SELECT phase, result->'progress',
 CASE WHEN phase='failed' THEN error ELSE coalesce(result->>'url','') END,
 CASE WHEN phase='sending' AND payload IS NULL AND upstream_id='' AND lease_until>now()
           AND NOT (result ? 'progress') THEN (
   SELECT 90 * (1 - exp(-1.8 * extract(epoch FROM now()-j.updated_at) /
     percentile_cont(0.5) WITHIN GROUP (ORDER BY duration)))
   FROM (
     SELECT extract(epoch FROM updated_at-created_at) AS duration
     FROM mira_generation_jobs
     WHERE user_id=j.user_id AND kind='image' AND phase='done' AND upstream_id=''
       AND channel=j.channel AND selection=j.selection AND updated_at>created_at
       AND split_part(content_type,';',1)=split_part(j.content_type,';',1)
     ORDER BY created_at DESC LIMIT 12
   ) recent
 ) END
 FROM mira_generation_jobs j WHERE id=$1 AND user_id=$2 AND kind='image'`, id, u.ID).
		Scan(&phase, &out.Progress, &result, &out.EstimatedProgress)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "图片任务不存在。")
		return
	}
	if dbFailed(w, err) {
		return
	}
	switch phase {
	case "done":
		out.Status = "completed"
		out.Data = []image{{URL: result}}
	case "failed":
		fail(w, 502, result)
		return
	}
	respond(w, out)
}

// Capture only the metadata; the HTTP body may contain 48 MiB of image data.
type imageJobResponse struct {
	job     *generationJob
	record  *generationRecord
	updated bool
	err     error
}

func (*imageJobResponse) Header() http.Header         { return http.Header{} }
func (*imageJobResponse) WriteHeader(int)             {}
func (*imageJobResponse) Write(b []byte) (int, error) { return len(b), nil }

// Save the raw receipt before archiving any returned images. A worker crash
// after this point can only resume the original upstream task.
func (j *generationJob) recordUpstream(ctx context.Context, db *store, id string) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	tag, err := db.pool.Exec(ctx, `UPDATE mira_generation_jobs SET upstream_id=$3,phase='polling',attempts=1,updated_at=now()
 WHERE id=$1 AND lease_until=$2 AND lease_until>now() AND phase='sending' AND upstream_id=''`, j.ID, j.LeaseUntil, id)
	if err = checkLease(tag, err); err != nil {
		return err
	}
	j.UpstreamID = id
	return nil
}

func (s *service) workImage(ctx context.Context, j generationJob) error {
	var rec generationRecord
	if err := s.db.pool.QueryRow(ctx, "SELECT document FROM mira_generations WHERE id=$1 AND user_id=$2", j.ID, j.UserID).Scan(&rec); err != nil {
		return err
	}
	if j.UpstreamID == "" {
		j.UpstreamID = rec.TaskID
	}
	failed := func(msg string) error {
		rec.Status = "failed"
		rec.Error = msg
		return s.db.saveImageJob(ctx, j, rec, false)
	}
	if rec.Status != "completed" && rec.Status != "failed" {
		if time.Since(j.Created) > 24*time.Hour {
			return failed("图片任务等待超时，请核对上游记录。")
		}
		tokens, err := s.channels(ctx, true)
		if err != nil {
			return err
		}
		var payload *bytes.Buffer
		var key string
		var exchange *generationExchange
		if j.UpstreamID == "" {
			if len(j.Payload) == 0 {
				return failed(uncertainSubmission)
			}
			selected, _, ok := resolveRule(tokens, fields{Model: rec.Model, Option: j.Selection}, rec.Kind == "edit")
			if j.Disabled || !ok || selected.ID != j.Channel || rec.Parameters.Submit == nil {
				return failed(closedRoute)
			}
			key, exchange, payload = selected.Key, rec.Parameters.Submit, bytes.NewBuffer(j.Payload)
			if err := j.beginSubmission(ctx, s.db); err != nil {
				return err
			}
		} else {
			if !taskID.MatchString(j.UpstreamID) {
				return failed(uncertainSubmission)
			}
			rec.TaskID = j.UpstreamID
			for _, token := range tokens {
				if token.ID == j.Channel {
					key = token.Key
					break
				}
			}
			if key == "" {
				return s.db.saveImageJob(ctx, j, rec, false)
			}
			exchange = &generationExchange{Method: "GET", Path: "/tasks/" + j.UpstreamID}
		}
		response := &imageJobResponse{job: &j, record: &rec}
		s.executeImage(response, ctx, user{ID: j.UserID}, j.ID, key, exchange, payload, j.ContentType)
		if response.err != nil {
			return response.err
		}
		if rec.Status != "completed" && rec.Status != "failed" {
			if j.UpstreamID == "" {
				return failed(uncertainSubmission)
			}
			return s.db.saveImageJob(ctx, j, rec, response.updated && exchange.Method == http.MethodGet)
		}
	}
	if rec.Status == "failed" {
		return failed(rec.Error)
	}
	if len(rec.Assets) == 0 {
		return failed("上游未返回可保存的图片，请核对生成记录。")
	}
	if shouldArchiveURL(rec.Assets[0]) {
		saved := s.downloadImageAsset(remoteAssetJob{recordID: j.ID, index: 0, rawURL: rec.Assets[0]})
		if saved != "" {
			rec.Assets[0] = saved
		} else if time.Since(j.Created) < 30*time.Minute {
			return s.db.saveImageJob(ctx, j, rec, false)
		}
	}
	if !isLocalAsset(rec.Assets[0]) || !strings.HasPrefix(rec.Assets[0], j.ID+"-") {
		return failed("未能下载生成图片，请核对生成记录。")
	}
	return s.db.saveArtwork(ctx, j, rec)
}

func (j generationJob) writeImage(ctx context.Context, tx pgx.Tx, rec generationRecord, src string, progress bool) error {
	phase := "polling"
	result := map[string]any{}
	if rec.Status == "failed" {
		phase = "failed"
	} else if src != "" {
		phase = "done"
		result["url"] = src
		result["progress"] = 100
	} else if j.Progress != nil {
		result["progress"] = *j.Progress
	}
	if err := j.transition(ctx, tx, phase, result, rec.Error, progress && phase == "polling"); err != nil {
		return err
	}
	rec.UpdatedAt = time.Now().UTC()
	tag, err := tx.Exec(ctx, `UPDATE mira_generations SET document=$3 WHERE id=$1 AND user_id=$2`, j.ID, j.UserID, rec)
	if err == nil && tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return err
}

func (db *store) saveImageJob(ctx context.Context, j generationJob, rec generationRecord, progress bool) error {
	return pgx.BeginFunc(ctx, db.pool, func(tx pgx.Tx) error { return j.writeImage(ctx, tx, rec, "", progress) })
}

func (db *store) saveArtwork(ctx context.Context, j generationJob, rec generationRecord) error {
	data, err := os.ReadFile(filepath.Join(db.dir, "assets", rec.Assets[0]))
	if err != nil {
		return err
	}
	if mimeExt(http.DetectContentType(data)) == "" {
		const message = "上游未返回有效图片，请核对生成记录。"
		rec.Status, rec.Error = "failed", message
		return db.saveImageJob(ctx, j, rec, false)
	}
	src, err := db.storeWorkspaceImage(user{ID: j.UserID}, data)
	if err != nil {
		return err
	}
	title := []rune(rec.Prompt)
	art := map[string]any{"id": "mira_" + j.ID, "title": string(title[:min(22, len(title))]), "prompt": rec.Prompt,
		"src": src, "model": rec.Model, "ratio": rec.Ratio, "variant": fingerprint(j.Channel, rec.Model), "option": j.Selection, "tags": []string{}}
	// Only edit history; an offline result must not overwrite a newer canvas.
	return pgx.BeginFunc(ctx, db.pool, func(tx pgx.Tx) error {
		if err := j.writeImage(ctx, tx, rec, src, false); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO mira_workspaces AS w(user_id,revision,document)
   VALUES($1,1,jsonb_build_object('currentId','','items','[]'::jsonb,'favorites','[]'::jsonb,'history',jsonb_build_array($2::jsonb)))
   ON CONFLICT(user_id) DO UPDATE SET revision=w.revision+1,updated_at=now(),
   document=jsonb_set(w.document,'{history}',jsonb_build_array($2::jsonb)||(w.document->'history'))
   WHERE NOT (w.document->'history' @> jsonb_build_array(jsonb_build_object('id',$3::text)))`, j.UserID, art, "mira_"+j.ID)
		return err
	})
}
