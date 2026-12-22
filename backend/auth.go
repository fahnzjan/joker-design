package main

import (
	"context"
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

func respond(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(value)
}

func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	limit := int64(128 << 10)
	if r.URL.Path == "/admin/tokens" {
		// One authenticated save may include hundreds of explicit combinations across models.
		limit = 4 << 20
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	d.DisallowUnknownFields()
	if d.Decode(dst) != nil || d.Decode(&struct{}{}) != io.EOF {
		fail(w, 400, "请求格式有误。")
		return false
	}
	return true
}

func passwordHash(password, salt string) string {
	hash, err := pbkdf2.Key(sha256.New, password, []byte(salt), 600000, 32)
	if err != nil {
		panic(err)
	}
	return hex.EncodeToString(hash)
}

func validPassword(p string) bool       { return p != "" && len(p) <= 256 }
func validMemberPassword(p string) bool { return validPassword(p) && utf8.RuneCountInString(p) >= 10 }
func validName(name string) bool {
	return name != "" && utf8.RuneCountInString(name) <= 40 && !strings.ContainsAny(name, "\r\n\t")
}

func equal(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

func adminRoute(r *http.Request) bool {
	return r.URL.Path == "/admin" || strings.HasPrefix(r.URL.Path, "/admin/")
}

func sessionCookie(r *http.Request) *http.Cookie {
	c := &http.Cookie{Name: "mira_session", Path: "/api/mira", HttpOnly: true, SameSite: http.SameSiteStrictMode}
	if adminRoute(r) {
		c.Name = "mira_admin"
		c.Path = "/api/mira/admin"
	}
	return c
}

// Only a digest of the random cookie is stored on disk.
func sessionKey(token string) string {
	digest := sha256.Sum256([]byte(token))
	return hex.EncodeToString(digest[:])
}

func cookieID(r *http.Request) string {
	if c, err := r.Cookie(sessionCookie(r).Name); err == nil {
		return sessionKey(c.Value)
	}
	return ""
}

func (db *store) current(r *http.Request) (*user, error) {
	id := cookieID(r)
	if id == "" {
		return nil, nil
	}
	var u user
	err := db.pool.QueryRow(r.Context(), `SELECT u.id,u.name,u.admin FROM mira_sessions s JOIN mira_users u ON u.id=s.user_id
 WHERE s.digest=$1 AND s.staff=$2 AND s.staff=u.admin AND NOT u.disabled AND s.expires_at>now()`, id, adminRoute(r)).Scan(&u.ID, &u.Name, &u.Admin)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &u, err
}

func (db *store) required(admin bool, handler func(http.ResponseWriter, *http.Request, user)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, err := db.current(r)
		if dbFailed(w, err) {
			return
		}
		if u == nil {
			fail(w, 401, "请先登录。")
			return
		}
		if admin && !u.Admin {
			fail(w, 403, "仅管理员可操作。")
			return
		}
		handler(w, r, *u)
	}
}

func (db *store) status(w http.ResponseWriter, r *http.Request) {
	u, err := db.current(r)
	if dbFailed(w, err) {
		return
	}
	var setup bool
	if r.URL.Path == "/admin/session" && dbFailed(w, db.pool.QueryRow(r.Context(), "SELECT NOT EXISTS(SELECT FROM mira_users)").Scan(&setup)) {
		return
	}
	respond(w, map[string]any{"user": u, "setup": setup})
}

func logoutSession(ctx context.Context, tx pgx.Tx, r *http.Request) error {
	_, err := tx.Exec(ctx, "DELETE FROM mira_sessions WHERE (digest=$1 AND staff=$2) OR expires_at<=now()", cookieID(r), adminRoute(r))
	return err
}

func (db *store) logout(w http.ResponseWriter, r *http.Request) {
	err := pgx.BeginFunc(r.Context(), db.pool, func(tx pgx.Tx) error { return logoutSession(r.Context(), tx, r) })
	if dbFailed(w, err) {
		return
	}
	cookie := sessionCookie(r)
	cookie.MaxAge = -1
	http.SetCookie(w, cookie)
	respond(w, true)
}

func (db *store) limited(times *[]time.Time) bool {
	db.mu.Lock()
	defer db.mu.Unlock()
	now := time.Now()
	*times = slices.DeleteFunc(*times, func(t time.Time) bool { return now.Sub(t) > time.Minute })
	if len(*times) >= 15 {
		return true
	}
	*times = append(*times, now)
	return false
}

func insertAccount(ctx context.Context, tx pgx.Tx, a account) error {
	_, err := tx.Exec(ctx, `INSERT INTO mira_users(id,name,folded_name,sort_key,admin,disabled,salt,password_hash)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, a.ID, a.Name, folded(a.Name), sortKey(a.Name), a.Admin, a.Disabled, a.Salt, a.Hash)
	return err
}

func insertSession(ctx context.Context, tx pgx.Tx, digest string, s session) error {
	_, err := tx.Exec(ctx, `INSERT INTO mira_sessions(digest,user_id,staff,expires_at) VALUES($1,$2,$3,$4)`, digest, s.UID, s.Staff, s.Expires)
	return err
}

// Commit account changes and session rotation together before sending a cookie.
func (db *store) authenticate(w http.ResponseWriter, r *http.Request, verify func(pgx.Tx) (user, error)) bool {
	ctx := r.Context()
	id := randomID()
	var who user
	err := pgx.BeginFunc(ctx, db.pool, func(tx pgx.Tx) error {
		var err error
		who, err = verify(tx)
		if err != nil {
			return err
		}
		if err = logoutSession(ctx, tx, r); err != nil {
			return err
		}
		return insertSession(ctx, tx, sessionKey(id), session{Staff: who.Admin, UID: who.ID, Expires: time.Now().Add(24 * time.Hour)})
	})
	if dbFailed(w, err) {
		return false
	}
	cookie := sessionCookie(r)
	cookie.Value, cookie.MaxAge = id, 86400
	http.SetCookie(w, cookie)
	respond(w, who)
	return true
}

func (db *store) login(w http.ResponseWriter, r *http.Request) {
	var in struct{ Name, Password, Code string }
	if !decode(w, r, &in) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if !validName(in.Name) || !validPassword(in.Password) {
		fail(w, 400, "请输入有效用户名和密码，密码不能为空且不能超过 256 字节。")
		return
	}
	if db.limited(&db.attempts) {
		fail(w, 429, "尝试次数过多，请一分钟后再试。")
		return
	}
	ctx := r.Context()
	initialized := false
	ok := db.authenticate(w, r, func(tx pgx.Tx) (user, error) {
		var a account
		if db.setup != "" {
			if _, err := tx.Exec(ctx, startupLock); err != nil {
				return user{}, err
			}
			var empty bool
			if err := tx.QueryRow(ctx, "SELECT NOT EXISTS(SELECT FROM mira_users)").Scan(&empty); err != nil {
				return user{}, err
			}
			if empty {
				if !adminRoute(r) {
					return user{}, rejection{503, "账号服务暂未开放，请稍后再试。"}
				}
				if !equal(strings.TrimSpace(in.Code), db.setup) {
					return user{}, rejection{403, "初始化码不正确。"}
				}
				a = account{user: user{ID: randomID(), Name: in.Name, Admin: true}, Salt: randomID()}
				a.Hash = passwordHash(in.Password, a.Salt)
				initialized = true
				return a.user, insertAccount(ctx, tx, a)
			}
		}
		err := tx.QueryRow(ctx, `SELECT id,name,admin,disabled,salt,password_hash FROM mira_users WHERE folded_name=$1 FOR SHARE`, folded(in.Name)).Scan(&a.ID, &a.Name, &a.Admin, &a.Disabled, &a.Salt, &a.Hash)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return user{}, err
		}
		if !equal(passwordHash(in.Password, a.Salt), a.Hash) || a.Disabled || a.Admin != adminRoute(r) {
			return user{}, rejection{401, "账号或密码错误，或此账号无法在这里登录。"}
		}
		return a.user, nil
	})
	if ok {
		if initialized {
			os.Remove(filepath.Join(db.dir, "setup-code.txt"))
		}
		db.mu.Lock()
		if len(db.attempts) > 0 {
			db.attempts = db.attempts[:len(db.attempts)-1]
		}
		db.mu.Unlock()
	}
}

type userInput struct {
	ID, Name, Password string
	Disabled           bool
}

func (db *store) register(w http.ResponseWriter, r *http.Request) {
	var in struct{ Name, Password string }
	if !decode(w, r, &in) {
		return
	}
	var ready bool
	if dbFailed(w, db.pool.QueryRow(r.Context(), "SELECT EXISTS(SELECT FROM mira_users)").Scan(&ready)) {
		return
	}
	if !ready {
		fail(w, 503, "注册暂未开放，请稍后再试。")
		return
	}
	if db.limited(&db.registrations) {
		fail(w, 429, "注册请求过多，请稍后再试。")
		return
	}
	db.authenticate(w, r, func(tx pgx.Tx) (user, error) {
		return writeMember(r.Context(), tx, userInput{Name: in.Name, Password: in.Password})
	})
}

func (db *store) saveUser(w http.ResponseWriter, r *http.Request, admin user) {
	var in userInput
	if !decode(w, r, &in) {
		return
	}
	var u user
	err := pgx.BeginFunc(r.Context(), db.pool, func(tx pgx.Tx) error {
		var err error
		u, err = writeMember(r.Context(), tx, in)
		return err
	})
	if !dbFailed(w, err) {
		respond(w, u)
	}
}

func writeMember(ctx context.Context, tx pgx.Tx, in userInput) (user, error) {
	in.Name = strings.TrimSpace(in.Name)
	if !validName(in.Name) || ((in.ID == "" || in.Password != "") && !validMemberPassword(in.Password)) {
		return user{}, rejection{400, "用户名限 1–40 字，密码至少 10 位。"}
	}
	a := account{user: user{ID: in.ID, Name: in.Name, Disabled: in.Disabled}}
	if in.Password != "" {
		a.Salt = randomID()
		a.Hash = passwordHash(in.Password, a.Salt)
	}
	if in.ID == "" {
		a.ID = randomID()
		return a.user, insertAccount(ctx, tx, a)
	}
	tag, err := tx.Exec(ctx, `UPDATE mira_users SET name=$2,folded_name=$3,sort_key=$4,disabled=$5,
 salt=coalesce(nullif($6,''),salt),password_hash=coalesce(nullif($7,''),password_hash)
 WHERE id=$1 AND NOT admin`, in.ID, in.Name, folded(in.Name), sortKey(in.Name), in.Disabled, a.Salt, a.Hash)
	if err != nil {
		return user{}, err
	}
	if tag.RowsAffected() == 0 {
		return user{}, rejection{400, "只能管理普通用户。"}
	}
	if in.Disabled || in.Password != "" {
		_, err = tx.Exec(ctx, "DELETE FROM mira_sessions WHERE user_id=$1", in.ID)
	}
	return a.user, err
}
