package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAccountsAndRouting(t *testing.T) {
	dir := t.TempDir()
	db := testStore(t, dir)
	seedModels(t, db, fixtureModel())
	const extra = "second-private-mock-key"
	var expected string
	up := mockTransport(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+expected || expected == "" {
			t.Error("wrong token")
		}
		fmt.Fprint(w, `{"id":"task_42","status":"pending"}`)
	})
	h := newServiceWithTransport(config{BaseURL: "https://mock.invalid"}, db, up)
	request := func(session, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.AddCookie(&http.Cookie{Name: sessionCookie(r).Name, Value: session})
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s got %d, want %d", path, w.Code, status)
		}
		for _, secret := range []string{extra, mockKey, "password123", "Salt", "Hash"} {
			if strings.Contains(w.Body.String(), secret) {
				t.Fatal("sensitive data in response")
			}
		}
		return w
	}
	const login = `{"name":"member","password":"password123"}`
	request("", "/models", "", 200)
	request("", "/images/edits", "{}", 401)
	request("", "/tasks/guest", "", 401)
	request("", "/workspace", "", 401)
	request("", "/login", login, 503)
	request("", "/register", login, 503)
	request("", "/images/generations", generation, 401)
	request("", "/admin/login", `{"name":"owner","password":"","code":"`+db.setup+`"}`, 400)
	first := request("", "/admin/login", `{"name":"owner","password":"short","code":"`+db.setup+`"}`, 200).Result().Cookies()[0]
	if !first.HttpOnly || first.SameSite != http.SameSiteStrictMode {
		t.Fatal("cookie")
	}
	if _, err := os.Stat(filepath.Join(dir, "setup-code.txt")); !os.IsNotExist(err) {
		t.Fatal("setup still enabled")
	}
	owner := first.Value
	rejected := request("", "/login", `{"name":"owner","password":"short"}`, 401)
	if len(rejected.Result().Cookies()) != 0 {
		t.Fatal("studio issued an admin a session")
	}
	request(owner, "/models", "", 200)
	request(owner, "/images/generations", generation, 401)
	request(owner, "/logout", "{}", 200)
	request(owner, "/admin", "", 200)
	request(owner, "/admin/users", `{"name":"member","password":"short"}`, 400)
	request("", "/register", `{"name":"member","password":"short"}`, 400)
	request("", "/register", `{"name":"member","password":"password123","admin":true}`, 400)
	request("", "/register", `{"name":"member","password":"password123","id":"other"}`, 400)
	registered := request("", "/register", login, 200).Result().Cookies()[0]
	if registered.Name == first.Name || !registered.HttpOnly {
		t.Fatal("registration session not isolated")
	}
	request(registered.Value, "/models", "", 200)
	request(registered.Value, "/admin", "", 401)
	if !strings.Contains(request(owner, "/admin", "", 200).Body.String(), `"name":"member"`) {
		t.Fatal("missing member")
	}
	request("", "/admin/login", login, 401)
	request("", "/register", `{"name":" MEMBER ","password":"password123"}`, 409)
	request(owner, "/admin/users", login, 409)
	member := request("", "/login", login, 200).Result().Cookies()[0].Value
	request(member, "/admin", "", 401)
	request(member, "/admin/tokens", "{}", 401)
	request(member, "/admin/discover", "{}", 401)
	request(member, "/admin/users", "{}", 401)
	request(member, "/admin/remove", "{}", 401)
	request(owner, "/admin/tokens", `{"name":"second","key":"`+extra+`","models":[{"id":"gpt-image-2","profile":{"provider":"test","rules":[{"kind":"generation","tier":"small","ratio":"1:1","size":"1024x1024"}]}},{"id":"other-image","profile":{"provider":"test","rules":[{"kind":"generation","tier":"small","ratio":"1:1","size":"1024x1024"}]}}]}`, 200)
	request(owner, "/admin", "", 200)
	list := request(member, "/models", "", 200).Body.String()
	if guest := request("", "/models", "", 200).Body.String(); guest != list {
		t.Fatal("guest and member catalogs differ")
	}
	if strings.Count(list, `"id"`) != 3 || strings.Contains(list, "second") {
		t.Fatal("bad catalog")
	}
	expected = mockKey
	request(member, "/images/generations", generation, 200)
	expected = extra
	var job imageResponse
	if err := json.Unmarshal(request(member, "/images/generations", generationBody(catalog(enabled(t, db))[2], "test"), 200).Body.Bytes(), &job); err != nil {
		t.Fatal(err)
	}
	request(owner, "/tasks/"+job.ID, "", 401)
	other := request("", "/register", `{"name":"other","password":"password123"}`, 200).Result().Cookies()[0]
	request(other.Value, "/tasks/"+job.ID, "", 400)
	request(member, "/tasks/"+job.ID, "", 200)
	request(member, "/images/generations", strings.Replace(generation, "gpt-image-2", "unknown", 1), 403)
	request(owner, "/admin/tokens", `{"id":"fixture-channel","name":"primary","disabled":true,"models":[{"id":"gpt-image-2"}]}`, 200)
	request(member, "/images/generations", generation, 403)
	request(member, "/images/generations", generationBody(catalog(enabled(t, db))[0], "test"), 200)
	restored := reopenStore(t, db)
	tokens := enabled(t, restored)
	users, err := queryList[string](t.Context(), restored.pool, "SELECT id FROM mira_users ORDER BY position")
	if err != nil || len(users) != 3 || len(tokens) != 1 || tokens[0].Key != extra || restored.setup != "" {
		t.Fatal("persistence")
	}
	h = newServiceWithTransport(config{BaseURL: "https://mock.invalid"}, restored, up)
	request(member, "/models", "", 200)
	request(owner, "/admin", "", 200)
	request("", "/login", login, 200)
	request("", "/admin/login", `{"name":"owner","password":"short"}`, 200)
	h = newServiceWithTransport(config{BaseURL: "https://mock.invalid"}, db, up)
	request(owner, "/admin/remove", `{"id":"`+tokens[0].ID+`"}`, 200)
	request(member, "/images/generations", generation, 503)
	request(owner, "/admin/users", `{"id":"`+users[1]+`","name":"member","disabled":true}`, 200)
	request(member, "/images/generations", generation, 401)
	request(registered.Value, "/images/generations", generation, 401)
	request("", "/login", login, 401)
	request(owner, "/admin/logout", "{}", 200)
	request(owner, "/admin", "", 401)
}

func TestEditPreference(t *testing.T) {
	tokens := []credential{
		{Key: "first", tokenInfo: tokenInfo{ID: "a", Models: []model{{ID: "img", Profile: &profile{Provider: "test", Rules: fixtureProfile().Rules[:1]}, Routes: []string{"image-generation"}}}}},
		{Key: "second", tokenInfo: tokenInfo{ID: "b", Models: []model{{ID: "img", Profile: fixtureProfile(), Routes: []string{"image-generation", "image-edit"}}}}},
	}
	if selectKey(tokens, "img", false) != "first" || selectKey(tokens, "img", true) != "second" || len(catalog(tokens)[0].Options) != 1 || len(catalog(tokens)[1].Options) != 2 {
		t.Fatal("route mismatch")
	}
}
