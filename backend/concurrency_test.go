package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// Hold requests after admission, before decoding, without sending a paid POST.
type gatedBody struct {
	entered chan<- string
	release <-chan struct{}
	path    string
}

func (b gatedBody) Read([]byte) (int, error) {
	b.entered <- b.path
	<-b.release
	return 0, io.EOF
}

func TestIndependentGenerationLimits(t *testing.T) {
	h := newServiceWithTransport(config{BaseURL: "https://mock.invalid/v1"}, fixtureStore(t), mockTransport(func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected upstream call") }))
	entered := make(chan string, 18)
	done := make(chan int, 18)
	release := make(chan struct{})
	var wg sync.WaitGroup
	unblock := sync.OnceFunc(func() { close(release); wg.Wait() })
	defer unblock()
	request := func(path string, body io.Reader) int {
		r := httptest.NewRequest("POST", path, body)
		c := sessionCookie(r)
		c.Value = c.Name
		r.AddCookie(c)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	paths := []string{"/images/generations", "/videos"}
	for i := 0; i < 8; i++ {
		for _, path := range paths {
			wg.Add(1)
			go func() { defer wg.Done(); done <- request(path, gatedBody{entered, release, path}) }()
			select {
			case <-entered:
			case code := <-done:
				t.Fatalf("%s request %d rejected with %d", path, i+1, code)
			case <-time.After(5 * time.Second):
				t.Fatal("submission stalled")
			}
		}
	}
	for _, path := range append(paths, "/images/edits") {
		if code := request(path, strings.NewReader("{}")); code != 429 {
			t.Fatalf("%s overflow: %d", path, code)
		}
	}
	// Neither listing clips nor polling an unknown ID should see the submission limit.
	call(t, h, "GET", "/videos", "", nil, 200)
	call(t, h, "GET", "/videos/"+randomID(), "", nil, 404)
	unblock()
	for _, path := range paths {
		if code := request(path, strings.NewReader("")); code != 400 {
			t.Fatalf("%s slot not released: %d", path, code)
		}
	}
}
