package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestFrameMapping(t *testing.T) {
	square := imageRule{Kind: "generation", Tier: "2K", Size: "2048x2048", Ratio: "1:1"}
	for _, id := range []string{"gemini-nano-banana-3", "gemini-3-pro-image", "gemini-nano-banana-2.1"} {
		m := model{ID: id, gatewayChannel: "4K生图", Profile: &profile{Rules: []imageRule{square}}}
		before := m.public("fixture")
		opt := before.Options[0]
		if len(opt.Frames) < 2 || opt.Ratio != "" {
			t.Fatal("legacy square still locks the catalog")
		}
		for _, f := range opt.Frames {
			r, ok := m.framedRule(square, f.Ratio)
			if !ok || !matchesSize(f.Ratio, r.Size) || r.Size != f.Pixels || r.Tier != "2K" {
				t.Fatal("frame mismatch")
			}
			if f.Ratio != "1:1" && (!f.Custom || r.Size == square.Size) {
				t.Fatal("square override")
			}
		}
		if r, ok := m.framedRule(square, ""); !ok || r != square {
			t.Fatal("legacy request changed")
		}
		if !reflect.DeepEqual(before, m.public("fixture")) || m.Profile.Rules[0] != square {
			t.Fatal("mutated saved settings")
		}
		m.gatewayChannel = "other"
		if _, ok := m.framedRule(square, "16:9"); ok {
			t.Fatal("inferred route from model ID")
		}
		m.Profile.SizeMode = customPixels
		if r, ok := m.framedRule(square, "9:16"); !ok || r.Size != "1152x2048" {
			t.Fatal("explicit custom mode not honored")
		}
		m.Profile.SizeMode = configuredSize
		if _, ok := m.framedRule(square, "9:16"); ok {
			t.Fatal("configured size overridden")
		}
	}
}

func TestFrameSafetyAndCompatibility(t *testing.T) {
	m := model{ID: "m", Profile: &profile{Rules: []imageRule{{Kind: "generation", Tier: "small", Size: "1536x1024"}}}}
	must(t, m.checkProfile())
	if r, ok := m.framedRule(m.Profile.Rules[0], "3:2"); !ok || r.Ratio != "3:2" || r.Size != "1536x1024" {
		t.Fatal("ratio-free pixel mapping failed")
	}
	for _, r := range []imageRule{{Kind: "generation", Default: true}, {Kind: "generation", Tier: "2K", Size: "2K"}, {Kind: "generation", Tier: "2K", Resolution: "2K"}, {Kind: "generation", Tier: "2K", Size: "3:2"}} {
		if _, ok := m.framedRule(r, "9:16"); ok {
			t.Fatal("unknown protocol accepted arbitrary frame")
		}
	}
	if _, _, err := imageRequest(imageMeta{Fields: fields{Ratio: "3:2"}}, imageRule{Kind: "generation", Ratio: "3:2", Size: "1024x1024"}); err == nil {
		t.Fatal("inconsistent upstream size")
	}
	for _, bad := range []string{"1:0", "0:1", "-1:2", "16:9 ", "999999:1", "1024x1024", "16:9&size=1"} {
		f := fields{Model: "m", Option: strings.Repeat("a", 32), N: 1, Prompt: "p", Ratio: bad}
		if f.valid() {
			t.Fatal("malformed ratio accepted")
		}
	}
}

func TestFrameTransportAndHistory(t *testing.T) {
	for _, tc := range []struct{ channel, id, kind, ratio, wantSize, resolution, transport string }{
		{"4K生图", "gemini-nano-banana-3", "generation", "16:9", "1024x576", "", "json"},
		{"4K生图", "gemini-3-pro-image", "edit-multipart", "9:16", "576x1024", "", "multipart"},
		{"4K生图", "gemini-nano-banana-2.1", "edit-json", "3:4", "768x1024", "", "json"},
		{"PixStudio", "seedream-5-5", "generation", "21:9", "21:9", "1.5K", "json"},
		{"PixStudio", "seedream-5-5", "edit-multipart", "3:2", "3:2", "1.5K", "json"},
	} {
		t.Run(tc.id+"-"+tc.kind, func(t *testing.T) {
			db := fixtureStore(t)
			rule := imageRule{Kind: tc.kind, Tier: "1K", Ratio: "1:1", Size: "1024x1024"}
			if tc.resolution != "" {
				rule = imageRule{Kind: tc.kind, Tier: tc.resolution, Resolution: tc.resolution}
			}
			m := model{ID: tc.id, Profile: &profile{Rules: []imageRule{rule}}}
			seed(t, db, func(tx pgx.Tx) {
				_, err := tx.Exec(t.Context(), "UPDATE mira_tokens SET name=$1", tc.channel)
				must(t, err)
				must(t, saveModels(t.Context(), tx, tokenInfo{ID: "fixture-channel", Models: []model{m}}))
			})
			sent := 0
			service := newServiceWithTransport(config{BaseURL: "https://subrouter.ai/v1"}, db, mockTransport(func(w http.ResponseWriter, r *http.Request) {
				sent++
				payload := map[string]any{}
				if tc.transport == "multipart" {
					must(t, r.ParseMultipartForm(4096))
					if len(r.MultipartForm.File["image"]) != 1 {
						t.Fatal("missing source image")
					}
					for k, v := range r.MultipartForm.Value {
						payload[k] = v[0]
					}
				} else {
					must(t, json.NewDecoder(r.Body).Decode(&payload))
					if rule.edit() && payload["image_urls"] == nil {
						t.Fatal("expected JSON reference")
					}
				}
				if payload["size"] != tc.wantSize || payload["ratio"] != nil || payload["option"] != nil || payload["quality"] != nil {
					t.Fatal("untrusted or incorrect size mapping")
				}
				if tc.resolution == "" && payload["resolution"] != nil || tc.resolution != "" && payload["resolution"] != tc.resolution {
					t.Fatal("resolution changed")
				}
				fmt.Fprint(w, `{"status":"pending","id":"test-task"}`)
			}))
			var list struct{ Data []publicModel }
			must(t, json.Unmarshal([]byte(call(t, service, "GET", "/models", "", nil, 200)), &list))
			opt := list.Data[0].Options[0]
			send := func(ratio string, status int) {
				t.Helper()
				if !rule.edit() {
					body, err := json.Marshal(fields{Model: m.ID, Prompt: "test", Option: opt.Code, N: 1, Ratio: ratio})
					must(t, err)
					call(t, service, "POST", "/images/generations", "application/json", bytes.NewReader(body), status)
				} else {
					var buf bytes.Buffer
					mw := multipart.NewWriter(&buf)
					for k, v := range map[string]string{"model": m.ID, "option": opt.Code, "prompt": "test", "n": "1", "ratio": ratio} {
						must(t, mw.WriteField(k, v))
					}
					f, err := mw.CreateFormFile("image", "test.png")
					must(t, err)
					_, err = f.Write([]byte("\x89PNG\r\n\x1a\ntest"))
					must(t, err)
					must(t, mw.Close())
					call(t, service, "POST", "/images/edits", mw.FormDataContentType(), &buf, status)
				}
			}
			send("0:1", 400)
			send("11:13", 400)
			send(tc.ratio, 200)
			if sent != 1 {
				t.Fatal("unexpected upstream request count")
			}
			var rec generationRecord
			must(t, db.pool.QueryRow(t.Context(), "SELECT document FROM mira_generations").Scan(&rec))
			if rec.Ratio != tc.ratio || rec.Size != tc.wantSize || rec.Tier != rule.Tier {
				t.Fatal("history mismatch")
			}
		})
	}
}

func TestDuplicateFrameField(t *testing.T) {
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for _, ratio := range []string{"1:1", "3:2"} {
		must(t, w.WriteField("ratio", ratio))
	}
	for k, v := range map[string]string{"option": strings.Repeat("a", 32), "model": "m", "n": "1", "prompt": "test"} {
		must(t, w.WriteField(k, v))
	}
	f, err := w.CreateFormFile("image", "test.png")
	must(t, err)
	_, err = f.Write([]byte("\x89PNG\r\n\x1a\ntest"))
	must(t, err)
	must(t, w.Close())
	r := httptest.NewRequest("POST", "/images/edits", &buf)
	r.Header.Set("Content-Type", w.FormDataContentType())
	if parseImageRequest(r, &imageMeta{}) == nil {
		t.Fatal("accepted duplicate ratios")
	}
}
