package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
)

func (db *store) overview(w http.ResponseWriter, r *http.Request, admin user) {
	db.mu.Lock()
	defer db.mu.Unlock()
	users := []user{}
	tokens := []tokenInfo{}
	for _, u := range db.Users {
		users = append(users, u.user)
	}
	for _, t := range db.Tokens {
		info := t.tokenInfo
		if db.key(t) == "" {
			info.Disabled = true
		}
		tokens = append(tokens, info)
	}
	respond(w, map[string]any{"users": users, "tokens": tokens})
}
func normalizeModels(input []model) []model {
	result := []model{}
	seen := map[string]bool{}
	for _, m := range input {
		m.ID = strings.TrimSpace(m.ID)
		if seen[m.ID] || m.ID == "" || len(m.ID) > 256 || strings.ContainsAny(m.ID, " \t\n\r") {
			continue
		}
		if len(m.Routes) > 0 {
			if !slices.Contains(m.Routes, "image-generation") && !slices.Contains(m.Routes, "openai-image") {
				continue
			}
			edit := m.canEdit()
			m.Routes = []string{"image-generation"}
			if edit {
				m.Routes = append(m.Routes, "image-edit")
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
	models := normalizeModels(in.Models)
	if len(models) != len(in.Models) {
		fail(w, 400, "存在无效、重复或不支持生图的模型，请检查模型 ID。")
		return
	}
	in.Models = models
	if !validName(in.Name) || len(in.Models) == 0 {
		fail(w, 400, "请填写令牌名称并选择至少一个生图模型。")
		return
	}
	db.mu.Lock()
	defer db.mu.Unlock()
	next := db.state
	next.Tokens = slices.Clone(db.Tokens)
	index := slices.IndexFunc(next.Tokens, func(t credential) bool { return t.ID == in.ID })
	if in.ID == "" {
		in.ID = randomID()
		index = len(next.Tokens)
		next.Tokens = append(next.Tokens, credential{})
	} else if index < 0 {
		fail(w, 404, "令牌已不存在。")
		return
	} else if in.Key == "" {
		in.Key = next.Tokens[index].Key
	}
	if in.ID == "default" && in.Key != "" {
		fail(w, 400, "请在服务端配置中更换默认密钥。")
		return
	}
	key := db.key(in)
	if !validKey(key) {
		fail(w, 400, "缺少有效的令牌。")
		return
	}
	for _, other := range db.Tokens {
		if other.ID != in.ID && (strings.EqualFold(other.Name, in.Name) || equal(db.key(other), key)) {
			fail(w, 409, "令牌名称或密钥重复。")
			return
		}
	}
	next.Tokens[index] = in
	if db.save(next) != nil {
		fail(w, 500, "保存令牌失败。")
		return
	}
	respond(w, in.tokenInfo)
}
func (db *store) deleteToken(w http.ResponseWriter, r *http.Request, admin user) {
	var in struct{ ID string }
	if !decode(w, r, &in) {
		return
	}
	if in.ID == "default" {
		fail(w, 400, "默认令牌可停用。")
		return
	}
	db.mu.Lock()
	defer db.mu.Unlock()
	next := db.state
	next.Tokens = slices.DeleteFunc(slices.Clone(db.Tokens), func(t credential) bool { return t.ID == in.ID })
	if len(next.Tokens) == len(db.Tokens) {
		fail(w, 404, "找不到令牌。")
		return
	}
	if db.save(next) != nil {
		fail(w, 500, "删除令牌失败。")
		return
	}
	respond(w, true)
}

// Only an admin can call discovery. The destination always comes from Go config.
func (s *service) discover(w http.ResponseWriter, r *http.Request, admin user) {
	var in struct{ ID, Key string }
	if !decode(w, r, &in) {
		return
	}
	key := strings.TrimSpace(in.Key)
	if key == "" {
		s.db.mu.Lock()
		for _, t := range s.db.Tokens {
			if t.ID == in.ID {
				key = s.db.key(t)
				break
			}
		}
		s.db.mu.Unlock()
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
		Data []model `json:"data"`
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&out) != nil {
		fail(w, 502, "获取模型失败，请检查令牌权限。")
		return
	}
	models := normalizeModels(out.Data)
	for _, m := range models {
		if strings.Contains(m.ID, key) {
			fail(w, 502, "模型列表异常。")
			return
		}
	}
	respond(w, models)
}
