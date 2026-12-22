package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGenerationParametersRedact(t *testing.T) {
	data := []byte(`{"data":[{"b64_json":"ABC","url":"https://host.invalid?a=123","api_key":"SECRET","message":"oops raw-key","token":"SECRET","authorization":"SECRET"}],"usage":{"completion_tokens":99},"id":9007199254740993}`)
	text := parameterText(data, "raw-key")
	if strings.Contains(text, "SECRET") || strings.Contains(text, "ABC") || strings.Contains(text, "raw-key") || strings.Contains(text, "host.invalid") ||
		!strings.Contains(text, "9007199254740993") || !strings.Contains(text, "99") || !json.Valid([]byte(text)) {
		t.Fatal("redaction or precision lost")
	}
}

func TestAdminVideoParameters(t *testing.T) {
	db := fixtureStore(t)
	l := videoListing()
	item := describeModel(discoveryEntry{ID: l.Model}, merchantHint{}, []marketplaceListing{l}, true)
	h := newServiceWithTransport(config{BaseURL: subRouterVideoBase}, db, mockTransport(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/videos":
			fmt.Fprint(w, `{"id":"job-42","status":"queued","progress":0}`)
		case "/v1/videos/job-42":
			fmt.Fprintf(w, `{"status":"in_progress","progress":25,"note":"%s","secret":"secret-data"}`, mockKey)
		default:
			t.Fatal("unexpected upstream call")
		}
	}))
	body, err := json.Marshal(tokenInfo{ID: "fixture-channel", Name: "Fixture", Models: []model{item.model}})
	must(t, err)
	call(t, h, "POST", "/admin/tokens", "application/json", bytes.NewReader(body), 200)
	var routes []videoChoice
	must(t, json.Unmarshal([]byte(call(t, h, "GET", "/video-models", "", nil, 200)), &routes))
	var clip videoInfo
	data := call(t, h, "POST", "/videos", "application/json", strings.NewReader(`{"variant":"`+routes[0].Variant+`","prompt":"云层翻涌","ratio":"16:9","seconds":5,"resolution":"720p"}`), 200)
	must(t, json.Unmarshal([]byte(data), &clip))
	poll := call(t, h, "GET", "/videos/"+clip.ID, "", nil, 200)
	list := call(t, h, "GET", "/admin/generations?status=processing&q=云层", "", nil, 200)
	if !strings.Contains(list, "云层翻涌") || strings.Contains(data+poll, "云层翻涌") || strings.Contains(list+data+poll, "job-42") {
		t.Fatal("prompt or identifier boundary")
	}
	url := "/admin/generations?kind=video&user_id=u1&detail=" + clip.ID
	detail := call(t, h, "GET", url, "", nil, 200)
	var p generationParameters
	must(t, json.Unmarshal([]byte(detail), &p))
	if p.Submit == nil || p.Query == nil || !strings.Contains(p.Submit.Request, "云层翻涌") || !strings.Contains(p.Submit.Response, "job-42") ||
		!strings.Contains(p.Query.Response, `"progress": 25`) || strings.Contains(detail, "secret-data") {
		t.Fatal("video parameters missing or unsafe")
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
	if w.Code == 200 || strings.Contains(w.Body.String(), "job-42") {
		t.Fatal("unrestricted access")
	}
}
