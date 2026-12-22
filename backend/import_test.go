package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"mira/backend/internal/database"
)

func TestLegacyImport(t *testing.T) {
	ctx := t.Context()
	pool := testPool(t)
	dir := t.TempDir()
	must(t, database.Migrate(ctx, pool))
	write := func(name string, v any) {
		t.Helper()
		data, err := json.Marshal(v)
		must(t, err)
		path := filepath.Join(dir, name)
		must(t, os.MkdirAll(filepath.Dir(path), 0700))
		must(t, os.WriteFile(path, data, 0600))
	}
	write("state.json", state{
		Users:  []account{{user: user{ID: "a", Name: "Owner", Admin: true}, Salt: "salt", Hash: "hash"}, {user: user{ID: "b", Name: "Member"}, Salt: "salt", Hash: "hash"}},
		Tokens: []credential{{tokenInfo: tokenInfo{ID: "extra", Name: "Extra", Models: []model{fixtureModel()}}, Key: "extra-key"}, {tokenInfo: tokenInfo{ID: "default", Name: "Primary", Models: []model{{ID: "pending"}}}}},
		Sessions: map[string]session{
			sessionKey("mira_admin"): {UID: "a", Staff: true, Expires: time.Now().Add(time.Hour)},
			sessionKey("expired"):    {UID: "b", Expires: time.Now().Add(-time.Hour)},
		},
	})
	write("presets.json", []promptPreset{{ID: "p", Name: "预设", Prompt: "abc"}})
	write("generations.json", []generationRecord{{ID: "new", Status: "completed", Usage: &tokenUsage{TotalTokens: 9}}, {ID: "old", Status: "failed"}})
	const path = "workspaces/b/workspace.json"
	write(path, workspaceSnapshot{Revision: 7, Workspace: json.RawMessage(`{}`)})
	if _, err := openStore(ctx, pool, dir); err == nil {
		t.Fatal("started on unmigrated data")
	}
	if err := importJSON(ctx, pool, dir); err == nil {
		t.Fatal("accepted invalid workspace")
	}
	var n int
	must(t, pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM mira_users)+(SELECT count(*) FROM mira_tokens)+(SELECT count(*) FROM mira_presets)+(SELECT count(*) FROM mira_generations)+(SELECT count(*) FROM mira_imports)`).Scan(&n))
	if n != 0 {
		t.Fatal("partial import after failure")
	}
	write(path, workspaceSnapshot{Revision: 7, Workspace: json.RawMessage(`{"items":[],"history":[],"favorites":["p"]}`)})
	must(t, importJSON(ctx, pool, dir))
	if err := importJSON(ctx, pool, dir); err == nil {
		t.Fatal("duplicate import")
	}
	db, err := openStore(ctx, pool, dir)
	must(t, err)
	tokens := enabled(t, db)
	if len(tokens) != 1 || tokens[0].ID != "extra" || len(catalog(tokens)) != 1 {
		t.Fatal("lost token order or mapping")
	}
	must(t, pool.QueryRow(ctx, "SELECT count(*) FROM mira_sessions").Scan(&n))
	if n != 1 {
		t.Fatal("expired session imported")
	}
	must(t, pool.QueryRow(ctx, "SELECT revision FROM mira_workspaces WHERE user_id='b' AND document->'favorites'->>0='p'").Scan(&n))
	if n != 7 {
		t.Fatal("lost workspace revision")
	}
	var result struct {
		Records []generationRecord
		Stats   generationStats
	}
	must(t, json.Unmarshal([]byte(call(t, newService(config{}, db), "GET", "/admin/generations", "", nil, 200)), &result))
	if len(result.Records) != 2 || result.Records[0].ID != "new" || result.Stats.TotalToks != 9 {
		t.Fatal("lost generation order or usage")
	}
	ids, err := queryList[string](ctx, pool, "SELECT id FROM mira_presets")
	must(t, err)
	if !slices.Equal(ids, []string{"p"}) {
		t.Fatal("missing presets")
	}
	for _, file := range []string{"state.json", "presets.json", "generations.json", path} {
		_, err := os.Stat(filepath.Join(dir, file))
		must(t, err)
	}
}

func TestImportRefusesNonEmptyTarget(t *testing.T) {
	db := testStore(t, t.TempDir())
	seedModels(t, db, fixtureModel())
	must(t, os.WriteFile(filepath.Join(db.dir, "state.json"), []byte(`{"users":[],"tokens":[]}`), 0600))
	if err := importJSON(t.Context(), db.pool, db.dir); err == nil {
		t.Fatal("imported over existing database")
	}
}
