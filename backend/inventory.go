package main

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// Read-only evidence is never part of a stored model or an upstream request.
type inventoryItem struct {
	model
	Info        inventoryInfo `json:"info"`
	Suggestions []preset      `json:"suggestions,omitempty"`
}

type inventoryInfo struct {
	Incomplete bool            `json:"incomplete,omitempty"`
	Types      []string        `json:"types"`
	Parameters []parameterInfo `json:"parameters,omitempty"`
	Listing    int             `json:"listing,omitempty"`
	Provider   string          `json:"provider,omitempty"`
	Ambiguous  bool            `json:"ambiguous,omitempty"`
}

// Cache only successful public marketplace data. Never cache a token, its
// permissions, merchant hints, or the authenticated /v1/models response.
type marketCache struct {
	sync.Mutex
	items map[string]marketEntry
}

type marketEntry struct {
	listings []marketplaceListing
	until    time.Time
}

func (s *service) inventoryListings(ctx context.Context, id string) []marketplaceListing {
	c := &s.market
	c.Lock()
	entry := c.items[id]
	c.Unlock()
	if time.Now().Before(entry.until) {
		return entry.listings
	}
	if ctx.Err() != nil {
		return nil
	}
	list := s.listings(ctx, id)
	if len(list) == 0 {
		return list
	}
	if data, err := json.Marshal(list); err != nil || len(data) > 128<<10 {
		return list
	}
	c.Lock()
	defer c.Unlock()
	if c.items == nil {
		c.items = make(map[string]marketEntry)
	}
	if len(c.items) >= 128 {
		var oldest string
		for name, v := range c.items {
			if oldest == "" || v.until.Before(c.items[oldest].until) {
				oldest = name
			}
		}
		delete(c.items, oldest)
	}
	c.items[id] = marketEntry{list, time.Now().Add(time.Minute)}
	return list
}

type parameterInfo struct {
	Name   string `json:"name"`
	Detail string `json:"detail,omitempty"`
}

var publicModelName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,127}$`)
var fieldName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$`)
var imageExample = regexp.MustCompile(`\b(size|background)\s*=\s*"([0-9]{1,5}x[0-9]{1,5}|transparent|opaque|auto)"`)
var sensitiveField = regexp.MustCompile(`(?i)authorization|bearer|api.?key|access.?token|secret|password|cookie|sk-[a-z0-9]{8,}|https?://|[<>]`)

// Extract plain parameter rows and narrowly scoped, labelled image examples.
// Never return the full Markdown or turn documentation into request parameters.
func parameterRows(doc string, fields json.RawMessage) []parameterInfo {
	var rows []parameterInfo
	seen := map[string]bool{}
	add := func(name, detail string) {
		name = strings.Trim(strings.TrimSpace(name), "`* ")
		if !fieldName.MatchString(name) || seen[name] || sensitiveField.MatchString(name) || len(rows) >= 96 {
			return
		}
		detail = strings.TrimSpace(strings.ReplaceAll(detail, "`", ""))
		if len(detail) > 640 || sensitiveField.MatchString(detail) {
			detail = ""
		}
		seen[name] = true
		rows = append(rows, parameterInfo{name, detail})
	}
	for _, line := range strings.Split(doc, "\n") {
		line = strings.TrimSpace(line)
		var cells []string
		switch {
		case strings.HasPrefix(line, "|"):
			cells = strings.Split(strings.Trim(line, "|"), "|")
		case strings.Contains(line, "\t"):
			cells = strings.Split(line, "\t")
		default:
			continue
		}
		if len(cells) < 2 || len(cells) > 6 {
			continue
		}
		name := docParameterName(cells[0])
		switch strings.ToLower(name) {
		case "name", "field", "parameter", "parameters", "key", "param":
			continue
		}
		detail := cells[len(cells)-1]
		if len(cells) >= 4 && strings.TrimSpace(cells[2]) == "是" {
			detail = "必填 · " + strings.TrimSpace(detail)
		}
		add(name, detail)
	}
	examples := map[string][]string{}
	for _, m := range imageExample.FindAllStringSubmatch(doc, 32) {
		if !slices.Contains(examples[m[1]], m[2]) {
			examples[m[1]] = append(examples[m[1]], m[2])
		}
	}
	for _, name := range []string{"size", "background"} {
		if values := examples[name]; len(values) > 0 {
			add(name, "文档示例 · "+strings.Join(values, "、"))
		}
	}
	var names []string
	if json.Unmarshal(fields, &names) == nil {
		for _, name := range names {
			add(name, "")
		}
	}
	return rows
}

func listingTypes(l marketplaceListing) []string {
	var routes map[string]struct{ Path, Method string }
	var types []string
	if json.Unmarshal([]byte(l.Endpoints), &routes) == nil {
		for _, r := range []struct{ kind, path string }{{"image-generation", "/v1/images/generations"}, {"image-edit", "/v1/images/edits"}, {"openai-video", "/v1/videos"}} {
			if e := routes[r.kind]; e.Method == "POST" && e.Path == r.path {
				types = append(types, r.kind)
			}
		}
	}
	if len(types) == 0 {
		switch l.Category {
		case "image", "text-to-image", "image-to-image":
			return []string{"image"}
		case "video", "text-to-video", "image-to-video":
			return []string{"video"}
		}
	}
	return types
}

func describeModel(e discoveryEntry, h merchantHint, list []marketplaceListing, subRouter bool) inventoryItem {
	item := inventoryItem{model: model{ID: e.ID}}
	if normalized := normalizeModels([]model{{ID: e.ID, Routes: e.Routes}}); len(normalized) > 0 {
		item.model = normalized[0]
		item.Info.Types = slices.Clone(item.Routes)
		if subRouter {
			draft := configureModel(item.model, h, list)
			item.model = draft.model
			item.Suggestions = draft.Suggestions
			// Store explicit capabilities for new imports. Legacy named modes
			// continue to work for saved tokens without a rewrite.
			item.model.expandImageDefaults()
			for i := range item.Suggestions {
				item.Suggestions[i].Model.expandImageDefaults()
			}
		}
	}
	var matches []marketplaceListing
	for _, l := range list {
		if l.Model != e.ID || l.Status != 1 || l.ID <= 0 || !h.accepts(l) {
			continue
		}
		matches = append(matches, l)
	}
	var doc string
	item.Info.Ambiguous = h.conflict || len(matches) > 1
	if item.Info.Ambiguous {
		item.Profile = nil
		item.VideoRoute = ""
		item.VideoProfile = nil
	}
	if len(matches) > 0 {
		if !item.Info.Ambiguous {
			item.Info.Listing = matches[0].ID
			doc = matches[0].ParamsDoc
			provider := matches[0].Provider
			if provider == "" {
				provider = matches[0].Slug
			}
			if validName(provider) && !sensitiveField.MatchString(provider) {
				item.Info.Provider = provider
			}
			// A nonempty but unsupported document needs a manual mapping.
			// Do not turn it into an implicit bare prompt submission.
			if item.Profile != nil && item.Profile.Provider == "" && doc != "" {
				item.Profile = nil
			}
		}
		// An ID by itself does not identify a merchant. Only show capabilities
		// common to all matching offers when the token omits endpoint metadata.
		if len(e.Routes) == 0 {
			common := listingTypes(matches[0])
			for _, l := range matches[1:] {
				next := listingTypes(l)
				common = slices.DeleteFunc(common, func(k string) bool { return !slices.Contains(next, k) })
			}
			item.Info.Types = common
		}
	}
	if item.Profile != nil && item.Profile.Provider == "" {
		item.Profile.Count = "omit"
		item.Profile.SizeMode = configuredSize
	}
	if len(item.Info.Types) == 0 && len(e.Routes) > 0 {
		item.Info.Types = []string{"other"}
	}
	item.Info.Parameters = parameterRows(doc, e.Parameters)
	return item
}

// Inventory includes non-media and unknown models. The execution catalog
// remains independently gated by authorized image profiles and video routes.
func (s *service) inventory(ctx context.Context, entries []discoveryEntry, hints map[string]merchantHint) []inventoryItem {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	byID := map[string]int{}
	var unique []discoveryEntry
	parameters := map[string][]string{}
	for _, e := range entries {
		e.ID = strings.TrimSpace(e.ID)
		if e.ID == "" || len(e.ID) > 256 || strings.ContainsAny(e.ID, " \t\n\r") {
			continue
		}
		var fields []string
		if json.Unmarshal(e.Parameters, &fields) == nil {
			parameters[e.ID] = append(parameters[e.ID], fields...)
		}
		if i, exists := byID[e.ID]; exists {
			for _, route := range e.Routes {
				if !slices.Contains(unique[i].Routes, route) {
					unique[i].Routes = append(unique[i].Routes, route)
				}
			}
			continue
		}
		byID[e.ID] = len(unique)
		unique = append(unique, e)
	}
	slices.SortFunc(unique, func(a, b discoveryEntry) int { return strings.Compare(a.ID, b.ID) })
	for i, e := range unique {
		fields := parameters[e.ID]
		slices.Sort(fields)
		unique[i].Parameters, _ = json.Marshal(slices.Compact(fields))
	}
	out := make([]inventoryItem, len(unique))
	subRouter := s.cfg.BaseURL == subRouterVideoBase
	var wg sync.WaitGroup
	jobs := make(chan int)
	for range min(4, len(unique)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				e := unique[i]
				var list []marketplaceListing
				lookup := subRouter && publicModelName.MatchString(e.ID) && !sensitiveField.MatchString(e.ID)
				if lookup {
					list = s.inventoryListings(ctx, e.ID)
				}
				out[i] = describeModel(e, hints[e.ID], list, subRouter)
				out[i].Info.Incomplete = lookup && list == nil
			}
		}()
	}
	for i := range unique {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	return out
}
