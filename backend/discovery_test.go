package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

const imageEndpoints = `{"image-generation":{"path":"/v1/images/generations","method":"POST"},"image-edit":{"path":"/v1/images/edits","method":"POST"}}`
const videoEndpoints = `{"openai-video":{"path":"/v1/videos","method":"POST"}}`

func TestAutoConfigImageProfiles(t *testing.T) {
	for id, p := range imagePresets {
		t.Run(strconv.Itoa(id), func(t *testing.T) {
			l := marketplaceListing{ID: id, Model: p.id, Slug: p.slug, Status: 1, Endpoints: imageEndpoints}
			m := configureModel(model{ID: p.id}, merchantHint{}, []marketplaceListing{l}).model
			if !m.configured() || !m.canEdit() || !m.canGenerate() || m.Profile.Provider != p.provider {
				t.Fatal("missing profile")
			}
			length := map[int]int{27770: 6, 30616: 6, 5826: 6, 30693: 8, 17326: 4, 5805: 4}[id]
			options := m.public("fixture").Options
			if len(options) != length {
				t.Fatal("unexpected tier count")
			}
			for i, opt := range options {
				r, ok := m.framedRule(m.Profile.Rules[i], "16:9")
				if !ok || len(opt.Frames) < 2 || opt.Edit != (i >= length/2) {
					t.Fatal("lost frame or mode")
				}
				switch p.mode {
				case pixStudioQuality:
					if r.Size != "16:9" || r.Quality != []string{"low", "medium", "high"}[i%3] || r.Resolution != "" || (r.edit() && r.Kind != "edit-json") {
						t.Fatal("quality mapping")
					}
					_, ok := m.framedRule(m.Profile.Rules[i], "8:1")
					if ok != (id == 30616) {
						t.Fatal("cross-model ratio")
					}
				case customPixels:
					if i == 1 && r.Size != "2048x1152" {
						t.Fatal("custom dimension")
					}
				case seedreamSize:
					if r.Size != "16:9" || r.Resolution != []string{"1K", "1.5K", "2K"}[i%3] || r.Quality != "" {
						t.Fatal("resolution mapping")
					}
				}
			}
			edit := configureModel(model{ID: p.id, Routes: []string{"image-edit"}}, merchantHint{}, []marketplaceListing{l})
			if edit.canGenerate() || !edit.configured() || len(edit.Profile.Rules) != length/2 {
				t.Fatal("expanded endpoint scope")
			}
			l.Slug = "unknown"
			if configureModel(model{ID: p.id}, merchantHint{}, []marketplaceListing{l}).configured() {
				t.Fatal("wrong merchant")
			}
		})
	}
}

func TestAutoConfigVideoMerchant(t *testing.T) {
	for _, v := range videoSpecs {
		id, _ := strconv.Atoi(v.Listing)
		m := model{ID: v.Model, Routes: []string{"openai-video"}}
		l := marketplaceListing{ID: id, Slug: strings.ToLower(v.Provider), ProviderID: 55, Model: v.Model, Status: 1, Endpoints: videoEndpoints}
		other := l
		other.ID, other.Slug, other.ProviderID = 99999, "unreviewed", 77
		list := []marketplaceListing{l, other}
		if !configureModel(m, merchantHint{}, list[:1]).videoEnabled() {
			t.Fatal("unique listing")
		}
		for _, hint := range []merchantHint{{}, {conflict: true}} {
			result := configureModel(m, hint, list)
			if result.videoEnabled() || len(result.Suggestions) != 1 || result.Suggestions[0].Model.VideoRoute != v.Listing {
				t.Fatal("ambiguous video merchant")
			}
		}
		for _, hint := range []merchantHint{{slug: l.Slug}, {id: "55"}} {
			if !configureModel(m, hint, list).videoEnabled() {
				t.Fatal("merchant hint ignored")
			}
		}
		if configureModel(m, merchantHint{id: "77"}, list).videoEnabled() {
			t.Fatal("conflicting merchant")
		}
		l.Endpoints = imageEndpoints
		if configureModel(m, merchantHint{}, nil).videoEnabled() || configureModel(m, merchantHint{}, []marketplaceListing{l}).videoEnabled() {
			t.Fatal("invalid endpoint")
		}
	}
}

func TestDiscoverySharedImageID(t *testing.T) {
	const id = "gemini-nano-banana-3"
	list := []marketplaceListing{
		{ID: 30616, Model: id, Slug: "pixstudio", ProviderID: 215, Status: 1, Endpoints: imageEndpoints},
		{ID: 30693, Model: id, Slug: "4k-image", ProviderID: 999, Status: 1, Endpoints: imageEndpoints},
	}
	entries := []discoveryEntry{{ID: id, Routes: []string{"image-generation"}}}
	match := func() discoveredModel {
		models, hints := discoveryModels(entries)
		if len(models) != 1 {
			t.Fatal("duplicate discovery")
		}
		return configureModel(models[0], hints[id], list)
	}
	result := match()
	if len(result.Suggestions) != 2 || !result.Profile.Rules[0].Default || result.Profile.Provider != "" {
		t.Fatal("same-name merchants mixed")
	}
	for _, p := range result.Suggestions {
		if p.Model.canEdit() || p.Model.ID != id {
			t.Fatal("suggestion exceeded endpoint scope")
		}
	}
	entries[0].ProviderID = json.RawMessage("215")
	if match().Profile.SizeMode != pixStudioQuality {
		t.Fatal("numeric provider")
	}
	entries[0].ProviderID = json.RawMessage(`"999"`)
	if match().Profile.SizeMode != customPixels {
		t.Fatal("string provider")
	}
	entries = append(entries, discoveryEntry{ID: id, Slug: "pixstudio"})
	if len(match().Suggestions) != 2 {
		t.Fatal("conflicting entries")
	}
}

func TestDiscoveryAnonymousCatalog(t *testing.T) {
	for _, mode := range []string{"normal", "legacy", "other", "incomplete", "redirect", "unavailable"} {
		t.Run(mode, func(t *testing.T) {
			s := service{}
			s.cfg.BaseURL = subRouterVideoBase
			if mode == "other" {
				s.cfg.BaseURL = "https://example.invalid/v1"
			}
			calls := 0
			s.client = &http.Client{Transport: videoTransport(func(r *http.Request) (*http.Response, error) {
				if r.Method != "GET" {
					t.Error("only GET allowed")
				}
				res := &http.Response{Header: http.Header{}, StatusCode: 200}
				if r.URL.Path == "/v1/models" {
					if r.Header.Get("Authorization") == "" {
						t.Error("model lookup should be authenticated")
					}
					res.Body = io.NopCloser(strings.NewReader(`{"data":[{"id":"seedream-5-5","video_route":"6225","profile":{"provider":"untrusted"}},{"id":"private-model","supported_endpoint_types":["image-generation"]},{"id":"chat","supported_endpoint_types":["openai"]},{"id":"unknown"}]}`))
					return res, nil
				}
				calls++
				if r.URL.Host != "subrouter.ai" || r.URL.Scheme != "https" || r.URL.Path != "/api/marketplace/models" || r.URL.Query().Get("model") != "seedream-5-5" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
					t.Error("unexpected catalog request")
				}
				total := 1
				switch mode {
				case "incomplete":
					total = 2
				case "redirect":
					res.StatusCode = 302
					res.Header.Set("Location", "https://example.invalid/")
				case "unavailable":
					res.StatusCode = 503
				}
				l := marketplaceListing{ID: 27770, Slug: "pixstudio", Model: "seedream-5-5", Status: 1, Endpoints: imageEndpoints}
				body, _ := json.Marshal(map[string]any{"total": total, "success": true, "data": []marketplaceListing{l}})
				res.Body = io.NopCloser(strings.NewReader(string(body)))
				return res, nil
			})}
			path := "/admin/discover?configure=1"
			if mode == "legacy" {
				path = "/admin/discover"
			}
			w := httptest.NewRecorder()
			s.discover(w, httptest.NewRequest("POST", path, strings.NewReader(`{"key":"mock-only-sentinel"}`)), user{})
			var models []discoveredModel
			if w.Code != 200 || strings.Contains(w.Body.String(), "mock-only-sentinel") || strings.Contains(w.Body.String(), "untrusted") || json.Unmarshal(w.Body.Bytes(), &models) != nil || len(models) != 3 || models[0].VideoRoute != "" || models[2].configured() {
				t.Fatal("unexpected response")
			}
			if mode == "legacy" || mode == "other" {
				if calls != 0 || models[1].configured() {
					t.Fatal("legacy or custom gateway changed")
				}
			} else if calls != 1 || !models[1].configured() || !models[1].Profile.Rules[0].Default || models[0].configured() != (mode == "normal") {
				t.Fatal("catalog fallback")
			}
		})
	}
}
