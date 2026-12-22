package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

// Exercise the real save endpoint and PostgreSQL storage using only a temporary store.
func TestProfileMigrationAndSave(t *testing.T) {
	db := testStore(t, t.TempDir())
	reopen := func() *store { return reopenStore(t, db) }
	seedModels(t, db, model{ID: "old"}, model{ID: "other"})
	db = reopen()
	if len(enabled(t, db)[0].Models) != 2 || len(catalog(enabled(t, db))) != 0 {
		t.Fatal("legacy models should remain pending")
	}
	save := func(body string, status int) {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, "/admin/tokens", strings.NewReader(body))
		w := httptest.NewRecorder()
		db.saveToken(w, r, user{Admin: true})
		if w.Code != status || strings.Contains(w.Body.String(), mockKey) {
			t.Fatalf("unexpected admin response, status %d", w.Code)
		}
	}
	const legacy = `{"id":"fixture-channel","name":"channel","models":[{"id":"old"},{"id":"other"}]}`
	const configured = `{"id":"fixture-channel","name":"channel","models":[{"id":"old","profile":{"provider":"A","rules":[{"kind":"generation","tier":"sample","ratio":"1:1","size":"8192x8192"},{"kind":"edit-json","quality_label":"fine","quality":"detail","resolution":"large","size":"3:2","ratio":"3:2"}]}},{"id":"other"}]}`
	save(configured, 200)
	db = reopen()
	items := catalog(enabled(t, db))
	if len(items) != 1 || items[0].Provider != "A" || len(items[0].Options) != 2 || items[0].Options[0].Pixels != "8192x8192" || !items[0].Options[1].Edit {
		t.Fatal("lost mapping after reload")
	}
	serialized, _ := json.Marshal(items)
	if strings.Contains(string(serialized), "detail") || strings.Contains(string(serialized), "large") {
		t.Fatal("private mapping leaked")
	}
	save(strings.Replace(configured, "8192x8192", "8192x4096", 1), 400)
	save(legacy, 200)
	db = reopen()
	if !reflect.DeepEqual(items, catalog(enabled(t, db))) || len(enabled(t, db)[0].Models) != 2 {
		t.Fatal("older client or failed save discarded mappings")
	}
	save(`{"id":"fixture-channel","name":"channel","models":[{"id":"old","profile":{"provider":"A","rules":[]}},{"id":"other"}]}`, 200)
	if len(catalog(enabled(t, reopen()))) != 0 {
		t.Fatal("explicit removal failed")
	}
}
