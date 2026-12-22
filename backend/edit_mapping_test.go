package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

func TestConfiguredEditEndToEnd(t *testing.T) {
	// A synthetic PNG header is sufficient to exercise the input MIME check.
	ref := []byte("\x89PNG\r\n\x1a\nfixture")
	sent := 0
	h := backend(t, func(w http.ResponseWriter, r *http.Request) {
		sent++
		if r.URL.Path != "/v1/images/edits" || r.Header.Get("Content-Type") != "application/json" {
			t.Error("unexpected edit transport")
		}
		var got map[string]any
		want := map[string]any{
			"model": "demo", "prompt": "p", "n": float64(1),
			"size": "7:4", "quality": "fine", "resolution": "large",
			"image_urls": []any{"data:image/png;base64," + base64.StdEncoding.EncodeToString(ref)},
		}
		if json.NewDecoder(r.Body).Decode(&got) != nil || !reflect.DeepEqual(got, want) {
			t.Error("incorrect edit mapping")
		}
		w.WriteHeader(http.StatusAccepted)
		fmt.Fprint(w, `{"id":"async","status":"pending"}`)
	})
	const configBody = `{"id":"fixture-channel","name":"channel","models":[{"id":"demo","profile":{"rules":[{"kind":"generation","use_default":true},{"kind":"edit-json","quality_label":"高清","tier":"大","ratio":"7:4","size":"7:4","quality":"fine","resolution":"large"}]}}]}`
	save := func(data string, status int) {
		call(t, h, "POST", "/admin/tokens", "application/json", strings.NewReader(data), status)
	}
	save(strings.Replace(configBody, "edit-json", "", 1), 400)
	save(configBody, 200)
	var list struct{ Data []publicModel }
	raw := call(t, h, "GET", "/models", "", nil, 200)
	if json.Unmarshal([]byte(raw), &list) != nil || len(list.Data) != 1 || len(list.Data[0].Options) != 2 {
		t.Fatal("missing catalog")
	}
	submit := func(i int, extra string, status int) {
		var buf bytes.Buffer
		m := multipart.NewWriter(&buf)
		for name, value := range map[string]string{"model": "demo", "prompt": "p", "option": list.Data[0].Options[i].Code, "n": "1"} {
			m.WriteField(name, value)
		}
		if extra != "" {
			m.WriteField(extra, "unexpected")
		}
		file, _ := m.CreateFormFile("image", "sample.png")
		file.Write(ref)
		m.Close()
		call(t, h, "POST", "/images/edits", m.FormDataContentType(), &buf, status)
	}
	submit(0, "", 403)
	submit(1, "image_urls", 400)
	submit(1, "quality", 400)
	submit(1, "option", 400)
	submit(1, "", 202)
	save(strings.Replace(configBody, "edit-json", "edit-multipart", 1), 200)
	submit(1, "", 403)
	if sent != 1 {
		t.Errorf("unexpected upstream call count %d", sent)
	}
}
