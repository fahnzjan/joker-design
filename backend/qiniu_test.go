package main

import (
	"bytes"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/qiniu/go-sdk/v7/storagev2/apis"
	"github.com/qiniu/go-sdk/v7/storagev2/credentials"
	httpclient "github.com/qiniu/go-sdk/v7/storagev2/http_client"
	"github.com/qiniu/go-sdk/v7/storagev2/region"
	"github.com/qiniu/go-sdk/v7/storagev2/uplog"
)

type kodoHTTP func(*http.Request) *http.Response

func (h kodoHTTP) Do(req *http.Request) (*http.Response, error) {
	return h(req), nil
}

func TestKodoSDK(t *testing.T) {
	if uplog.IsUplogEnabled() {
		uplog.DisableUplog()
		defer uplog.EnableUplog()
	}
	private, exists := false, false
	var assembled bool
	var blocks atomic.Int32
	key := "joker-design/assets/" + randomID() + "-0.png"
	creds := credentials.NewCredentials("example", "test")
	client := kodoHTTP(func(r *http.Request) *http.Response {
		if r.URL.Scheme != "https" {
			t.Fatal("expected HTTPS")
		}
		w := httptest.NewRecorder()
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Reqid", "test")
		switch r.URL.Path {
		case "/v2/bucketInfo":
			if r.URL.Query().Get("bucket") != "test-bucket" || r.Header.Get("Authorization") == "" {
				t.Fatal("bad bucket query")
			}
			if private {
				io.WriteString(w, `{"private":1}`)
			} else {
				io.WriteString(w, `{"private":0}`)
			}
		case "/stat/" + base64.URLEncoding.EncodeToString([]byte("test-bucket:"+key)):
			if exists {
				io.WriteString(w, `{"fsize":4,"hash":"qetag"}`)
			} else {
				w.WriteHeader(612)
				io.WriteString(w, `{"error":"no such file or directory"}`)
			}
		case "/":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Fatal(err)
			}
			token := strings.Split(r.FormValue("token"), ":")
			if len(token) != 3 || r.FormValue("key") != key {
				t.Fatal("bad upload scope")
			}
			policy, err := base64.URLEncoding.DecodeString(token[2])
			if err != nil || !strings.Contains(string(policy), `"insertOnly":1`) || !strings.Contains(string(policy), "test-bucket:"+key) {
				t.Fatal("upload allows overwrites")
			}
			exists = true
			io.WriteString(w, `{"hash":"qetag"}`)
		case "/mkblk/4194304", "/mkblk/1":
			blocks.Add(1)
			io.Copy(io.Discard, r.Body)
			io.WriteString(w, `{"ctx":"block","expired_at":2200000000}`)
		default:
			if strings.HasPrefix(r.URL.Path, "/mkfile/4194305/") {
				body, _ := io.ReadAll(r.Body)
				assembled = string(body) == "block,block"
				io.WriteString(w, `{"hash":"test"}`)
			} else {
				t.Errorf("unexpected route %s", r.URL.Path)
				w.WriteHeader(400)
			}
		}
		resp := w.Result()
		resp.Request = r
		return resp
	})
	opts := httpclient.Options{Credentials: creds, Regions: region.GetRegionByID("z0", true), BasicHTTPClient: client}
	k := kodo{bucket: "test-bucket", creds: creds, api: apis.NewStorage(&opts), up: newMediaUploader(opts)}
	if k.checkPrivate(t.Context()) == nil {
		t.Fatal("public bucket accepted")
	}
	private = true
	must(t, k.checkPrivate(t.Context()))
	if _, err := k.stat(t.Context(), key); !os.IsNotExist(err) {
		t.Fatal("expected missing key", err)
	}
	must(t, k.put(t.Context(), key, "image/png", strings.NewReader("data")))
	info, err := k.stat(t.Context(), key)
	if err != nil || info != (mediaInfo{4, "qetag"}) {
		t.Fatal(info, err)
	}
	must(t, k.put(t.Context(), key+"-large", "video/mp4", bytes.NewReader(make([]byte, qiniuBlock+1))))
	if !assembled || blocks.Load() != 2 {
		t.Fatal("multipart upload incomplete")
	}
}
