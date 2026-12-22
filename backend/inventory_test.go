package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestInventoryIncludesUnreviewedModels(t *testing.T) {
	s := service{cfg: config{BaseURL: subRouterVideoBase}}
	s.client = &http.Client{Transport: videoTransport(func(r *http.Request) (*http.Response, error) {
		res := &http.Response{StatusCode: 200, Header: http.Header{}}
		if r.Method != "GET" {
			t.Error("unexpected method")
		}
		if r.URL.Path == "/v1/models" {
			res.Body = io.NopCloser(strings.NewReader(`{"data":[
    {"id":"gpt-image-2.6-sunburst","supported_endpoint_types":["image-generation"]},
    {"id":"minimax-h3-lite"},{"id":"chat","supported_endpoint_types":["openai"]},
    {"id":"unknown","supported_parameters":["size","seed","authorization","bad<>"]},
    {"id":"both","supported_endpoint_types":["openai-video"]},
    {"id":"both","supported_endpoint_types":["openai-image"]}]}`))
			return res, nil
		}
		if r.URL.Host != "subrouter.ai" || r.URL.Path != "/api/marketplace/models" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("unexpected public request")
		}
		id := r.URL.Query().Get("model")
		l := marketplaceListing{ID: 100, Model: id, Status: 1, Endpoints: videoEndpoints, Category: "video", ParamsDoc: "| 参数 | 类型 | 必填 | 说明 |\n| seconds | int | 否 | 4-30 秒 |\n| resolution | string | 否 | 480p、768p |\n| api_key | string | 是 | forbidden |"}
		switch id {
		case "minimax-h3-lite":
		case "gpt-image-2.6-sunburst":
			l.Category = "image"
			l.Endpoints = imageEndpoints
			l.ParamsDoc = ""
		default:
			res.StatusCode = 503
		}
		body, _ := json.Marshal(map[string]any{"success": true, "total": 1, "data": []marketplaceListing{l}})
		res.Body = io.NopCloser(strings.NewReader(string(body)))
		return res, nil
	})}
	w := httptest.NewRecorder()
	s.discover(w, httptest.NewRequest("POST", "/admin/discover?inventory=1&configure=1", strings.NewReader(`{"key":"mock-only-sentinel"}`)), user{})
	var list []inventoryItem
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &list) != nil || len(list) != 5 {
		t.Fatal("incomplete inventory")
	}
	for _, v := range []string{"forbidden", "authorization", "mock-only-sentinel", "params_doc", "suggestions"} {
		if strings.Contains(w.Body.String(), v) {
			t.Fatal("unexpected output")
		}
	}
	for i, want := range []string{"image-generation,image-edit,openai-video", "other", "image-generation", "openai-video", ""} {
		if strings.Join(list[i].Info.Types, ",") != want {
			t.Fatalf("wrong type at %d", i)
		}
	}
	if len(list[2].Info.Parameters) != 0 || list[2].canEdit() {
		t.Fatal("invented image capability")
	}
	if len(list[3].Info.Parameters) != 2 || list[3].Info.Parameters[0].Detail != "4-30 秒" || list[3].videoEnabled() {
		t.Fatal("read-only video parameters")
	}
	if len(list[4].Info.Parameters) != 2 || list[4].configured() || !list[4].Info.Incomplete {
		t.Fatal("unknown fallback")
	}
}

func TestInventoryNoMerchantGuessing(t *testing.T) {
	e := discoveryEntry{ID: "example"}
	a := marketplaceListing{Model: e.ID, Slug: "a", ID: 1, Status: 1, Endpoints: videoEndpoints, ParamsDoc: "duration\tint\t否\t5 秒"}
	b := a
	b.ID = 2
	b.Slug = "b"
	b.ParamsDoc = "duration\tint\t否\t10 秒"
	list := []marketplaceListing{a, b}
	item := describeModel(e, merchantHint{}, list, true)
	if !item.Info.Ambiguous || item.Info.Listing != 0 || len(item.Info.Parameters) != 0 || len(item.Info.Types) != 1 {
		t.Fatal("ambiguous merchant data mixed")
	}
	item = describeModel(e, merchantHint{slug: "b"}, list, true)
	if item.Info.Ambiguous || item.Info.Listing != 2 || len(item.Info.Parameters) != 1 || item.Info.Parameters[0].Detail != "10 秒" {
		t.Fatal("merchant parameters missing")
	}
	b.Endpoints = imageEndpoints
	if len(describeModel(e, merchantHint{}, []marketplaceListing{a, b}, true).Info.Types) > 0 {
		t.Fatal("ambiguous type")
	}
}

func TestInventoryCustomGateway(t *testing.T) {
	s := service{cfg: config{BaseURL: "https://example.invalid/v1"}}
	got := s.inventory(t.Context(), []discoveryEntry{{ID: "one", Routes: []string{"openai-image"}}, {ID: "two", Routes: []string{"chat"}}}, nil)
	if len(got) != 2 || got[0].configured() || len(got[0].Info.Types) != 2 || got[1].Info.Types[0] != "other" {
		t.Fatal("custom inventory")
	}
}

func TestInventoryImageExamples(t *testing.T) {
	rows := parameterRows(`图片尺寸示例 size="1024x1024" size="2048x2048" background="transparent" size="1024x1024"`, nil)
	if len(rows) != 2 || rows[0].Detail != "文档示例 · 1024x1024、2048x2048" || rows[1].Name != "background" {
		t.Fatal("image documentation examples")
	}
}
