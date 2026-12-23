package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

type user struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Admin    bool   `json:"admin"`
	Disabled bool   `json:"disabled"`
}

type account struct {
	user
	Salt string
	Hash string
}

type model struct {
	gatewayChannel string     // request-local protocol selection only
	Disabled       *bool      `json:"disabled,omitempty"` // omitted by older admin clients
	VideoProfile   *videoSpec `json:"video_profile,omitempty"`
	VideoRoute     string     `json:"video_route,omitempty"`
	Profile        *profile   `json:"profile,omitempty"`
	ID             string     `json:"id"`
	Routes         []string   `json:"supported_endpoint_types,omitempty"`
}

func (m model) isDisabled() bool { return m.Disabled != nil && *m.Disabled }

func (m model) canGenerate() bool {
	return slices.Contains(m.Routes, "image-generation") || slices.Contains(m.Routes, "openai-image")
}

func (m model) canEdit() bool {
	return slices.Contains(m.Routes, "image-edit") || slices.Contains(m.Routes, "openai-image")
}

type tokenInfo struct {
	NeedsKey bool    `json:"needs_key,omitempty"`
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Disabled bool    `json:"disabled"`
	Models   []model `json:"models"`
}

type credential struct {
	tokenInfo
	Key string `json:"key,omitempty"`
}

type state struct {
	Users    []account          `json:"users"`
	Tokens   []credential       `json:"tokens"`
	Sessions map[string]session `json:"sessions,omitempty"`
}

type session struct {
	Staff   bool      `json:"staff"`
	UID     string    `json:"uid"`
	Expires time.Time `json:"expires"`
}

type store struct {
	mirror                  *mediaMirror
	pool                    *pgxpool.Pool
	dir, setup              string
	mu                      sync.Mutex // per-process rate limits only
	attempts, registrations []time.Time
}

type rejection struct {
	status int
	msg    string
}

func (e rejection) Error() string { return e.msg }

func dbFailed(w http.ResponseWriter, err error) bool {
	if err == nil {
		return false
	}
	var e rejection
	var pg *pgconn.PgError
	switch {
	case errors.As(err, &e):
		fail(w, e.status, e.msg)
	case errors.As(err, &pg) && pg.Code == "23505":
		fail(w, 409, "名称或记录已存在。")
	default:
		fail(w, 503, "数据库暂时不可用，请稍后再试。")
	}
	return true
}

type reader interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

func queryList[T any](ctx context.Context, q reader, sql string, args ...any) ([]T, error) {
	rows, err := q.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[T])
}

func (db *store) snapshot(w http.ResponseWriter, r *http.Request, fn func(pgx.Tx) (any, error)) {
	var result any
	err := pgx.BeginTxFunc(r.Context(), db.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		var err error
		result, err = fn(tx)
		return err
	})
	if !dbFailed(w, err) {
		respond(w, result)
	}
}

// Stable Unicode case keys with the same equivalence classes as strings.EqualFold.
func folded(name string) string {
	return strings.Map(func(r rune) rune {
		for {
			next := unicode.SimpleFold(r)
			if next <= r {
				return next
			}
			r = next
		}
	}, name)
}

func sortKey(name string) []byte {
	c := collate.New(language.SimplifiedChinese, collate.Loose, collate.Numeric)
	var b collate.Buffer
	return c.KeyFromString(&b, name)
}

func randomID() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func openStore(ctx context.Context, pool *pgxpool.Pool, dir string) (*store, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	db := &store{pool: pool, dir: dir}
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, startupLock); err != nil {
			return err
		}
		var imported, hasUsers bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM mira_imports WHERE source='legacy-json'),EXISTS(SELECT FROM mira_users)`).Scan(&imported, &hasUsers); err != nil {
			return err
		}
		if !imported {
			exists, err := hasLegacyFiles(dir)
			if err != nil {
				return err
			}
			if exists {
				return errors.New("检测到旧版数据，请停写并备份后执行 go run . import-json")
			}
		}
		if _, err := tx.Exec(ctx, "DELETE FROM mira_sessions WHERE expires_at<=now()"); err != nil {
			return err
		}
		if !hasUsers {
			name := filepath.Join(dir, "setup-code.txt")
			b, err := os.ReadFile(name)
			if os.IsNotExist(err) {
				db.setup = randomID()
				if err = os.WriteFile(name, []byte(db.setup), 0600); err != nil {
					return err
				}
			} else if err != nil {
				return err
			} else {
				db.setup = string(b)
			}
			if len(db.setup) != 48 {
				return errors.New("invalid setup code file")
			}
		}

		return nil
	})
	return db, err
}

func writeFile(path string, write func(io.Writer) error) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".snapshot-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = write(f); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

const modelListSQL = `coalesce((SELECT jsonb_agg(m.definition ORDER BY m.position) FROM mira_models m WHERE m.token_id=t.id),'[]'::jsonb)`

// A channel without a stored credential retains its models for admin editing only.
const disabledSQL = `(t.disabled OR t.secret='')`

func (db *store) enabled(ctx context.Context) ([]credential, error) {
	return db.channels(ctx, true)
}

func (db *store) channels(ctx context.Context, withCredential bool) ([]credential, error) {
	secretColumn := "''::text"
	if withCredential {
		secretColumn = "t.secret"
	}
	rows, err := db.pool.Query(ctx, `SELECT t.id,t.name,`+secretColumn+","+modelListSQL+` FROM mira_tokens t WHERE NOT `+disabledSQL+` ORDER BY priority`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (credential, error) {
		var t credential
		err := row.Scan(&t.ID, &t.Name, &t.Key, &t.Models)
		return t, err
	})
}

func saveModels(ctx context.Context, tx pgx.Tx, t tokenInfo) error {
	if _, err := tx.Exec(ctx, "DELETE FROM mira_models WHERE token_id=$1", t.ID); err != nil {
		return err
	}
	for i, m := range t.Models {
		online := !m.isDisabled() && (m.configured() || m.videoEnabled())
		if _, err := tx.Exec(ctx, `INSERT INTO mira_models(token_id,model_id,position,definition,configured) VALUES ($1,$2,$3,$4,$5)`, t.ID, m.ID, i, m, online); err != nil {
			return err
		}
	}
	return nil
}

func insertToken(ctx context.Context, tx pgx.Tx, t credential, priority int) error {
	_, err := tx.Exec(ctx, `INSERT INTO mira_tokens(id,priority,name,folded_name,sort_key,disabled,secret) VALUES($1,$2,$3,$4,$5,$6,$7)`, t.ID, priority, t.Name, folded(t.Name), sortKey(t.Name), t.Disabled, t.Key)
	if err != nil {
		return err
	}
	return saveModels(ctx, tx, t.tokenInfo)
}
