package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestModelAccessRoundTrip(t *testing.T) {
	ctx := t.Context()
	db := testStore(t, t.TempDir())
	image := fixtureModel()
	video := model{ID: "minimax-h3", VideoRoute: "6225", Routes: []string{"openai-video"}}
	seedModels(t, db, image, video)
	s := service{cfg: config{BaseURL: subRouterVideoBase}, db: db}
	read := func() []credential {
		rows, err := s.db.channels(ctx, false)
		must(t, err)
		return rows
	}
	before := read()
	oldImage := catalog(before)[0]
	oldVideo := videoCatalog(before)[0]
	update := func(disabled *bool, expected int) {
		t.Helper()
		body, err := json.Marshal(tokenInfo{ID: "fixture-channel", Name: "Fixture", Models: []model{{ID: image.ID, Disabled: disabled}, {ID: video.ID, Disabled: disabled}}})
		must(t, err)
		w := httptest.NewRecorder()
		s.db.saveToken(w, httptest.NewRequest("POST", "/admin/tokens", strings.NewReader(string(body))), user{})
		if w.Code != 200 {
			t.Fatalf("save status %d", w.Code)
		}
		s.db = reopenStore(t, s.db)
		w = httptest.NewRecorder()
		s.db.listTokens(w, httptest.NewRequest("GET", "/admin/tokens", nil), user{})
		var got struct {
			Tokens   []rankedToken
			Online   int  `json:"online_models"`
			Supports bool `json:"model_access"`
		}
		must(t, json.Unmarshal(w.Body.Bytes(), &got))
		if !got.Supports || got.Online != expected || len(got.Tokens) != 1 || len(got.Tokens[0].Models) != 2 {
			t.Fatal("admin state")
		}
		models := got.Tokens[0].Models
		if !reflect.DeepEqual(models[0].Profile, image.Profile) || models[1].VideoRoute != video.VideoRoute || models[0].isDisabled() != (expected == 0) || models[1].isDisabled() != (expected == 0) {
			t.Fatal("state lost after save")
		}
	}
	closed, open := true, false
	update(&closed, 0)
	update(nil, 0) // older clients cannot inadvertently reopen a disabled model
	rows := read()
	if len(catalog(rows)) != 0 || len(videoCatalog(rows)) != 0 {
		t.Fatal("closed models published")
	}
	for _, opt := range oldImage.Options {
		if _, _, ok := resolveRule(rows, fields{Model: image.ID, Option: opt.Code}, opt.Edit); ok {
			t.Fatal("stale image request allowed")
		}
	}
	if _, err := s.videoKey(ctx, oldVideo, false); err == nil {
		t.Fatal("stale video submission allowed")
	}
	if len(videoBindings(rows, true)) != 1 {
		t.Fatal("lost existing job")
	}
	if _, err := s.videoKey(ctx, oldVideo, true); err != nil {
		t.Fatal("existing video lookup blocked")
	}
	other := before[0]
	other.ID = "another"
	rows = append(rows, other)
	if len(catalog(rows)) != 1 || len(videoCatalog(rows)) != 1 || videoCatalog(rows)[0].Variant == oldVideo.Variant {
		t.Fatal("independent channels affected")
	}
	update(&open, 2)
	rows = read()
	if !reflect.DeepEqual(catalog(before), catalog(rows)) || !reflect.DeepEqual(videoCatalog(before), videoCatalog(rows)) {
		t.Fatal("reopen changed model settings")
	}
}

func TestInventoryRepeatedRefresh(t *testing.T) {
	calls := 0
	s := service{cfg: config{BaseURL: subRouterVideoBase}}
	s.client = &http.Client{Transport: videoTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/api/marketplace/models" || r.Header.Get("Authorization") != "" {
			t.Error("unexpected request")
		}
		calls++
		if calls == 1 {
			return &http.Response{StatusCode: 503, Body: http.NoBody}, nil
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"success":true,"total":1,"data":[{"id":245,"model_name":"sample","provider_slug":"vendor","status":1,"category":"video","params_doc":"| seconds | int | yes | 5 s |"}]}`))}, nil
	})}
	a := discoveryEntry{ID: "sample", Parameters: json.RawMessage(`["quality","size"]`)}
	b := discoveryEntry{ID: "sample", Parameters: json.RawMessage(`["seed","size"]`)}
	c := discoveryEntry{ID: "中文"}
	first := s.inventory(t.Context(), []discoveryEntry{a}, nil)
	if !first[0].Info.Incomplete {
		t.Fatal("unmarked timeout")
	}
	second := s.inventory(t.Context(), []discoveryEntry{a, b, c}, nil)
	third := s.inventory(t.Context(), []discoveryEntry{c, b, a}, nil)
	if calls != 2 || !reflect.DeepEqual(second, third) || second[0].Info.Incomplete || len(second[0].Info.Parameters) != 4 {
		t.Fatal("unstable public metadata or cached failure")
	}
	other := s.inventory(t.Context(), []discoveryEntry{a}, map[string]merchantHint{"sample": {slug: "different"}})
	if len(other) != 1 || other[0].Info.Listing != 0 || len(other[0].Info.Parameters) != 2 {
		t.Fatal("cross-token result")
	}
}
