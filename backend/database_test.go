package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"mira/backend/internal/database"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Never point the tests at MIRA_DATABASE_URL. Use a private socket by default,
// or a separate test server with an isolated, disposable schema per test.
var testURL = sync.OnceValues(func() (string, error) {
	if url := os.Getenv("MIRA_TEST_DATABASE_URL"); url != "" {
		return url, nil
	}
	dir, err := os.MkdirTemp("/tmp", "mira-test-")
	if err != nil {
		return "", err
	}
	data := filepath.Join(dir, "db")
	stopTestDB = func() { os.RemoveAll(dir) }
	if out, err := exec.Command("initdb", "-D", data, "-E", "UTF8", "--locale=C", "--auth-host=reject", "--auth-local=trust", "--no-sync").CombinedOutput(); err != nil {
		return "", fmt.Errorf("initdb: %w %s (or set MIRA_TEST_DATABASE_URL)", err, out)
	}
	if out, err := exec.Command("pg_ctl", "-D", data, "-l", filepath.Join(dir, "log"), "-o", "-k "+dir+" -h '' -F", "-w", "start").CombinedOutput(); err != nil {
		return "", fmt.Errorf("pg_ctl: %w %s", err, out)
	}
	stopTestDB = func() {
		if exec.Command("pg_ctl", "-D", data, "-m", "fast", "-w", "stop").Run() == nil {
			os.RemoveAll(dir)
		}
	}
	return "host=" + dir + " dbname=postgres", nil
})
var stopTestDB func()

func TestMain(m *testing.M) {
	code := m.Run()
	if stopTestDB != nil {
		stopTestDB()
	}
	os.Exit(code)
}

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url, err := testURL()
	must(t, err)
	ctx := t.Context()
	admin, err := database.Open(ctx, url)
	must(t, err)
	t.Cleanup(admin.Close)
	schema := "test_" + randomID()
	_, err = admin.Exec(ctx, "CREATE SCHEMA "+schema)
	must(t, err)
	t.Cleanup(func() {
		_, err := admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
		if err != nil {
			t.Error(err)
		}
	})
	cfg := admin.Config()
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	must(t, err)
	t.Cleanup(pool.Close)
	must(t, database.Migrate(ctx, pool))
	return pool
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func testStore(t *testing.T, dir string) *store {
	t.Helper()
	db, err := openStore(t.Context(), testPool(t), dir)
	must(t, err)
	return db
}

func reopenStore(t *testing.T, db *store) *store {
	t.Helper()
	next, err := openStore(t.Context(), db.pool, db.dir)
	must(t, err)
	return next
}

func enabled(t *testing.T, db *store) []credential {
	t.Helper()
	result, err := db.enabled(t.Context())
	must(t, err)
	return result
}

func seed(t *testing.T, db *store, fn func(pgx.Tx)) {
	t.Helper()
	tx, err := db.pool.Begin(t.Context())
	must(t, err)
	defer tx.Rollback(context.Background())
	fn(tx)
	must(t, tx.Commit(t.Context()))
}

func seedModels(t *testing.T, db *store, models ...model) {
	t.Helper()
	seed(t, db, func(tx pgx.Tx) {
		must(t, insertToken(t.Context(), tx, credential{tokenInfo: tokenInfo{ID: "fixture-channel", Name: "Fixture", Models: models}, Key: mockKey}, 1))
	})
}

func fixtureStore(t *testing.T) *store {
	t.Helper()
	db := testStore(t, t.TempDir())
	seedModels(t, db, fixtureModel())
	seed(t, db, func(tx pgx.Tx) {
		for _, u := range []user{{ID: "u1", Name: "alice"}, {ID: "a1", Name: "root", Admin: true}} {
			must(t, insertAccount(t.Context(), tx, account{user: u}))
			cookie := "mira_session"
			if u.Admin {
				cookie = "mira_admin"
			}
			must(t, insertSession(t.Context(), tx, sessionKey(cookie), session{UID: u.ID, Staff: u.Admin, Expires: time.Now().Add(time.Hour)}))
		}
	})
	return db
}
