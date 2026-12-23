package main

import (
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"golang.org/x/sync/singleflight"
)

// Deliberately exclude metadata, credentials, temporary exports and job snapshots.
var mediaPath = regexp.MustCompile(`^(workspaces/[a-f0-9]{48}/[a-f0-9]{64}|videos/[a-f0-9]{32}/[a-f0-9]{48}/(source\.mp4|poster\.jpg|thumbnails/[0-9]{4}\.jpg))$`)

func mediaKey(rel string) string {
	rel = filepath.ToSlash(rel)
	name, asset := strings.CutPrefix(rel, "assets/")
	if !(asset && isLocalAsset(name)) && !mediaPath.MatchString(rel) {
		return ""
	}
	return "joker-design/" + rel
}

type mediaInfo struct {
	size int64
	etag string
}

type mediaCloud interface {
	checkPrivate(context.Context) error
	stat(context.Context, string) (mediaInfo, error)
	put(context.Context, string, string, io.Reader) error
	get(context.Context, string, io.Writer) error
}

// Match Qiniu's standard 4 MiB QETag for form and multipart v1 uploads.
const qiniuBlock = 4 << 20

func inspectMedia(f *os.File, key string) (mediaInfo, string, error) {
	var head [512]byte
	n, err := f.ReadAt(head[:], 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return mediaInfo{}, "", err
	}
	kind := http.DetectContentType(head[:n])
	if (strings.HasSuffix(key, ".mp4") && kind != "video/mp4") || (!strings.HasSuffix(key, ".mp4") && mimeExt(kind) == "") {
		return mediaInfo{}, "", errors.New("无法识别媒体类型")
	}
	var blocks []byte
	var size int64
	digest := sha256.New()
	var src io.Reader = f
	workspace := strings.HasPrefix(key, "joker-design/workspaces/")
	if workspace {
		src = io.TeeReader(f, digest)
	}
	for {
		part := sha1.New()
		count, err := io.Copy(part, io.LimitReader(src, qiniuBlock))
		if err != nil {
			return mediaInfo{}, "", err
		}
		if count == 0 {
			break
		}
		size += count
		blocks = part.Sum(blocks)
		if count < qiniuBlock {
			break
		}
	}
	if workspace && hex.EncodeToString(digest.Sum(nil)) != filepath.Base(key) {
		return mediaInfo{}, "", errors.New("工作区图片摘要与文件名不符")
	}
	tag := byte(0x16)
	if size > qiniuBlock {
		sum := sha1.Sum(blocks)
		blocks = sum[:]
		tag = 0x96
	}
	_, err = f.Seek(0, io.SeekStart)
	return mediaInfo{size, base64.URLEncoding.EncodeToString(append([]byte{tag}, blocks...))}, kind, err
}

type mediaMirror struct {
	root      string
	cloud     mediaCloud
	verified  map[string]fs.FileInfo // owned by the single sync worker
	downloads singleflight.Group
}

func (m *mediaMirror) syncOne(ctx context.Context, path, key string) (bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return false, err
	}
	defer f.Close()
	local, kind, err := inspectMedia(f, key)
	if err != nil || m.cloud == nil {
		return false, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	remote, err := m.cloud.stat(ctx, key)
	missing := errors.Is(err, os.ErrNotExist)
	if missing {
		if err = m.cloud.put(ctx, key, kind, f); err != nil {
			return false, err
		}
		remote, err = m.cloud.stat(ctx, key)
	}
	if err != nil {
		return false, err
	}
	if local != remote {
		return false, errors.New("云端文件内容不一致，已保留两端文件，未覆盖")
	}
	return missing, nil
}

func (m *mediaMirror) sync(ctx context.Context) error {
	var checked, uploaded, failed int
	var total int64
	var authorized bool
	next := make(map[string]fs.FileInfo)
	for _, folder := range []string{"assets", "workspaces", "videos"} {
		root := filepath.Join(m.root, folder)
		err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			if err != nil {
				return err
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if !d.Type().IsRegular() {
				return nil
			}
			rel, err := filepath.Rel(m.root, path)
			if err != nil {
				return err
			}
			key := mediaKey(rel)
			if key == "" {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return err
			}
			if prev := m.verified[key]; prev != nil && os.SameFile(info, prev) && info.Size() == prev.Size() && info.ModTime() == prev.ModTime() {
				next[key] = prev
				return nil
			}
			if m.cloud != nil && !authorized {
				if err := m.cloud.checkPrivate(ctx); err != nil {
					return err
				}
				authorized = true
			}
			added, err := m.syncOne(ctx, path, key)
			if err != nil {
				log.Printf("同步 %s 失败: %v", key, err)
				failed++
				return nil
			}
			if added {
				uploaded++
			}
			checked++
			total += info.Size()
			next[key] = info
			return nil
		})
		if err != nil {
			return err
		}
	}
	m.verified = next
	if m.cloud == nil {
		log.Printf("本地预检通过 %d 个媒体文件，共 %d 字节，未上传", checked, total)
	} else if checked+failed > 0 {
		log.Printf("七牛同步新增 %d 个，已核验 %d 个，共 %d 字节", uploaded, checked, total)
	}
	if failed > 0 {
		return fmt.Errorf("%d 个媒体文件未通过核验", failed)
	}
	return nil
}

func (m *mediaMirror) run(ctx context.Context) {
	for {
		if err := m.sync(ctx); err != nil {
			log.Printf("七牛同步未完成，将重试: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Minute):
		}
	}
}

// Resolve only server-generated paths after the existing ownership checks.
func (db *store) ensureMedia(ctx context.Context, path string) error {
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) || db.mirror == nil {
		return err
	}
	m := db.mirror
	rel, err := filepath.Rel(m.root, path)
	key := mediaKey(rel)
	if err != nil || key == "" {
		return os.ErrNotExist
	}
	_, err, _ = m.downloads.Do(key, func() (any, error) {
		ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
		defer cancel()
		if strings.HasPrefix(key, "joker-design/assets/") {
			// Never resurrect a generation removed by the retention policy.
			var exists bool
			if err := db.pool.QueryRow(ctx, "SELECT EXISTS(SELECT FROM mira_generations WHERE id=$1)", filepath.Base(path)[:48]).Scan(&exists); err != nil || !exists {
				return nil, os.ErrNotExist
			}
		}
		expected, err := m.cloud.stat(ctx, key)
		if err != nil {
			return nil, err
		}
		if expected.size <= 0 || expected.size > maxVideoBytes {
			return nil, errors.New("云端资源大小异常")
		}
		if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return nil, err
		}
		tmp, err := os.CreateTemp(filepath.Dir(path), ".kodo-")
		if err != nil {
			return nil, err
		}
		defer os.Remove(tmp.Name())
		defer tmp.Close()
		if err = m.cloud.get(ctx, key, tmp); err != nil {
			return nil, err
		}
		if _, err = tmp.Seek(0, io.SeekStart); err != nil {
			return nil, err
		}
		actual, _, err := inspectMedia(tmp, key)
		if err != nil || expected != actual {
			return nil, errors.New("七牛下载校验失败")
		}
		if err = os.Link(tmp.Name(), path); errors.Is(err, os.ErrExist) {
			err = nil
		}
		return nil, err
	})
	return err
}
