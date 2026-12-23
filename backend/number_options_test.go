package main

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestConfiguredNumberChoices(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want []int
	}{
		{`[8,1,4]`, []int{1, 4, 8}},
		{`{"min":1,"max":8,"step":3}`, []int{1, 4, 7}},
		{`[5]`, []int{5}},
		{`[]`, nil}, {`[0,1]`, nil}, {`[1,1]`, nil}, {`[1,9]`, nil},
		{`{"min":1,"max":8,"step":0}`, nil},
		{`{"min":8,"max":1,"step":1}`, nil},
	} {
		var cfg numberOptions
		if err := json.Unmarshal([]byte(tc.raw), &cfg); err != nil {
			t.Fatal(err)
		}
		if got := cfg.choices(8); !slices.Equal(got, tc.want) {
			t.Errorf("%s: got %v", tc.raw, got)
		}
		out, err := json.Marshal(cfg)
		if err != nil || string(out) != tc.raw {
			t.Errorf("round trip %s: %s %v", tc.raw, out, err)
		}
	}
}

func TestModelBatchCounts(t *testing.T) {
	m := fixtureModel()
	legacy := m.public("token")
	if len(legacy.Counts.choices(8)) != 8 {
		t.Fatal("legacy batch defaults")
	}
	m.Profile.Counts = &numberOptions{values: []int{1, 4}}
	published := m.public("token")
	if !slices.Equal(published.Counts.choices(8), []int{1, 4}) || published.Options[0].Code != legacy.Options[0].Code {
		t.Fatal("batch options should not change the per-request mapping")
	}
	m.Profile.Counts = &numberOptions{values: []int{9}}
	if m.checkProfile() == nil || len(m.public("token").Options) > 0 {
		t.Fatal("invalid batch sizes published")
	}
}

func TestConfiguredDurationsOverrideLegacyRange(t *testing.T) {
	v := videoSpecs[0]
	in := videoInput{Prompt: "test", Resolution: v.Resolutions[0], Ratio: v.Ratios[0], Seconds: 7}
	if err := v.validateInput(in); err != nil {
		t.Fatal(err)
	}
	for _, options := range []numberOptions{{values: []int{5, 10}}, {Min: 5, Max: 12, Step: 5}} {
		v.Durations = &options
		for _, seconds := range []int{1, 5, 7, 10, 12} {
			in.Seconds = seconds
			_, err := v.payload(in)
			if (err == nil) != (seconds == 5 || seconds == 10) {
				t.Errorf("duration %d: %v", seconds, err)
			}
		}
	}
	v.Durations = &numberOptions{values: []int{0, 61}}
	if v.valid() {
		t.Fatal("invalid durations accepted")
	}
}

func TestVideoParameterContract(t *testing.T) {
	db := fixtureStore(t)
	h := newService(config{BaseURL: subRouterVideoBase, RedisAddr: "unused"}, db)
	spec := videoSpecs[0]
	save := func(code int) {
		t.Helper()
		m := model{ID: spec.Model, Routes: []string{"openai-video"}, VideoRoute: spec.Listing, VideoProfile: &spec}
		body, err := json.Marshal(tokenInfo{ID: "fixture-channel", Name: "Fixture", Models: []model{m}})
		must(t, err)
		call(t, h, "POST", "/admin/tokens", "application/json", bytes.NewReader(body), code)
	}
	catalog := func() videoChoice {
		t.Helper()
		var routes []videoChoice
		must(t, json.Unmarshal([]byte(call(t, h, "GET", "/video-models", "", nil, 200)), &routes))
		if len(routes) != 1 || routes[0].Protocol != nil || !slices.Equal(routes[0].AspectRatios, spec.Ratios) {
			t.Fatalf("unexpected public catalog %+v", routes)
		}
		return routes[0]
	}
	submit := func(in videoInput, code int) string {
		t.Helper()
		body, err := json.Marshal(in)
		must(t, err)
		return call(t, h, "POST", "/videos", "application/json", bytes.NewReader(body), code)
	}

	// Saved profiles without durations or defaults still supply the full UI contract.
	spec.Durations, spec.DefaultSeconds, spec.DefaultResolution, spec.DefaultRatio = nil, 0, "", ""
	save(200)
	route := catalog()
	if route.DefaultSeconds != 5 || route.DefaultResolution != "480p" || route.DefaultRatio != "16:9" ||
		route.Durations == nil || route.Durations.Min != 1 || route.Durations.Max != 15 || route.Durations.Step != 1 {
		t.Fatalf("invalid minimax-h3 parameters: %+v", route)
	}
	in := videoInput{Variant: route.Variant, Prompt: "test", Seconds: 16, Resolution: "480p", Ratio: "16:9"}
	if msg := submit(in, 400); !strings.Contains(msg, "不支持时长 16 秒") || !strings.Contains(msg, "1–15") {
		t.Fatal(msg)
	}

	spec.Durations = &numberOptions{values: []int{5, 10}}
	spec.DefaultSeconds, spec.DefaultResolution, spec.DefaultRatio = 7, "768p", "9:16"
	save(400)
	spec.DefaultSeconds = 10
	save(200)
	route = catalog()
	if route.DefaultSeconds != 10 || route.DefaultResolution != "768p" || route.DefaultRatio != "9:16" ||
		!slices.Equal(route.Durations.choices(60), []int{5, 10}) || route.EstimatedCredits != 1 {
		t.Fatalf("lost configured values: %+v", route)
	}
	in.Variant, in.Seconds = route.Variant, 7
	if msg := submit(in, 400); !strings.Contains(msg, "不支持时长 7 秒") {
		t.Fatal(msg)
	}
	in.Seconds, in.Resolution = 10, "720p"
	if msg := submit(in, 400); !strings.Contains(msg, "不支持该分辨率") {
		t.Fatal(msg)
	}
	in.Resolution, in.Ratio = "768p", "4:3"
	if msg := submit(in, 400); !strings.Contains(msg, "不支持该画幅") {
		t.Fatal(msg)
	}
	var count int
	must(t, db.pool.QueryRow(t.Context(), "SELECT count(*) FROM mira_credit_ledger").Scan(&count))
	if count != 0 {
		t.Fatal("invalid requests charged")
	}
	in.Ratio = "9:16"
	var clip videoInfo
	must(t, json.Unmarshal([]byte(submit(in, 202)), &clip))
	checkJobCredits(t, db, clip.ID, 1, -route.EstimatedCredits)
}
