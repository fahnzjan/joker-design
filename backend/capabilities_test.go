package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func fixtureModel() model { return model{ID: "gpt-image-2", Profile: fixtureProfile()} }

func generationBody(m publicModel, prompt string) string {
	data, _ := json.Marshal(fields{Model: m.ID, Option: m.Options[0].Code, Prompt: prompt, N: 1})
	return string(data)
}

func fixtureProfile() *profile {
	return &profile{Provider: "test", Rules: []imageRule{
		{Kind: "generation", Tier: "small", Ratio: "1:1", Size: "1024x1024"},
		{Kind: "edit-multipart", Tier: "small", Ratio: "1:1", Size: "1024x1024"},
	}}
}
func selectKey(tokens []credential, id string, edit bool) string {
	for _, m := range catalog(tokens) {
		if m.ID != id {
			continue
		}
		for _, o := range m.Options {
			if o.Edit == edit {
				token, _, _ := resolveRule(tokens, fields{Model: id, Option: o.Code}, edit)
				return token.Key
			}
		}
	}
	return ""
}

func TestRuleValidation(t *testing.T) {
	exact := imageRule{Kind: "generation", QualityLabel: "清晰", Tier: "大", Ratio: "5:4", Size: "1500x1200", Quality: "fine"}
	other := exact
	other.QualityLabel = "标准"
	other.Quality = "normal"
	for _, rules := range [][]imageRule{
		{exact, other, {Kind: "edit-json", Default: true}, {Kind: "generation", Default: true}},
		{{Kind: "edit-multipart", Tier: "大", Ratio: "3:4", Size: "3:4", Resolution: "large"}},
		{{Kind: "generation", QualityLabel: "清晰", Quality: "fine"}},
		{{Kind: "generation", Ratio: "5:3", Size: "5:3"}},
		{{Kind: "generation", Tier: "小", Size: "small"}},
	} {
		if err := (model{Profile: &profile{Rules: rules}}).checkProfile(); err != nil {
			t.Fatal(err)
		}
	}
	for i, rules := range [][]imageRule{
		nil, {exact, exact}, {{Kind: "generation", Default: true, Quality: "fine"}},
		{{Kind: "edit", Default: true}}, {{Kind: "edit-json", Default: true}, {Kind: "edit-multipart", Default: true}},
		{{Kind: "generation", Tier: "x"}}, {{Kind: "generation", Tier: "x", Ratio: "2:1", Size: "10x10"}},
		{{Kind: "generation", Tier: "x", Ratio: "3:2", Size: "1:1"}}, {{Kind: "generation", Tier: "x", Quality: "bad\nvalue"}},
		{{Kind: "generation", Tier: "x", Size: "1024x1024", Ratio: "1:1", Resolution: "large"}},
	} {
		m := model{Profile: &profile{Rules: rules}}
		if m.checkProfile() == nil || len(m.public("x").Options) != 0 {
			t.Errorf("accepted invalid profile %d", i)
		}
	}
	m := model{ID: "e", Routes: []string{"image-edit"}, Profile: &profile{Rules: []imageRule{exact}}}
	if m.checkProfile() == nil {
		t.Error("generation on edit-only model")
	}
	m.Profile.Rules[0] = imageRule{Kind: "edit-json", Default: true}
	if len(normalizeModels([]model{m})) != 1 || m.checkProfile() != nil {
		t.Error("edit only model lost")
	}
}

func TestRuleBinding(t *testing.T) {
	tokens := []credential{
		{tokenInfo: tokenInfo{ID: "a", Models: []model{fixtureModel(), {ID: "legacy"}}}},
		{tokenInfo: tokenInfo{ID: "b", Models: []model{fixtureModel()}}},
	}
	items := catalog(tokens)
	if len(items) != 2 || items[0].Variant == items[1].Variant {
		t.Fatal("missing variant isolation")
	}
	f := fields{Model: items[1].ID, Option: items[1].Options[0].Code}
	if token, _, ok := resolveRule(tokens, f, false); !ok || token.ID != "b" {
		t.Fatal("wrong variant")
	}
	if _, _, ok := resolveRule(tokens, f, true); ok {
		t.Error("wrong mode")
	}
	if _, _, ok := resolveRule(tokens[:1], f, false); ok {
		t.Error("fell back to another token")
	}
	tokens[1].Models[0].Profile.Rules[0].Quality = "changed"
	if _, _, ok := resolveRule(tokens, f, false); ok {
		t.Error("stale code")
	}
}

func TestUpstreamMapping(t *testing.T) {
	for _, kind := range []string{"generation", "edit-json", "edit-multipart"} {
		for _, rule := range []imageRule{
			{Default: true},
			{Tier: "2.5K", Size: "2.5K"},
			{Tier: "2.5K", Resolution: "2.5K"},
			{Tier: "2.5K", Quality: "custom"},
			{Tier: "大", Ratio: "3:2", Size: "3:2", Quality: "fine", Resolution: "large"},
			{Tier: "小", Ratio: "3:2", Size: "900x600"},
		} {
			rule.Kind = kind
			meta := imageMeta{Fields: fields{Model: "m", Prompt: "p", Option: "private", N: 1}}
			want := map[string]any{"model": "m", "prompt": "p", "n": float64(1)}
			if rule.edit() {
				meta.RefData = []byte("abc")
				meta.RefKind = "image/png"
			}
			if rule.Size != "" {
				want["size"] = rule.Size
			}
			if rule.Resolution != "" {
				want["resolution"] = rule.Resolution
			}
			if rule.Quality != "" {
				want["quality"] = rule.Quality
			}
			body, typ, err := imageRequest(meta, rule)
			if err != nil {
				t.Fatal(err)
			}
			got := map[string]any{}
			if kind == "edit-multipart" {
				req := httptest.NewRequest("POST", "/", body)
				req.Header.Set("Content-Type", typ)
				if err := req.ParseMultipartForm(1024); err != nil {
					t.Fatal(err)
				}
				if len(req.MultipartForm.File) != 1 || len(req.MultipartForm.File["image"]) != 1 {
					t.Fatal("missing image")
				}
				for k, v := range req.MultipartForm.Value {
					got[k] = v[0]
				}
				want["n"] = "1"
			} else {
				if typ != "application/json" || json.NewDecoder(body).Decode(&got) != nil {
					t.Fatal("wrong encoding")
				}
				if kind == "edit-json" {
					want["image_urls"] = []any{"data:image/png;base64,YWJj"}
				}
			}
			if !reflect.DeepEqual(want, got) {
				t.Errorf("%s: wrong upstream parameters %v", kind, got)
			}
		}
	}
}

func TestRejectUntrustedOptions(t *testing.T) {
	h := backend(t, func(http.ResponseWriter, *http.Request) { t.Error("unexpected upstream") })
	for _, name := range []string{"size", "quality", "resolution", "image_urls", "kind", "variant"} {
		body := strings.TrimSuffix(generation, "}") + `,"` + name + `":"x"}`
		call(t, h, "POST", "/images/generations", "application/json", strings.NewReader(body), 400)
	}
	call(t, h, "POST", "/images/generations", "application/json", strings.NewReader(`{"model":"gpt-image-2","size":"1024x1024","prompt":"x","n":1}`), 400)
	call(t, h, "POST", "/images/generations", "application/json", strings.NewReader(strings.Replace(generation, fixtureModel().public("fixture-channel").Options[0].Code, strings.Repeat("0", 32), 1)), 403)
}
