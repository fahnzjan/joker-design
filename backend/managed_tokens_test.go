package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestStartupDoesNotProvisionTokens(t *testing.T) {
	db := testStore(t, t.TempDir())
	db = reopenStore(t, db)
	var count int
	must(t, db.pool.QueryRow(t.Context(), "SELECT count(*) FROM mira_tokens").Scan(&count))
	if count != 0 {
		t.Fatal("startup created a token")
	}
}

func TestManageLegacyChannelWithoutLosingModels(t *testing.T) {
	db := fixtureStore(t)
	seed(t, db, func(tx pgx.Tx) {
		must(t, insertToken(t.Context(), tx, credential{tokenInfo: tokenInfo{ID: "default", Name: "Legacy", Models: []model{fixtureModel()}}}, 2))
	})
	db = reopenStore(t, db)
	h := newServiceWithTransport(config{}, db, mockTransport(func(http.ResponseWriter, *http.Request) { t.Fatal("unexpected upstream request") }))
	list := func() []rankedToken {
		t.Helper()
		var out struct{ Tokens []rankedToken }
		must(t, json.Unmarshal([]byte(call(t, h, "GET", "/admin/tokens", "", nil, 200)), &out))
		if len(out.Tokens) != 2 || out.Tokens[0].ID != "fixture-channel" || out.Tokens[1].ID != "default" || out.Tokens[1].Priority != 2 {
			t.Fatal("channel order changed")
		}
		return out.Tokens
	}
	before := list()
	if !before[1].NeedsKey || !before[1].Disabled || len(catalog(enabled(t, db))) != 1 {
		t.Fatal("unconfigured channel was available")
	}
	call(t, h, "POST", "/admin/discover", "application/json", strings.NewReader(`{"id":"default"}`), 400)
	// An older client may omit the profile when filling in the credential.
	save := func(value string, status int) {
		t.Helper()
		payload, err := json.Marshal(credential{tokenInfo: tokenInfo{ID: "default", Name: "Legacy", Models: []model{{ID: fixtureModel().ID}}}, Key: value})
		must(t, err)
		req := httptest.NewRequest("POST", "/admin/tokens", bytes.NewReader(payload))
		req.AddCookie(&http.Cookie{Name: "mira_admin", Value: "mira_admin"})
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("save status %d, want %d", w.Code, status)
		}
		if value != "" && strings.Contains(w.Body.String(), value) {
			t.Fatal("credential returned to client")
		}
	}
	save("", 400)
	save(mockKey, 409)
	save(randomID(), 200)
	save("", 200)
	after := list()
	if after[1].NeedsKey || after[1].Disabled || len(catalog(enabled(t, reopenStore(t, db)))) != 2 {
		t.Fatal("managed channel not enabled")
	}
	if !reflect.DeepEqual(before[0], after[0]) || !reflect.DeepEqual(before[1].Models, after[1].Models) {
		t.Fatal("lost model settings or changed the other channel")
	}
}
