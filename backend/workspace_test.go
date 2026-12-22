package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEmptyBoardValidation(t *testing.T) {
	for _, tc := range []struct {
		board string
		valid bool
	}{
		{`{"active":0,"next":3,"nodes":[]}`, true},
		{`{"active":1,"next":3,"nodes":[]}`, false},
		{`{"active":0,"next":0,"nodes":[]}`, false},
		{`{"active":0,"next":3,"nodes":null}`, false},
		{`{"active":0,"next":3,"nodes":[{"id":1,"results":[]}]}`, false},
	} {
		doc := fmt.Sprintf(`{"items":[{"id":"b","board":%s}],"currentId":"b","history":[],"favorites":[]}`, tc.board)
		if validWorkspace("", json.RawMessage(doc)) != tc.valid {
			t.Errorf("unexpected validation result for %s", tc.board)
		}
	}
}

func TestWorkspaceAndSessionRestart(t *testing.T) {
	dir := t.TempDir()
	pool := testPool(t)
	var db *store
	var h http.Handler
	restart := func() {
		t.Helper()
		var err error
		db, err = openStore(t.Context(), pool, dir)
		if err != nil {
			t.Fatal(err)
		}
		h = newService(config{}, db)
	}
	restart()
	request := func(cookie, uid, path, body string, code int) *httptest.ResponseRecorder {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if cookie != "" {
			r.AddCookie(&http.Cookie{Name: sessionCookie(r).Name, Value: cookie})
		}
		r.Header.Set("X-Mira-User", uid)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s response %d, want %d: %s", path, w.Code, code, w.Body)
		}
		return w
	}
	owner := request("", "", "/admin/login", `{"name":"admin","password":"test","code":"`+db.setup+`"}`, 200).Result().Cookies()[0].Value
	register := func(name string) (string, string) {
		w := request("", "", "/register", `{"name":"`+name+`","password":"test-password"}`, 200)
		var u user
		if err := json.Unmarshal(w.Body.Bytes(), &u); err != nil {
			t.Fatal(err)
		}
		return w.Result().Cookies()[0].Value, u.ID
	}
	member, uid := register("alice")
	other, uid2 := register("bob")
	var matches int
	must(t, pool.QueryRow(t.Context(), "SELECT count(*) FROM mira_sessions WHERE digest IN ($1,$2,$3)", sessionKey(member), sessionKey(owner), sessionKey(other)).Scan(&matches))
	if matches != 3 {
		t.Fatal("expected only hashed session cookies in database")
	}
	request("", uid, "/workspace", "", 401)
	request(owner, uid, "/workspace", "", 401)
	request(other, uid, "/workspace", "", 403)
	request(member, uid, "/workspace/assets", "plain text", 400)
	png := "\x89PNG\r\n\x1a\nimage"
	var asset struct{ Src string }
	if err := json.Unmarshal(request(member, uid, "/workspace/assets", png, 200).Body.Bytes(), &asset); err != nil {
		t.Fatal(err)
	}
	path := strings.TrimPrefix(asset.Src, "/api/mira")
	doc := fmt.Sprintf(`{"revision":0,"workspace":{"items":[{"id":"b","title":"画布","board":{"active":1,"next":2,"nodes":[{"id":1,"x":9.5,"y":14,"draft":{"ratio":"1:1","prompt":"hello","reference":%q},"results":["image"]}]}}],"currentId":"b","history":[{"id":"image","src":%q}],"favorites":["image"]}}`, asset.Src, asset.Src)
	request(member, uid, "/workspace", doc, 200)
	request(member, uid, "/workspace", doc, 409)
	for _, rev := range []string{"0", "1"} {
		r := httptest.NewRequest("GET", "/workspace", nil)
		r.AddCookie(&http.Cookie{Name: sessionCookie(r).Name, Value: member})
		r.Header.Set("X-Mira-User", uid)
		r.Header.Set("X-Mira-Revision", rev)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"revision":1`) || strings.Contains(w.Body.String(), "hello") != (rev == "0") {
			t.Fatal("wrong workspace snapshot for revision", rev)
		}
	}
	request(other, uid, "/workspace", doc, 403)
	request(other, uid2, "/workspace", doc, 400)
	request(member, uid, "/workspace", `{"revision":1,"workspace":{}}`, 400)
	restart()
	request(owner, "", "/admin", "", 200)
	request(member, "", "/admin", "", 401)
	w := request(member, uid, "/workspace", "", 200)
	if !strings.Contains(w.Body.String(), `"revision":1`) || !strings.Contains(w.Body.String(), "hello") {
		t.Fatal("workspace not recovered")
	}
	if strings.Contains(request(other, uid2, "/workspace", "", 200).Body.String(), "hello") {
		t.Fatal("workspace leaked")
	}
	request(other, uid2, path, "", 404)
	if got := request(member, uid, path, "", 200); got.Body.String() != png || got.Header().Get("Content-Type") != "image/png" {
		t.Fatal("asset not recovered")
	}
	request(member, uid, "/workspace", `{"revision":1,"workspace":{"currentId":"","items":[],"history":[],"favorites":[]}}`, 200)
	request(member, uid, "/logout", "{}", 200)
	request(owner, "", "/admin/users", `{"id":"`+uid2+`","name":"bob","password":"new-password"}`, 200)
	restart()
	request(member, uid, "/workspace", "", 401)
	request(other, uid2, "/workspace", "", 401)
	login := request("", "", "/login", `{"name":"alice","password":"test-password"}`, 200).Result().Cookies()[0].Value
	if strings.Contains(request(login, uid, "/workspace", "", 200).Body.String(), "hello") {
		t.Fatal("deleted board restored")
	}
	request(owner, "", "/admin/users", `{"id":"`+uid+`","name":"alice","disabled":true}`, 200)
	request(owner, "", "/admin/users", `{"id":"`+uid+`","name":"alice","disabled":false}`, 200)
	restart()
	request(login, uid, "/workspace", "", 401)
	_, err := pool.Exec(t.Context(), "UPDATE mira_sessions SET expires_at=now()-interval '1 second' WHERE digest=$1", sessionKey(owner))
	must(t, err)
	restart()
	request(owner, "", "/admin", "", 401)
}

func TestConcurrentWorkspaceUpdates(t *testing.T) {
	db := fixtureStore(t)
	h := newService(config{}, db)
	for revision := 0; revision < 2; revision++ {
		results := make(chan int, 2)
		for i := range 2 {
			go func() {
				doc := fmt.Sprintf(`{"revision":%d,"workspace":{"currentId":"","items":[],"history":[],"favorites":["%d"]}}`, revision, i)
				r := httptest.NewRequest("POST", "/workspace", strings.NewReader(doc))
				r.Header.Set("X-Mira-User", "u1")
				r.AddCookie(&http.Cookie{Name: "mira_session", Value: "mira_session"})
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r)
				results <- w.Code
			}()
		}
		a, b := <-results, <-results
		if !(a == 200 && b == 409 || a == 409 && b == 200) {
			t.Fatalf("concurrent writes at revision %d got %d and %d", revision, a, b)
		}
	}
}
