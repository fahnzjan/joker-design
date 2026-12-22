package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// /v1/models is authoritative for visibility, never for arbitrary request
// parameters. Optional merchant metadata can narrow a public listing search.
// owned_by may name the model author, not the SubRouter merchant.
type discoveryEntry struct {
	ID         string          `json:"id"`
	Routes     []string        `json:"supported_endpoint_types"`
	Slug       string          `json:"provider_slug"`
	ProviderID json.RawMessage `json:"provider_id"`
	Parameters json.RawMessage `json:"supported_parameters"`
}

type merchantHint struct {
	slug, id string
	conflict bool
}

func discoveryModels(entries []discoveryEntry) ([]model, map[string]merchantHint) {
	hints := make(map[string]merchantHint)
	models := make([]model, 0, len(entries))
	for _, e := range entries {
		id := strings.TrimSpace(e.ID)
		models = append(models, model{ID: id, Routes: e.Routes})
		h := merchantHint{slug: strings.ToLower(strings.TrimSpace(e.Slug))}
		if v := string(e.ProviderID); v != "" && v != "null" {
			h.id = strings.Trim(v, `"`)
		}
		if prev, duplicate := hints[id]; duplicate && prev != h {
			h.conflict = true
		}
		hints[id] = h
	}
	return normalizeModels(models), hints
}

type marketplaceListing struct {
	ID         int    `json:"id"`
	Model      string `json:"model_name"`
	Slug       string `json:"provider_slug"`
	Provider   string `json:"provider_name"`
	ProviderID int    `json:"provider_id"`
	Status     int    `json:"status"`
	Endpoints  string `json:"endpoints"`
	Category   string `json:"category"`
	ParamsDoc  string `json:"params_doc"`
}

type preset struct {
	Provider string `json:"provider"`
	Listing  string `json:"listing"`
	Model    model  `json:"model"`
}

type discoveredModel struct {
	model
	Suggestions []preset `json:"suggestions,omitempty"`
}

func (l marketplaceListing) match(m model) (preset, bool) {
	var endpoints map[string]struct{ Path, Method string }
	if l.Model != m.ID || l.Status != 1 || json.Unmarshal([]byte(l.Endpoints), &endpoints) != nil {
		return preset{}, false
	}
	has := func(route, path string) bool {
		e := endpoints[route]
		return (len(m.Routes) == 0 || slices.Contains(m.Routes, route)) && e.Method == "POST" && e.Path == path
	}
	if l.ID <= 0 {
		return preset{}, false
	}
	listing := strconv.Itoa(l.ID)
	if has("openai-video", "/v1/videos") {
		for _, v := range videoSpecs {
			if v.Listing == listing && v.Model == m.ID && strings.ToLower(v.Provider) == l.Slug {
				return preset{v.Provider, listing, model{ID: m.ID, Routes: []string{"openai-video"}, VideoRoute: listing, VideoProfile: &v}}, true
			}
		}
	}
	p, ok := imagePresets[l.ID]
	if !ok || p.id != m.ID || p.slug != l.Slug {
		return l.documentedPreset(m, has)
	}
	configured := model{ID: m.ID, Profile: &profile{Provider: p.provider, SizeMode: p.mode}}
	if p.omitN {
		configured.Profile.Count = "omit"
	}
	if has("image-generation", "/v1/images/generations") {
		configured.Routes = append(configured.Routes, "image-generation")
		configured.Profile.Rules = p.rules("generation")
	}
	if has("image-edit", "/v1/images/edits") {
		kind := "edit-json"
		if p.mode == customPixels {
			kind = "edit-multipart"
		}
		configured.Routes = append(configured.Routes, "image-edit")
		configured.Profile.Rules = append(configured.Profile.Rules, p.rules(kind)...)
	}
	return preset{p.provider, listing, configured}, len(configured.Routes) > 0 && configured.checkProfile() == nil
}

func (s *service) listings(ctx context.Context, id string) []marketplaceListing {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://subrouter.ai/api/marketplace/models?model="+url.QueryEscape(id)+"&page_size=100", nil)
	if err != nil {
		return nil
	}
	// Separate anonymous request. No session, authorization or redirects.
	client := http.Client{Transport: s.client.Transport, CheckRedirect: stopVideoRedirect}
	res, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	var page struct {
		Success bool
		Total   int
		Data    []marketplaceListing
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&page) != nil || !page.Success || page.Total != len(page.Data) || page.Total > 100 {
		return nil
	}
	return page.Data
}

func (h merchantHint) accepts(l marketplaceListing) bool {
	return h.conflict || ((h.slug == "" || h.slug == l.Slug) && (h.id == "" || h.id == strconv.Itoa(l.ProviderID)))
}

func configureModel(m model, h merchantHint, listings []marketplaceListing) discoveredModel {
	out := discoveredModel{model: m}
	// No assumptions about quality, dimensions or the reference image format.
	if m.canGenerate() {
		out.Profile = &profile{Rules: []imageRule{{Kind: "generation", Default: true}}}
	}
	matches := 0
	for _, l := range listings {
		if l.Model != m.ID || !h.accepts(l) || l.Status != 1 || l.ID <= 0 {
			continue
		}
		// Count even unsupported listings so a single implemented protocol
		// cannot silently win over another merchant with the same model ID.
		matches++
		if p, ok := l.match(m); ok {
			out.Suggestions = append(out.Suggestions, p)
		}
	}
	if !h.conflict && matches == 1 && len(out.Suggestions) == 1 {
		return discoveredModel{model: out.Suggestions[0].Model}
	}
	return out
}

// Legacy clients never opted into catalog lookups for arbitrary token IDs.
// The admin inventory uses inventoryListings for every eligible model.
func (s *service) autoConfigure(ctx context.Context, models []model, hints map[string]merchantHint) []discoveredModel {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	out := make([]discoveredModel, len(models))
	var wg sync.WaitGroup
	workers := make(chan struct{}, 3)
	for i, m := range models {
		if !reviewedModel(m.ID) {
			out[i] = configureModel(m, hints[m.ID], nil)
			continue
		}
		workers <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-workers }()
			out[i] = configureModel(m, hints[m.ID], s.listings(ctx, m.ID))
		}()
	}
	wg.Wait()
	return out
}
