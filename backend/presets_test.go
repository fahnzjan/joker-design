package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestPromptPresetsCRUDAndPersistence(t *testing.T) {
	db := fixtureStore(t)
	h := newService(config{BaseURL: "https://example.invalid/v1"}, db)

	// Non-admin blocked from /admin/presets
	call(t, h, "GET", "/presets", "", nil, 200)
	req := func(method, path, body string, code int) string {
		return call(t, h, method, path, "application/json", strings.NewReader(body), code)
	}

	// Validation checks
	req("POST", "/admin/presets", `{"name":"","prompt":"abc"}`, 400)
	req("POST", "/admin/presets", `{"name":"x","prompt":"abc","mode":"bad"}`, 400)
	req("POST", "/admin/presets", `{"name":"x","prompt":"abc","ratio":"99:1"}`, 400)

	// Create two presets with different sort orders
	var p1, p2 promptPreset
	raw1 := req("POST", "/admin/presets", `{"name":"日落电影感","category":"人像摄影","mode":"append","prompt":"电影级暖橙日落逆光，胶片颗粒，浅景深","ratio":"16:9","sort":20}`, 200)
	if err := json.Unmarshal([]byte(raw1), &p1); err != nil || p1.ID == "" {
		t.Fatalf("create p1 failed: %s", raw1)
	}
	raw2 := req("POST", "/admin/presets", `{"name":"极简棚拍产品","category":"产品设计","mode":"replace","prompt":"纯色极简摄影棚，柔和漫反射，高质感商业产品主图","ratio":"1:1","sort":10}`, 200)
	if err := json.Unmarshal([]byte(raw2), &p2); err != nil || p2.ID == "" {
		t.Fatalf("create p2 failed: %s", raw2)
	}

	// Duplicate name rejected
	req("POST", "/admin/presets", `{"name":"日落电影感","prompt":"other"}`, 409)

	// Update p1 to disabled
	req("POST", "/admin/presets", `{"id":"`+p1.ID+`","name":"日落电影感","category":"人像摄影","mode":"append","prompt":"更新后的电影感提示词","ratio":"16:9","sort":20,"disabled":true}`, 200)

	// Admin list sees both sorted by sort asc (p2 then p1)
	var adminList struct {
		Presets  []promptPreset `json:"presets"`
		Total    int            `json:"total"`
		Enabled  int            `json:"enabled"`
		Disabled int            `json:"disabled"`
	}
	if err := json.Unmarshal([]byte(call(t, h, "GET", "/admin/presets", "", nil, 200)), &adminList); err != nil {
		t.Fatal(err)
	}
	if adminList.Total != 2 || adminList.Enabled != 1 || adminList.Disabled != 1 || adminList.Presets[0].ID != p2.ID {
		t.Fatalf("unexpected admin list: %+v", adminList)
	}

	// Public /presets returns only enabled presets
	var publicList struct {
		Data []promptPreset `json:"data"`
	}
	if err := json.Unmarshal([]byte(call(t, h, "GET", "/presets", "", nil, 200)), &publicList); err != nil {
		t.Fatal(err)
	}
	if len(publicList.Data) != 1 || publicList.Data[0].ID != p2.ID {
		t.Fatalf("unexpected public presets: %+v", publicList.Data)
	}

	// Reload persistence
	reloaded := reopenStore(t, db)
	var count int
	must(t, reloaded.pool.QueryRow(t.Context(), "SELECT count(*) FROM mira_presets").Scan(&count))
	if count != 2 {
		t.Fatalf("expected 2 persisted presets, got %d", count)
	}
	// Delete p1
	req("POST", "/admin/presets/remove", `{"id":"`+p1.ID+`"}`, 200)
	req("POST", "/admin/presets/remove", `{"id":"`+p1.ID+`"}`, 404)
}

func TestMinimalPresetIsPublished(t *testing.T) {
	db := fixtureStore(t)
	h := newService(config{}, db)
	body := `{"name":"  暮光  ","prompt":"  暖色逆光，胶片质感  "}`
	call(t, h, "POST", "/admin/presets", "application/json", strings.NewReader(body), 200)
	restored := reopenStore(t, db)
	response := httptest.NewRecorder()
	newService(config{}, restored).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/presets", nil))
	var out struct {
		Data []promptPreset `json:"data"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &out) != nil || len(out.Data) != 1 {
		t.Fatalf("expected one public preset, got %s", response.Body.String())
	}
	p := out.Data[0]
	if p.ID == "" || p.Name != "暮光" || p.Prompt != "暖色逆光，胶片质感" || p.Disabled || p.Mode != "replace" || p.Model != "" || p.Category != "" {
		t.Fatalf("unexpected defaults: %+v", p)
	}
}

func TestAdminPresetPagination(t *testing.T) {
	db := fixtureStore(t)
	seed(t, db, func(tx pgx.Tx) {
		for n := 1; n <= 46; n++ {
			p := promptPreset{ID: fmt.Sprint(n), Name: fmt.Sprintf("风格%d", n), Prompt: "default", Disabled: n%2 == 0}
			if n > 40 {
				p.Prompt = "Warm light"
			}
			must(t, insertPreset(t.Context(), tx, p))
		}
	})
	h := newService(config{}, db)
	type result struct {
		Presets                        []promptPreset
		Total, Enabled, Disabled, Page int
		Size                           int `json:"page_size"`
	}
	get := func(query string) result {
		t.Helper()
		var out result
		body := call(t, h, "GET", "/admin/presets"+query, "", nil, 200)
		if err := json.Unmarshal([]byte(body), &out); err != nil {
			t.Fatal(err)
		}
		if out.Presets == nil || out.Enabled+out.Disabled != out.Total {
			t.Fatalf("invalid response: %s", body)
		}
		return out
	}
	for _, tc := range []struct {
		query                     string
		page, size, total, length int
		first                     string
	}{
		{"", 1, 20, 46, 20, "1"},
		{"?page=2", 2, 20, 46, 20, "21"},
		{"?page=3&page_size=20", 3, 20, 46, 6, "41"},
		{"?sort=desc&page_size=10&page=2", 2, 10, 46, 10, "36"},
		{"?sort=asc&page_size=10&page=2", 2, 10, 46, 10, "11"},
		{"?sort=disabled&page=2&page_size=20", 2, 20, 46, 20, "42"},
		{"?sort=enabled&page=2&page_size=20", 2, 20, 46, 20, "41"},
		{"?q=warm+LIGHT&status=enabled&page=2&page_size=2", 2, 2, 3, 1, "45"},
		{"?q=风格4&status=disabled", 1, 20, 5, 5, "4"},
		{"?q=missing", 1, 20, 0, 0, ""},
		{"?page=9223372036854775807", 9223372036854775807, 20, 46, 0, ""},
		{"?page_size=100", 1, 100, 46, 46, "1"},
	} {
		got := get(tc.query)
		if got.Page != tc.page || got.Size != tc.size || got.Total != tc.total || len(got.Presets) != tc.length || (tc.length > 0 && got.Presets[0].ID != tc.first) {
			t.Fatalf("query %s: unexpected result %+v", tc.query, got)
		}
	}
	for _, q := range []string{"page=0", "page=-1", "page_size=0", "page_size=101", "page_size=bad", "sort=unknown", "status=other"} {
		call(t, h, "GET", "/admin/presets?"+q, "", nil, 400)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/admin/presets?page=2", nil))
	if w.Code != 401 {
		t.Fatalf("anonymous admin list returned %d", w.Code)
	}
	var public struct{ Data []promptPreset }
	if err := json.Unmarshal([]byte(call(t, h, "GET", "/presets", "", nil, 200)), &public); err != nil || len(public.Data) != 23 || public.Data[0].ID != "1" || public.Data[22].ID != "45" {
		t.Fatalf("unexpected public list: %v", public.Data)
	}
}
