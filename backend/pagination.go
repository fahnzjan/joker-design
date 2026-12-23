package main

import (
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

type pagination struct {
	Page int `json:"page"`
	Size int `json:"page_size"`
}

func parsePage(w http.ResponseWriter, q url.Values) (pagination, bool) {
	p := pagination{1, 20}
	if q.Has("page") {
		p.Page, _ = strconv.Atoi(q.Get("page"))
	}
	if q.Has("page_size") {
		p.Size, _ = strconv.Atoi(q.Get("page_size"))
	}
	if p.Page < 1 || p.Size < 1 || p.Size > 100 {
		fail(w, 400, "页码须为正整数，每页记录数须为 1–100。")
		return p, false
	}
	return p, true
}

type listQuery struct {
	pagination
	keyword, status, order string
}

func readList(w http.ResponseWriter, q url.Values) (listQuery, bool) {
	p, ok := parsePage(w, q)
	if !ok {
		return listQuery{}, false
	}
	status, order := q.Get("status"), q.Get("sort")
	if !slices.Contains([]string{"", "enabled", "disabled"}, status) ||
		!slices.Contains([]string{"", "default", "asc", "desc", "enabled", "disabled"}, order) {
		fail(w, 400, "状态或排序方式无效。")
		return listQuery{}, false
	}
	return listQuery{p, strings.ToLower(strings.TrimSpace(q.Get("q"))), status, order}, true
}

func (p pagination) offset(total int) int {
	if p.Page-1 > total/p.Size {
		return total
	}
	return (p.Page - 1) * p.Size
}
func (q listQuery) sortBy(fallback string) string {
	switch q.order {
	case "asc":
		return "sort_key ASC," + fallback
	case "desc":
		return "sort_key DESC," + fallback
	case "enabled":
		return "disabled ASC," + fallback
	case "disabled":
		return "disabled DESC," + fallback
	}
	return fallback
}
func (q listQuery) disabled() any {
	if q.status == "" {
		return nil
	}
	return q.status == "disabled"
}

const userJSON = `jsonb_build_object('id',id,'name',name,'admin',admin,'disabled',disabled)`

func (db *store) listUsers(w http.ResponseWriter, r *http.Request, admin user) {
	q, ok := readList(w, r.URL.Query())
	if !ok {
		return
	}
	role := r.URL.Query().Get("role")
	if role != "" && role != "admin" && role != "member" {
		fail(w, 400, "用户角色无效。")
		return
	}
	ctx := r.Context()
	db.snapshot(w, r, func(tx pgx.Tx) (any, error) {
		const from = ` FROM mira_users WHERE ($1::bool IS NULL OR disabled=$1) AND ($2='' OR admin=($2='admin')) AND strpos(lower(name),$3)>0`
		args := []any{q.disabled(), role, q.keyword}
		var total int
		if err := tx.QueryRow(ctx, "SELECT count(*)"+from, args...).Scan(&total); err != nil {
			return nil, err
		}
		items, err := queryList[user](ctx, tx, "SELECT "+userJSON+from+" ORDER BY "+q.sortBy("position")+" LIMIT $4 OFFSET $5", append(args, q.Size, q.offset(total))...)
		return map[string]any{"users": items, "page": q.Page, "page_size": q.Size, "total": total}, err
	})
}

type rankedToken struct {
	tokenInfo
	Priority int `json:"priority"`
}

const tokenJSON = `jsonb_build_object('id',t.id,'name',t.name,'needs_key',t.secret='', 'disabled',` + disabledSQL + `,'models',` + modelListSQL + `)`
const onlineModels = ` FROM mira_models m JOIN mira_tokens t ON t.id=m.token_id WHERE m.configured AND NOT ` + disabledSQL

func (db *store) listTokens(w http.ResponseWriter, r *http.Request, admin user) {
	q, ok := readList(w, r.URL.Query())
	if !ok {
		return
	}
	ctx := r.Context()
	db.snapshot(w, r, func(tx pgx.Tx) (any, error) {
		const from = ` FROM mira_tokens t WHERE ($1::bool IS NULL OR ` + disabledSQL + `=$1)
 AND (strpos(lower(t.name),$2)>0 OR EXISTS(SELECT FROM mira_models m WHERE m.token_id=t.id AND strpos(lower(m.model_id),$2)>0))`
		args := []any{q.disabled(), q.keyword}
		var total, online int
		if err := tx.QueryRow(ctx, "SELECT count(*),(SELECT count(DISTINCT model_id)"+onlineModels+")"+from, args...).Scan(&total, &online); err != nil {
			return nil, err
		}
		order := strings.Replace(q.sortBy("priority"), "disabled", disabledSQL, 1)
		items, err := queryList[rankedToken](ctx, tx, "SELECT "+tokenJSON+" || jsonb_build_object('priority',priority)"+from+" ORDER BY "+order+" LIMIT $3 OFFSET $4", append(args, q.Size, q.offset(total))...)
		// Show the same effective defaults that new submissions use.
		for _, item := range items {
			for _, m := range item.Models {
				if v := m.VideoProfile; v != nil {
					*v = v.withDurationDefault().withParameterDefaults()
				}
			}
		}
		return map[string]any{"tokens": items, "page": q.Page, "page_size": q.Size, "total": total, "online_models": online, "video_routes": videoSpecs, "model_access": true}, err
	})
}

func (db *store) overview(w http.ResponseWriter, r *http.Request, admin user) {
	ctx := r.Context()
	db.snapshot(w, r, func(tx pgx.Tx) (any, error) {
		videos, err := db.videoHistory(ctx, tx)
		if err != nil {
			return nil, err
		}
		stats, err := statsFor(ctx, tx, "", videos)
		if err != nil {
			return nil, err
		}
		recent, err := queryList[generationRecord](ctx, tx, generationList+generationSource+" ORDER BY created_at DESC,position DESC,document->>'id' LIMIT 8", videos)
		if err != nil {
			return nil, err
		}
		result := map[string]any{"stats": stats, "recent_generations": recent}
		limit := ""
		if r.URL.Query().Get("summary") == "1" {
			limit = " LIMIT 8"
			var total, admins, disabled, tokens, enabled int
			if err = tx.QueryRow(ctx, `SELECT count(*),count(*) FILTER(WHERE admin),count(*) FILTER(WHERE disabled) FROM mira_users`).Scan(&total, &admins, &disabled); err != nil {
				return nil, err
			}
			if err = tx.QueryRow(ctx, "SELECT count(*),count(*) FILTER(WHERE NOT "+disabledSQL+") FROM mira_tokens t").Scan(&tokens, &enabled); err != nil {
				return nil, err
			}
			models, err := queryList[string](ctx, tx, "SELECT model_id FROM (SELECT DISTINCT ON(model_id) model_id,priority,m.position"+onlineModels+" ORDER BY model_id,priority,m.position) m ORDER BY priority,position")
			if err != nil {
				return nil, err
			}
			result["user_count"], result["admin_count"], result["disabled_users"] = total, admins, disabled
			result["token_count"], result["enabled_tokens"], result["models"] = tokens, enabled, models
		} else {
			var total, enabled int
			if err = tx.QueryRow(ctx, "SELECT count(*),count(*) FILTER(WHERE NOT disabled) FROM mira_presets").Scan(&total, &enabled); err != nil {
				return nil, err
			}
			result["presets_summary"] = map[string]int{"total": total, "enabled": enabled}
			result["users"], err = queryList[user](ctx, tx, "SELECT "+userJSON+" FROM mira_users ORDER BY position")
			if err != nil {
				return nil, err
			}
		}
		result["tokens"], err = queryList[tokenInfo](ctx, tx, "SELECT "+tokenJSON+" FROM mira_tokens t ORDER BY priority"+limit)
		return result, err
	})
}
