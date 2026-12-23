package main

import (
	"bytes"
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type fakeMediaCloud struct {
	denied, offline, corrupt bool
	files                    map[string][]byte
	puts                     int
}

func (c *fakeMediaCloud) checkPrivate(context.Context) error {
	if c.denied {
		return errors.New("public bucket")
	}
	return nil
}

func (c *fakeMediaCloud) put(_ context.Context, key, kind string, r io.Reader) error {
	if c.offline {
		return errors.New("offline")
	}
	if _, ok := c.files[key]; ok || kind != "image/png" {
		return errors.New("unexpected upload")
	}
	b, err := io.ReadAll(r)
	if err == nil {
		c.files[key] = b
		c.puts++
	}
	return err
}

func (c *fakeMediaCloud) stat(_ context.Context, key string) (mediaInfo, error) {
	b, ok := c.files[key]
	if !ok {
		return mediaInfo{}, os.ErrNotExist
	}
	var sums []byte
	for i := 0; i < len(b); i += 4 << 20 {
		h := sha1.Sum(b[i:min(i+(4<<20), len(b))])
		sums = append(sums, h[:]...)
	}
	tag := byte(0x16)
	if len(sums) > 20 {
		tag = 0x96
		h := sha1.Sum(sums)
		sums = h[:]
	}
	return mediaInfo{int64(len(b)), base64.URLEncoding.EncodeToString(append([]byte{tag}, sums...))}, nil
}

func (c *fakeMediaCloud) get(_ context.Context, key string, w io.Writer) error {
	b := c.files[key]
	if c.corrupt {
		b = b[:len(b)-1]
	}
	_, err := w.Write(b)
	return err
}

func TestMediaSync(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	fake := &fakeMediaCloud{files: map[string][]byte{}}
	m := &mediaMirror{root: root, cloud: fake}
	db := &store{dir: root, mirror: m}
	u := user{ID: randomID()}
	dir := db.workspaceDir(u)
	must(t, os.MkdirAll(dir, 0700))
	var name string
	var data []byte
	for _, size := range []int{512, qiniuBlock, qiniuBlock + 1} {
		data = make([]byte, size)
		copy(data, "\x89PNG\r\n\x1a\n")
		name = fmt.Sprintf("%x", sha256.Sum256(data))
		must(t, os.WriteFile(filepath.Join(dir, name), data, 0600))
	}
	must(t, os.WriteFile(filepath.Join(dir, "workspace.json"), []byte("private"), 0600))
	must(t, os.Symlink(filepath.Join(dir, name), filepath.Join(dir, strings.Repeat("f", 64))))
	fake.denied = true
	if m.sync(ctx) == nil || fake.puts != 0 {
		t.Fatal("uploaded without checking private access")
	}
	fake.denied = false
	fake.offline = true
	if m.sync(ctx) == nil {
		t.Fatal("failed uploads were not reported")
	}
	fake.offline = false
	must(t, m.sync(ctx))
	must(t, m.sync(ctx))
	m.verified = nil
	must(t, m.sync(ctx))
	if fake.puts != 3 || len(fake.files) != 3 {
		t.Fatal("expected exactly three uploads")
	}
	path := filepath.Join(dir, name)
	key := "joker-design/workspaces/" + u.ID + "/" + name
	must(t, os.Remove(path))
	fake.corrupt = true
	if db.ensureMedia(ctx, path) == nil {
		t.Fatal("corrupt data accepted")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("partial file committed")
	}
	fake.corrupt = false
	r := httptest.NewRequest("GET", "/workspace/assets/"+name, nil)
	r.SetPathValue("name", name)
	w := httptest.NewRecorder()
	db.workspaceAsset(w, r, user{ID: randomID()})
	if w.Code != 404 {
		t.Fatal("cross-user access")
	}
	w = httptest.NewRecorder()
	db.workspaceAsset(w, r, u)
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), data) {
		t.Fatal("workspace restoration failed")
	}
	fake.files[key] = []byte("conflict")
	m.verified = nil
	if m.sync(ctx) == nil || string(fake.files[key]) != "conflict" {
		t.Fatal("conflicting key overwritten")
	}
}

func TestMediaScope(t *testing.T) {
	video := "videos/" + strings.Repeat("a", 32) + "/" + randomID() + "/"
	for _, rel := range []string{"assets/" + randomID() + "-ref.png", video + "poster.jpg", video + "source.mp4", video + "thumbnails/0001.jpg"} {
		if mediaKey(rel) != "joker-design/"+rel {
			t.Fatal(rel)
		}
	}
	for _, rel := range []string{"state.json", "../config.local.json", "workspaces/../../data", "assets/private.jpg", video + "job.json", video + "query.json", video + "submit.json", video + "waveform-v1.bin", video + ".input-x.mp4"} {
		if mediaKey(rel) != "" {
			t.Fatal(rel)
		}
	}
}

func TestMediaConfig(t *testing.T) {
	for _, k := range []string{"BUCKET", "ACCESS_KEY", "SECRET_KEY"} {
		t.Setenv("MIRA_QINIU_"+k, "")
	}
	if c, err := newKodo(qiniuConfig{}); c != nil || err != nil {
		t.Fatal("local mode failed")
	}
	t.Setenv("MIRA_QINIU_BUCKET", "test")
	if _, err := newKodo(qiniuConfig{}); err == nil {
		t.Fatal("incomplete credentials accepted")
	}
	if strings.Contains(kodoError("下载", errors.New("private-url")).Error(), "private-url") {
		t.Fatal("SDK error leaked")
	}
}
