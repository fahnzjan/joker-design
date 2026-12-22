package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const mockKey = "mock-server-only-key"

var generation = generationBody(fixtureModel().public("fixture-channel"), "test")

func backend(t *testing.T, fn http.HandlerFunc) http.Handler {
	t.Helper()
	up := mockTransport(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+mockKey || r.Header.Get("Cookie") != "" || r.URL.RawQuery != "" {
			t.Error("unexpected upstream credentials or query")
		}
		fn(w, r)
	})
	db := fixtureStore(t)
	return newServiceWithTransport(config{BaseURL: "https://mock.invalid/v1"}, db, up)
}

func call(t *testing.T, h http.Handler, method, path, typ string, body io.Reader, code int) string {
	t.Helper()
	r := httptest.NewRequest(method, path, body)
	r.Header.Set("Authorization", "Bearer browser")
	cookie := sessionCookie(r)
	cookie.Value = cookie.Name
	r.AddCookie(cookie)
	r.Header.Set("Content-Type", typ)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != code {
		t.Fatalf("expected %d, got %d: %s", code, w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String()+fmt.Sprint(w.Header()), mockKey) {
		t.Fatal("secret exposed")
	}
	return w.Body.String()
}

func TestModels(t *testing.T) {
	h := backend(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			t.Error("wrong path")
		}
		w.Header().Set("X-Debug", mockKey)
		fmt.Fprintf(w, `{"data":[{"id":"gpt-image-2","supported_endpoint_types":["image-edit","image-generation"],"secret":"%s"}]}`, mockKey)
	})
	out := call(t, h, "POST", "/admin/discover", "application/json", strings.NewReader(`{"id":"fixture-channel"}`), 200)
	if !strings.Contains(out, "image-edit") {
		t.Error("missing model capabilities")
	}
}

func TestGenerateAndPoll(t *testing.T) {
	h := backend(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/images/generations":
			var f fields
			if json.NewDecoder(r.Body).Decode(&f) != nil || f.Prompt != "test" || f.N != 1 {
				t.Error("fields")
			}
			w.WriteHeader(202)
			fmt.Fprint(w, `{"id":"abc_123","status":"pending"}`)
		case "/v1/tasks/abc_123":
			fmt.Fprint(w, `{"status":"completed","result":{"images":[{"b64_json":"iVBORw=="}]}}`)
		default:
			t.Error("unexpected route")
		}
	})
	var result imageResponse
	out := call(t, h, "POST", "/images/generations", "application/json", strings.NewReader(generation), 202)
	if json.Unmarshal([]byte(out), &result) != nil || result.ID == "" {
		t.Fatal("missing task")
	}
	call(t, h, "GET", "/tasks/abc_123", "", nil, 400)
	call(t, h, "GET", "/tasks/"+result.ID+"0", "", nil, 400)
	if !strings.Contains(call(t, h, "GET", "/tasks/"+result.ID, "", nil, 200), "iVBORw==") {
		t.Error("missing result")
	}
}

func TestEdit(t *testing.T) {
	img := []byte("\x89PNG\r\n\x1a\nmock")
	h := backend(t, func(w http.ResponseWriter, r *http.Request) {
		file, header, err := r.FormFile("image")
		if err != nil {
			t.Error(err)
			return
		}
		defer file.Close()
		b, _ := io.ReadAll(file)
		if !bytes.Equal(b, img) || header.Header.Get("Content-Type") != "image/png" || r.FormValue("model") != "gpt-image-2" {
			t.Error("wrong multipart body")
		}
		fmt.Fprint(w, `{"data":[{"url":"https://example.invalid/out.png"}]}`)
	})
	var b bytes.Buffer
	m := multipart.NewWriter(&b)
	for k, v := range map[string]string{"prompt": "测试", "model": "gpt-image-2", "option": fixtureModel().public("fixture-channel").Options[1].Code, "n": "1"} {
		m.WriteField(k, v)
	}
	part, _ := m.CreateFormFile("image", "in.png")
	part.Write(img)
	m.Close()
	if !strings.Contains(call(t, h, "POST", "/images/edits", m.FormDataContentType(), &b, 200), "out.png") {
		t.Error("missing url")
	}
}

func TestNoUpstreamOnInvalidInput(t *testing.T) {
	h := backend(t, func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected request") })
	call(t, newService(config{}, testStore(t, t.TempDir())), "GET", "/models", "", nil, 200)
	call(t, h, "GET", "/chat/completions", "", nil, 404)
	call(t, h, "POST", "/images/generations", "application/json", strings.NewReader(strings.Replace(generation, `"n":1`, `"n":10`, 1)), 400)
	call(t, h, "POST", "/images/generations", "application/json", strings.NewReader(strings.Replace(generation, `"n":1`, `"n":1,"base_url":"http://bad"`, 1)), 400)
	call(t, h, "POST", "/images/edits", "text/plain", strings.NewReader("x"), 400)
}

func TestProviderFailures(t *testing.T) {
	for _, status := range []int{200, 307, 401, 500} {
		h := backend(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Location", "/do-not-follow")
			if r.URL.Path != "/v1/images/generations" {
				t.Error("redirect followed")
			}
			w.WriteHeader(status)
			fmt.Fprintf(w, `{"error":{"message":"%s"}}`, mockKey)
		})
		call(t, h, "POST", "/images/generations", "application/json", strings.NewReader(generation), 502)
	}
}

// Exercise the HTTP boundary without binding ports or sending data over a network.
type mockTransport http.HandlerFunc

func (fn mockTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Body != nil {
		defer r.Body.Close()
	}
	w := httptest.NewRecorder()
	fn(w, r)
	return w.Result(), nil
}
