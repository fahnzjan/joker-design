package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func normalizeModels(input []model) []model {
	result := []model{}
	seen := map[string]bool{}
	for _, m := range input {
		m.ID = strings.TrimSpace(m.ID)
		if seen[m.ID] || m.ID == "" || len(m.ID) > 256 || strings.ContainsAny(m.ID, " \t\n\r") {
			continue
		}
		if len(m.Routes) > 0 {
			generate, edit := m.canGenerate(), m.canEdit()
			video := slices.Contains(m.Routes, "openai-video")
			if !generate && !edit && !video {
				continue
			}
			m.Routes = nil
			if generate {
				m.Routes = append(m.Routes, "image-generation")
			}
			if edit {
				m.Routes = append(m.Routes, "image-edit")
			}
			if video {
				m.Routes = append(m.Routes, "openai-video")
			}
		}
		seen[m.ID] = true
		result = append(result, m)
	}
	return result
}

func validKey(key string) bool {
	return len(key) > 0 && len(key) <= 4096 && !strings.ContainsAny(key, " \r\n\t")
}

func (db *store) saveToken(w http.ResponseWriter, r *http.Request, admin user) {
	var in credential
	if !decode(w, r, &in) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	in.Key = strings.TrimSpace(in.Key)
	// Read-only metadata from the admin list must never decide credential state.
	in.NeedsKey = false
	if (in.ID == "" || in.Key != "") && !validKey(in.Key) {
		fail(w, 400, "请填写有效的令牌。")
		return
	}
	models := normalizeModels(in.Models)
	if len(models) != len(in.Models) {
		fail(w, 400, "存在无效、重复或接口不匹配的模型，请检查模型 ID。")
		return
	}
	in.Models = models
	if !validName(in.Name) || len(in.Models) == 0 {
		fail(w, 400, "请填写令牌名称并选择至少一个模型。")
		return
	}
	ctx := r.Context()
	err := db.editTokens(ctx, func(tx pgx.Tx) error {
		create := in.ID == ""
		var old []model
		if create {
			in.ID = randomID()
		} else {
			var needsKey bool
			err := tx.QueryRow(ctx, "SELECT t.secret='',"+modelListSQL+" FROM mira_tokens t WHERE id=$1", in.ID).Scan(&needsKey, &old)
			if errors.Is(err, pgx.ErrNoRows) {
				return rejection{404, "令牌已不存在。"}
			}
			if err != nil {
				return err
			}
			// A retired credential can still hold editable model configuration.
			in.NeedsKey = needsKey && in.Key == ""
			if in.NeedsKey && !in.Disabled {
				return rejection{400, "此通道未保存密钥，无法启用。"}
			}
		}
		for i, m := range in.Models {
			for _, prev := range old {
				if m.ID == prev.ID {
					if m.Disabled == nil {
						in.Models[i].Disabled = prev.Disabled
					}
					if m.Profile == nil {
						in.Models[i].Profile = prev.Profile
					}
					if m.VideoRoute == "" {
						in.Models[i].VideoRoute = prev.VideoRoute
					}
					if in.Models[i].VideoRoute == prev.VideoRoute && m.VideoProfile == nil {
						in.Models[i].VideoProfile = prev.VideoProfile
					}
					break
				}
			}
			v := in.Models[i]
			if (v.VideoProfile != nil || (v.VideoRoute != "" && v.VideoRoute != "off")) && !v.videoEnabled() {
				return rejection{400, m.ID + "：请核对视频线路编号、商家、请求字段、时长范围、分辨率和画幅。"}
			}
			if err := in.Models[i].checkProfile(); err != nil {
				return rejection{400, m.ID + "：" + err.Error()}
			}
		}
		var duplicate bool
		var position int
		if err := tx.QueryRow(ctx, `SELECT count(*)+1,
 coalesce(bool_or(id<>$1 AND (folded_name=$2 OR ($3<>'' AND secret=$3))),false)
 FROM mira_tokens`, in.ID, folded(in.Name), in.Key).Scan(&position, &duplicate); err != nil {
			return err
		}
		if duplicate {
			return rejection{409, "令牌名称或密钥重复。"}
		}
		if create {
			return insertToken(ctx, tx, in, position)
		}
		if _, err := tx.Exec(ctx, "UPDATE mira_tokens SET name=$2,folded_name=$3,sort_key=$4,disabled=$5,secret=coalesce(nullif($6,''),secret) WHERE id=$1", in.ID, in.Name, folded(in.Name), sortKey(in.Name), in.Disabled, in.Key); err != nil {
			return err
		}
		return saveModels(ctx, tx, in.tokenInfo)
	})
	if !dbFailed(w, err) {
		respond(w, in.tokenInfo)
	}
}

// Priorities are contiguous across all pages. Serialize only the admin writes.
func (db *store) editTokens(ctx context.Context, fn func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, db.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "LOCK TABLE mira_tokens IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return err
		}
		return fn(tx)
	})
}

func (db *store) deleteToken(w http.ResponseWriter, r *http.Request, admin user) {
	var in struct{ ID string }
	if !decode(w, r, &in) {
		return
	}
	ctx := r.Context()
	err := db.editTokens(ctx, func(tx pgx.Tx) error {
		var pos int
		err := tx.QueryRow(ctx, "DELETE FROM mira_tokens WHERE id=$1 RETURNING priority", in.ID).Scan(&pos)
		if errors.Is(err, pgx.ErrNoRows) {
			return rejection{404, "找不到令牌。"}
		}
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "UPDATE mira_tokens SET priority=priority-1 WHERE priority>$1", pos)
		return err
	})
	if !dbFailed(w, err) {
		respond(w, true)
	}
}

func (db *store) reorderTokens(w http.ResponseWriter, r *http.Request, admin user) {
	var in struct {
		IDs             []string
		ID              string
		Priority, Delta int
	}
	if !decode(w, r, &in) {
		return
	}
	ctx := r.Context()
	var result any = true
	err := db.editTokens(ctx, func(tx pgx.Tx) error {
		ids, err := queryList[string](ctx, tx, "SELECT id FROM mira_tokens ORDER BY priority")
		if err != nil {
			return err
		}
		if in.ID != "" {
			i := in.Priority - 1
			if (in.Delta != -1 && in.Delta != 1) || i < 0 || i >= len(ids) {
				return rejection{400, "令牌位置无效。"}
			}
			j := i + in.Delta
			if ids[i] != in.ID || j < 0 || j >= len(ids) {
				return rejection{409, "令牌列表已变化，请刷新后重试。"}
			}
			_, err = tx.Exec(ctx, `UPDATE mira_tokens SET priority=CASE WHEN id=$1 THEN $3::int ELSE $4::int END WHERE id IN ($1,$2)`, ids[i], ids[j], j+1, i+1)
			return err
		}
		if len(in.IDs) != len(ids) {
			return rejection{400, "令牌排序参数无效。"}
		}
		tag, err := tx.Exec(ctx, `UPDATE mira_tokens t SET priority=x.n FROM unnest($1::text[]) WITH ORDINALITY x(id,n) WHERE t.id=x.id`, in.IDs)
		if err != nil {
			return err
		}
		if int(tag.RowsAffected()) != len(ids) {
			return rejection{400, "令牌排序参数无效。"}
		}
		result, err = queryList[tokenInfo](ctx, tx, "SELECT "+tokenJSON+" FROM mira_tokens t ORDER BY priority")
		return err
	})
	if !dbFailed(w, err) {
		respond(w, result)
	}
}

// Only an admin can call discovery. The destination always comes from Go config.
func (s *service) discover(w http.ResponseWriter, r *http.Request, admin user) {
	var in struct{ ID, Key string }
	if !decode(w, r, &in) {
		return
	}
	key := strings.TrimSpace(in.Key)
	if key == "" {
		err := s.db.pool.QueryRow(r.Context(), "SELECT secret FROM mira_tokens WHERE id=$1", in.ID).Scan(&key)
		if !errors.Is(err, pgx.ErrNoRows) && dbFailed(w, err) {
			return
		}
	}
	if !validKey(key) {
		fail(w, 400, "请先填写令牌。")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", s.cfg.BaseURL+"/models", nil)
	if err != nil {
		fail(w, 500, "上游地址配置有误。")
		return
	}
	req.Header.Set("Authorization", "Bearer "+key)
	res, err := s.client.Do(req)
	if err != nil {
		fail(w, 502, "无法连接模型服务。")
		return
	}
	defer res.Body.Close()
	var out struct {
		Data []discoveryEntry `json:"data"`
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&out) != nil || out.Data == nil {
		fail(w, 502, "获取模型失败，请检查令牌权限。")
		return
	}
	models, hints := discoveryModels(out.Data)
	if r.URL.Query().Get("inventory") == "1" {
		for _, entry := range out.Data {
			if strings.Contains(entry.ID, key) || strings.Contains(string(entry.Parameters), key) {
				fail(w, 502, "模型列表异常。")
				return
			}
		}
		respond(w, s.inventory(ctx, out.Data, hints))
		return
	}
	for _, m := range models {
		if strings.Contains(m.ID, key) {
			fail(w, 502, "模型列表异常。")
			return
		}
	}
	if r.URL.Query().Get("configure") == "1" && s.cfg.BaseURL == subRouterVideoBase {
		respond(w, s.autoConfigure(ctx, models, hints))
		return
	}
	respond(w, models)
}
