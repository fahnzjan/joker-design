package main

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

type promptPreset struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Category    string    `json:"category,omitempty"`
	Mode        string    `json:"mode"`
	Prompt      string    `json:"prompt"`
	Description string    `json:"description,omitempty"`
	Ratio       string    `json:"ratio,omitempty"`
	Model       string    `json:"model,omitempty"`
	Sort        int       `json:"sort"`
	Disabled    bool      `json:"disabled"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

var allowedPresetRatios = map[string]bool{
	"":     true,
	"1:1":  true,
	"4:3":  true,
	"3:4":  true,
	"16:9": true,
	"9:16": true,
	"3:2":  true,
	"2:3":  true,
}

const presetOrder = "weight,updated_at DESC,position"

func insertPreset(ctx context.Context, tx pgx.Tx, p promptPreset) error {
	_, err := tx.Exec(ctx, `INSERT INTO mira_presets(id,folded_name,sort_key,weight,updated_at,disabled,document)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, p.ID, folded(p.Name), sortKey(p.Name), p.Sort, p.UpdatedAt, p.Disabled, p)
	return err
}

func (db *store) listPresets(w http.ResponseWriter, r *http.Request, admin user) {
	q, ok := readList(w, r.URL.Query())
	if !ok {
		return
	}
	ctx := r.Context()
	db.snapshot(w, r, func(tx pgx.Tx) (any, error) {
		const from = ` FROM mira_presets WHERE ($1::bool IS NULL OR disabled=$1)
 AND (strpos(lower(document->>'name'),$2)>0 OR strpos(lower(document->>'prompt'),$2)>0)`
		var total, enabled int
		if err := tx.QueryRow(ctx, "SELECT count(*),count(*) FILTER(WHERE NOT disabled)"+from, q.disabled(), q.keyword).Scan(&total, &enabled); err != nil {
			return nil, err
		}
		items, err := queryList[promptPreset](ctx, tx, "SELECT document"+from+" ORDER BY "+q.sortBy(presetOrder)+" LIMIT $3 OFFSET $4", q.disabled(), q.keyword, q.Size, q.offset(total))
		return map[string]any{"presets": items, "total": total, "enabled": enabled, "disabled": total - enabled, "page": q.Page, "page_size": q.Size}, err
	})
}

func (db *store) listPublicPresets(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	ctx := r.Context()
	const list = "SELECT document FROM mira_presets WHERE NOT disabled ORDER BY " + presetOrder
	if !q.Has("page") && !q.Has("page_size") {
		items, err := queryList[promptPreset](ctx, db.pool, list)
		if !dbFailed(w, err) {
			respond(w, map[string]any{"data": items})
		}
		return
	}
	p, ok := parsePage(w, q)
	if !ok {
		return
	}
	db.snapshot(w, r, func(tx pgx.Tx) (any, error) {
		var total int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM mira_presets WHERE NOT disabled").Scan(&total); err != nil {
			return nil, err
		}
		items, err := queryList[promptPreset](ctx, tx, list+" LIMIT $1 OFFSET $2", p.Size, p.offset(total))
		return map[string]any{"data": items, "total": total, "page": p.Page, "page_size": p.Size}, err
	})
}

func (db *store) savePreset(w http.ResponseWriter, r *http.Request, admin user) {
	var in struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		Category    string `json:"category"`
		Mode        string `json:"mode"`
		Prompt      string `json:"prompt"`
		Description string `json:"description"`
		Ratio       string `json:"ratio"`
		Model       string `json:"model"`
		Sort        int    `json:"sort"`
		Disabled    bool   `json:"disabled"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.ID = strings.TrimSpace(in.ID)
	in.Name = strings.TrimSpace(in.Name)
	in.Category = strings.TrimSpace(in.Category)
	in.Mode = strings.TrimSpace(in.Mode)
	in.Prompt = strings.TrimSpace(in.Prompt)
	in.Description = strings.TrimSpace(in.Description)
	in.Ratio = strings.TrimSpace(in.Ratio)
	in.Model = strings.TrimSpace(in.Model)

	if in.Mode == "" {
		in.Mode = "replace"
	}
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 60 || strings.ContainsAny(in.Name, "\r\n\t") {
		fail(w, 400, "预设名称限 1–60 字且不能包含换行。")
		return
	}
	if utf8.RuneCountInString(in.Category) > 30 || strings.ContainsAny(in.Category, "\r\n\t") {
		fail(w, 400, "分类名称最多 30 字。")
		return
	}
	if in.Mode != "replace" && in.Mode != "append" {
		fail(w, 400, "应用方式仅支持整段模板（replace）或追加修饰词（append）。")
		return
	}
	if in.Prompt == "" || utf8.RuneCountInString(in.Prompt) > 4000 {
		fail(w, 400, "提示词内容限 1–4000 字。")
		return
	}
	if utf8.RuneCountInString(in.Description) > 200 {
		fail(w, 400, "说明备注最多 200 字。")
		return
	}
	if !allowedPresetRatios[in.Ratio] {
		fail(w, 400, "推荐画幅比例无效。")
		return
	}
	if len(in.Model) > 256 || strings.ContainsAny(in.Model, " \r\n\t") {
		fail(w, 400, "推荐模型 ID 格式无效。")
		return
	}

	ctx := r.Context()
	now := time.Now().UTC()
	saved := promptPreset{ID: in.ID, Name: in.Name, Category: in.Category, Mode: in.Mode, Prompt: in.Prompt, Description: in.Description, Ratio: in.Ratio, Model: in.Model, Sort: in.Sort, Disabled: in.Disabled, CreatedAt: now, UpdatedAt: now}
	err := pgx.BeginFunc(ctx, db.pool, func(tx pgx.Tx) error {
		if in.ID == "" {
			saved.ID = randomID()
			return insertPreset(ctx, tx, saved)
		}
		var old promptPreset
		err := tx.QueryRow(ctx, "SELECT document FROM mira_presets WHERE id=$1 FOR UPDATE", in.ID).Scan(&old)
		if errors.Is(err, pgx.ErrNoRows) {
			return rejection{404, "提示词预设不存在。"}
		}
		if err != nil {
			return err
		}
		saved.CreatedAt = old.CreatedAt
		_, err = tx.Exec(ctx, `UPDATE mira_presets SET folded_name=$2,sort_key=$3,weight=$4,updated_at=$5,disabled=$6,document=$7 WHERE id=$1`, saved.ID, folded(saved.Name), sortKey(saved.Name), saved.Sort, now, saved.Disabled, saved)
		return err
	})
	if !dbFailed(w, err) {
		respond(w, saved)
	}
}

func (db *store) deletePreset(w http.ResponseWriter, r *http.Request, admin user) {
	var in struct{ ID string }
	if !decode(w, r, &in) {
		return
	}
	tag, err := db.pool.Exec(r.Context(), "DELETE FROM mira_presets WHERE id=$1", in.ID)
	if dbFailed(w, err) {
		return
	}
	if tag.RowsAffected() == 0 {
		fail(w, 404, "找不到指定的提示词预设。")
		return
	}
	respond(w, true)
}
