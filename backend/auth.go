package main

import (
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

func respond(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(value)
}
func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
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

// Caller holds db.mu. Renaming a cookie must not move a session between sites.
func (db *store) cookieID(r *http.Request) string {
	if c, err := r.Cookie(sessionCookie(r).Name); err == nil {
		if sess, ok := db.sessions[c.Value]; ok && sess.staff == adminRoute(r) {
			return c.Value
		}
	}
	return ""
}
func (db *store) current(r *http.Request) *user {
	db.mu.Lock()
	defer db.mu.Unlock()
	id := db.cookieID(r)
	sess, ok := db.sessions[id]
	if ok && time.Now().Before(sess.expires) {
		for _, entry := range db.Users {
			if entry.ID == sess.uid && entry.Admin == sess.staff && !entry.Disabled {
				return &entry.user
			}
		}
	}
	delete(db.sessions, id)
	return nil
}
func (db *store) required(admin bool, handler func(http.ResponseWriter, *http.Request, user)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u := db.current(r)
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
	u := db.current(r)
	db.mu.Lock()
	setup := r.URL.Path == "/admin/session" && len(db.Users) == 0
	db.mu.Unlock()
	respond(w, map[string]any{"user": u, "setup": setup})
}
func (db *store) logout(w http.ResponseWriter, r *http.Request) {
	db.mu.Lock()
	delete(db.sessions, db.cookieID(r))
	db.mu.Unlock()
	cookie := sessionCookie(r)
	cookie.MaxAge = -1
	http.SetCookie(w, cookie)
	respond(w, true)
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
	db.mu.Lock()
	defer db.mu.Unlock()
	now := time.Now()
	db.attempts = slices.DeleteFunc(db.attempts, func(t time.Time) bool { return now.Sub(t) > time.Minute })
	if len(db.attempts) >= 15 {
		fail(w, 429, "尝试次数过多，请一分钟后再试。")
		return
	}
	db.attempts = append(db.attempts, now)
	var who user
	if len(db.Users) == 0 {
		if !adminRoute(r) {
			fail(w, 503, "账号服务暂未开放，请稍后再试。")
			return
		}
		if db.setup == "" || !equal(strings.TrimSpace(in.Code), db.setup) {
			fail(w, 403, "初始化码不正确。")
			return
		}
		who = user{ID: randomID(), Name: in.Name, Admin: true}
		salt := randomID()
		next := db.state
		next.Users = []account{{user: who, Salt: salt, Hash: passwordHash(in.Password, salt)}}
		if db.save(next) != nil {
			fail(w, 500, "初始化保存失败。")
			return
		}
		db.setup = ""
		os.Remove(filepath.Join(db.dir, "setup-code.txt"))
	} else {
		var a account
		for _, entry := range db.Users {
			if strings.EqualFold(entry.Name, in.Name) {
				a = entry
				break
			}
		}
		if !equal(passwordHash(in.Password, a.Salt), a.Hash) || a.Disabled || a.Admin != adminRoute(r) {
			fail(w, 401, "账号或密码错误，或此账号无法在这里登录。")
			return
		}
		who = a.user
	}
	db.attempts = db.attempts[:len(db.attempts)-1]
	db.startSession(w, r, who)
}

// Called with db.mu held after a successful login or registration.
func (db *store) startSession(w http.ResponseWriter, r *http.Request, who user) {
	now := time.Now()
	for id, s := range db.sessions {
		if now.After(s.expires) {
			delete(db.sessions, id)
		}
	}
	delete(db.sessions, db.cookieID(r))
	id := randomID()
	db.sessions[id] = session{staff: who.Admin, uid: who.ID, expires: now.Add(24 * time.Hour)}
	cookie := sessionCookie(r)
	cookie.Value, cookie.MaxAge = id, 86400
	http.SetCookie(w, cookie)
	respond(w, who)
}

type userInput struct {
	ID, Name, Password string
	Disabled           bool
}

func (db *store) register(w http.ResponseWriter, r *http.Request) {
	// Never accept a role, existing account ID or activation state from a visitor.
	var in struct{ Name, Password string }
	if !decode(w, r, &in) {
		return
	}
	db.mu.Lock()
	defer db.mu.Unlock()
	if len(db.Users) == 0 {
		fail(w, 503, "注册暂未开放，请稍后再试。")
		return
	}
	now := time.Now()
	db.registrations = slices.DeleteFunc(db.registrations, func(t time.Time) bool { return now.Sub(t) > time.Minute })
	if len(db.registrations) >= 15 {
		fail(w, 429, "注册请求过多，请稍后再试。")
		return
	}
	db.registrations = append(db.registrations, now)
	db.writeMember(w, userInput{Name: in.Name, Password: in.Password}, func(u user) { db.startSession(w, r, u) })
}

func (db *store) saveUser(w http.ResponseWriter, r *http.Request, admin user) {
	var in userInput
	if !decode(w, r, &in) {
		return
	}
	db.mu.Lock()
	defer db.mu.Unlock()
	db.writeMember(w, in, func(u user) { respond(w, u) })
}

// Caller holds db.mu. Both entry points enforce the same uniqueness and password rules.
func (db *store) writeMember(w http.ResponseWriter, in userInput, done func(user)) {
	in.Name = strings.TrimSpace(in.Name)
	if !validName(in.Name) || ((in.ID == "" || in.Password != "") && !validMemberPassword(in.Password)) {
		fail(w, 400, "用户名限 1–40 字，密码至少 10 位。")
		return
	}

	next := db.state
	next.Users = slices.Clone(db.Users)
	i := -1
	for j, u := range next.Users {
		if u.ID == in.ID {
			i = j
		} else if strings.EqualFold(u.Name, in.Name) {
			fail(w, 409, "用户名已存在。")
			return
		}
	}
	if in.ID == "" {
		i = len(next.Users)
		next.Users = append(next.Users, account{user: user{ID: randomID()}})
	} else if i < 0 || next.Users[i].Admin {
		fail(w, 400, "只能管理普通用户。")
		return
	}
	u := &next.Users[i]
	u.Name = in.Name
	u.Disabled = in.Disabled
	if in.Password != "" {
		u.Salt = randomID()
		u.Hash = passwordHash(in.Password, u.Salt)
	}
	if db.save(next) != nil {
		fail(w, 500, "保存用户失败。")
		return
	}
	if in.Disabled || in.Password != "" {
		for id, s := range db.sessions {
			if s.uid == u.ID {
				delete(db.sessions, id)
			}
		}
	}
	done(u.user)
}
