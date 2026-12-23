package main

import (
	"context"
	"encoding/json"
	"strings"
	"time"
)

func (s *service) workVideo(ctx context.Context, j generationJob) error {
	dir := s.videoDir(user{ID: j.UserID}, j.ID)
	rec, err := s.db.readVideo(ctx, j.UserID, j.ID)
	if err != nil {
		return err
	}
	// The submission receipt, upstream ID and poll schedule are committed together.
	save := func(progress bool) error {
		persist, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		j.UpstreamID = rec.UpstreamID
		return j.transition(persist, s.db.pool, rec.phase(), rec, rec.failure(), progress)
	}
	stop := func(status, msg string) error {
		rec.Info.Status = status
		receipt := &videoReceipt{Stage: "submit", Code: "unknown", Message: msg}
		if rec.Info.Receipt == nil {
			rec.Info.Receipt = receipt
		} else {
			receipt.Stage = "poll"
			rec.Info.LastQuery = receipt
		}
		return save(false)
	}
	if rec.Info.Status == "queued" || rec.Info.Status == "in_progress" {
		if time.Since(j.Created) > 24*time.Hour {
			return stop("unknown", "视频任务等待超时，请核对上游记录。")
		}
		switch {
		case j.UpstreamID == "":
			if rec.UpstreamID != "" || len(j.Payload) == 0 {
				return stop("unknown", uncertainSubmission)
			}
			if j.Disabled {
				return stop("failed", closedRoute)
			}
			choices, err := s.videoChoices(ctx, false)
			if err != nil {
				return err
			}
			var choice videoChoice
			for _, c := range choices {
				if c.channel == j.Channel && c.Variant == j.Selection {
					choice = c
					break
				}
			}
			if choice.channel == "" {
				return stop("failed", closedRoute)
			}
			if choice.Protocol.Reference == "reference_videos" && !s.validReference(j.Payload) {
				return stop("failed", "重拍片段已过期或不可读取，未提交。")
			}
			body := videoPayload{data: j.Payload, contentType: j.ContentType}
			if err := j.beginSubmission(ctx, s.db); err != nil {
				return err
			}
			s.sendVideo(ctx, choice, body, &rec)
			return save(false)
		case !upstreamVideoID.MatchString(j.UpstreamID):
			return stop("unknown", uncertainSubmission)
		default:
			rec.UpstreamID = j.UpstreamID
			choices, err := s.videoChoices(ctx, true)
			if err != nil {
				return err
			}
			for _, choice := range choices {
				if choice.channel == j.Channel && choice.Variant == rec.Variant {
					s.refreshVideo(ctx, dir, &rec, choice)
					return save(rec.phase() == "polling" && rec.Info.LastQuery.Code == "ok")
				}
			}
		}
	}
	return save(false)
}

// Regular text-to-video requests have no reference, even on capable routes.
func (s *service) validReference(payload []byte) bool {
	var data struct {
		Refs []string `json:"reference_videos"`
	}
	if json.Unmarshal(payload, &data) != nil {
		return false
	}
	if len(data.Refs) == 0 {
		return true
	}
	token, ok := strings.CutPrefix(data.Refs[0], s.cfg.VideoReferenceBase+"/video-references/")
	token, ends := strings.CutSuffix(token, "/clip.mp4")
	return ok && ends && len(data.Refs) == 1 && s.cfg.VideoReferenceBase != "" && s.references.available(token, time.Minute)
}
