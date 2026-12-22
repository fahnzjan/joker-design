package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestTokenReuseWithoutReentry(t *testing.T) {
	db := testStore(t, t.TempDir())
	seedModels(t, db, fixtureModel())
	seed(t, db, func(tx pgx.Tx) {
		must(t, insertToken(t.Context(), tx, credential{tokenInfo: tokenInfo{ID: "empty", Name: "Retired", Disabled: true, Models: []model{fixtureModel()}}}, 2))
	})
	save := func(id string, disabled bool, want int) {
		t.Helper()
		payload, err := json.Marshal(tokenInfo{ID: id, Name: "Edited " + id, Disabled: disabled, Models: []model{{ID: fixtureModel().ID}}})
		must(t, err)
		w := httptest.NewRecorder()
		db.saveToken(w, httptest.NewRequest("POST", "/admin/tokens", strings.NewReader(string(payload))), user{})
		if w.Code != want {
			t.Fatalf("save status %d, expected %d", w.Code, want)
		}
		if want == 200 {
			var info tokenInfo
			must(t, json.Unmarshal(w.Body.Bytes(), &info))
			if info.NeedsKey != (id == "empty") || info.Disabled != disabled || len(info.Models) != 1 || !info.Models[0].configured() || strings.Contains(w.Body.String(), `"key":`) {
				t.Fatal("lost configuration or invalid credential state")
			}
		}
	}
	save("empty", true, 200)
	save("empty", false, 400)
	save("", true, 400)
	save("fixture-channel", true, 200)
	save("fixture-channel", false, 200)
	calls := 0
	s := service{db: db, cfg: config{BaseURL: "https://example.invalid/v1"}, client: &http.Client{Transport: videoTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Method != "GET" || r.URL.Path != "/v1/models" || r.Header.Get("Authorization") == "" {
			t.Fatal("stored credential not reused")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"data":[]}`))}, nil
	})}}
	for id, want := range map[string]int{"empty": 400, "fixture-channel": 200} {
		w := httptest.NewRecorder()
		s.discover(w, httptest.NewRequest("POST", "/admin/discover?configure=1", strings.NewReader(`{"id":"`+id+`"}`)), user{})
		if w.Code != want {
			t.Fatalf("discover status %d", w.Code)
		}
	}
	if calls != 1 {
		t.Fatal("unexpected number of discovery requests")
	}
}

func TestRefreshSavedTokenResponseBody(t *testing.T) {
	db := fixtureStore(t)
	upstream := `{"data":[{"id":"test-image","supported_endpoint_types":["image-generation"]}]}`
	h := newServiceWithTransport(config{BaseURL: "https://example.invalid/v1"}, db, mockTransport(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/v1/models" || r.Header.Get("Authorization") != "Bearer "+mockKey {
			t.Fatal("wrong model request")
		}
		io.WriteString(w, upstream)
	}))
	refresh := func(status int) string {
		return call(t, h, "POST", "/admin/discover?inventory=1&configure=1", "application/json", strings.NewReader(`{"id":"fixture-channel"}`), status)
	}
	var rows []inventoryItem
	must(t, json.Unmarshal([]byte(refresh(200)), &rows))
	if len(rows) != 1 || rows[0].ID != "test-image" || len(rows[0].Info.Types) != 1 {
		t.Fatal("incomplete model list")
	}
	upstream = `{"data":[]}`
	if strings.TrimSpace(refresh(200)) != "[]" {
		t.Fatal("expected an explicit empty array")
	}
	upstream = ""
	if !strings.Contains(refresh(502), `"error"`) {
		t.Fatal("missing JSON error")
	}
}
