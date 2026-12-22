package main

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestManagementPages(t *testing.T) {
	db := testStore(t, t.TempDir())
	ctx := t.Context()
	seed(t, db, func(tx pgx.Tx) {
		for i := 1; i <= 45; i++ {
			id := fmt.Sprint(i)
			must(t, insertAccount(ctx, tx, account{user: user{ID: id, Name: "用户" + id, Admin: i == 1, Disabled: i%2 == 0}, Hash: mockKey}))
			must(t, insertToken(ctx, tx, credential{tokenInfo: tokenInfo{ID: id, Name: "令牌" + id, Models: []model{{ID: "model" + id, Profile: fixtureProfile()}}, Disabled: i%2 == 0}, Key: mockKey}, i))
			g := generationRecord{ID: id, CreatedAt: time.Unix(int64(i), 0), Status: "completed", Model: "model" + id, Usage: &tokenUsage{TotalTokens: i}}
			if i == 1 {
				g.Usage = nil
			}
			must(t, insertGeneration(ctx, tx, g))
			must(t, insertPreset(ctx, tx, promptPreset{ID: id, Name: "预设" + id, Disabled: i%2 == 0}))
		}
		must(t, insertSession(ctx, tx, sessionKey("mira_admin"), session{Staff: true, UID: "1", Expires: time.Now().Add(time.Hour)}))
	})
	h := newService(config{}, db)
	type result struct {
		Total, Page int
		Users       []user
		Tokens      []rankedToken
		Records     []generationRecord
		Data        []promptPreset
		Models      []string
		Stats       generationStats
		Online      int `json:"online_models"`
		Count       int `json:"user_count"`
	}
	get := func(path string) result {
		t.Helper()
		var out result
		raw := call(t, h, "GET", path, "", nil, 200)
		if err := json.Unmarshal([]byte(raw), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	for _, path := range []string{"/admin/users", "/admin/tokens", "/admin/generations"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 401 {
			t.Fatal(path, w.Code)
		}
		for _, filter := range []string{"page=0", "page_size=101", "sort=unknown"} {
			call(t, h, "GET", path+"?"+filter, "", nil, 400)
		}
		r := get(path + "?page=9223372036854775807")
		if r.Total != 45 || len(r.Users)+len(r.Tokens)+len(r.Records) != 0 {
			t.Fatal(path, "invalid out-of-range page")
		}
	}
	if r := get("/admin/users?role=member&status=enabled&sort=desc&page_size=10&page=2"); r.Total != 22 || len(r.Users) != 10 || r.Users[0].ID != "25" {
		t.Fatal("user page", r.Users)
	}
	if r := get("/admin/tokens?q=MODEL4&sort=desc&page_size=2&page=2"); r.Total != 7 || r.Online != 23 || len(r.Tokens) != 2 || r.Tokens[0].Priority != 43 {
		t.Fatal("token page", r.Tokens)
	}
	if r := get("/admin/generations?sort=most&page=3"); r.Total != 45 || len(r.Records) != 5 || r.Records[0].ID != "5" || r.Stats.Total != 45 || len(r.Models) != 45 {
		t.Fatal("generation page", r.Records)
	}
	if r := get("/admin/generations?sort=least&page_size=1"); r.Records[0].ID != "2" {
		t.Fatal("unknown usage sorted first")
	}
	if r := get("/admin/generations?sort=newest&q=model4&page_size=2&page=2"); r.Total != 7 || r.Records[0].ID != "43" || len(r.Models) != 45 {
		t.Fatal("filtered generation page", r.Records)
	}
	if r := get("/presets?page=2&page_size=12"); r.Total != 23 || len(r.Data) != 11 || r.Data[0].ID != "25" {
		t.Fatal("public presets", r.Data)
	}
	if r := get("/admin?summary=1"); r.Count != 45 || len(r.Users) != 0 || len(r.Tokens) != 8 || len(r.Models) != 23 {
		t.Fatal("dashboard totals")
	}
	move := `{"id":"21","priority":21,"delta":-1}`
	call(t, h, "POST", "/admin/tokens/reorder", "application/json", strings.NewReader(move), 200)
	call(t, h, "POST", "/admin/tokens/reorder", "application/json", strings.NewReader(move), 409)
	if r := get("/admin/tokens"); len(r.Tokens) != 20 || r.Tokens[19].ID != "21" || r.Tokens[19].Priority != 20 {
		t.Fatal("move across pages")
	}
}
