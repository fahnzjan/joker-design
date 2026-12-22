package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"image/jpeg"
	"image/png"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

func TestVideoFullTimeline(t *testing.T) {
	// 101 uniquely shaded frames cross two page boundaries and leave a partial sheet.
	ctx := t.Context()
	dir := t.TempDir()
	source := filepath.Join(dir, "source.mp4")
	_, err := mediaTool(ctx, "ffmpeg", "-f", "lavfi", "-i", "nullsrc=s=160x90:r=5,geq=lum=16+2*N:cb=128:cr=128", "-frames:v", "101", "-c:v", "libx264", "-crf", "0", source)
	must(t, err)
	prev := -1
	for page := 0; page < 3; page++ {
		path, err := sheetFile(ctx, dir, page, 101)
		must(t, err)
		b, err := os.ReadFile(path)
		must(t, err)
		sheet, err := jpeg.Decode(bytes.NewReader(b))
		must(t, err)
		for slot := 0; slot < sheetSize; slot++ {
			n := page*sheetSize + slot
			if n >= 101 {
				break
			}
			value, _, _, _ := sheet.At((slot%8)*160+80, (slot/8)*90+45).RGBA()
			gray := int(value >> 8)
			if gray <= prev {
				t.Fatalf("missing or repeated thumbnail at %d: %d -> %d", n, prev, gray)
			}
			prev = gray
		}
	}
	// Reject oversize requests, never silently slice the end of a ZIP.
	if _, err = extractZIP(ctx, source, dir, videoInfo{Width: 4096, Height: 2160, Frames: 101}, nil, 0, 100); err == nil {
		t.Fatal("batch limit ignored")
	}
}

func TestVideoRangeWorkflow(t *testing.T) {
	ctx := t.Context()
	s := service{db: &store{dir: t.TempDir()}}
	owner := user{ID: "owner"}
	info := videoInfo{ID: randomID(), Status: "completed"}
	dir := s.videoDir(owner, info.ID)
	must(t, os.MkdirAll(dir, 0700))
	f, err := os.Open("../docs/frame-check-48.mp4")
	must(t, err)
	defer f.Close()
	must(t, storeVideo(ctx, dir, f, &info))
	must(t, saveVideo(dir, videoRecord{Info: info}))
	request := func(kind string, first, last int) *httptest.ResponseRecorder {
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		must(t, form.WriteField("first", strconv.Itoa(first)))
		must(t, form.WriteField("last", strconv.Itoa(last)))
		must(t, form.Close())
		req := httptest.NewRequest("POST", "/videos/"+info.ID+"/"+kind, &body)
		req.Header.Set("Content-Type", form.FormDataContentType())
		req.SetPathValue("id", info.ID)
		res := httptest.NewRecorder()
		s.videoMedia(res, req, owner)
		return res
	}
	for _, invalid := range [][2]int{{-1, 2}, {0, 48}, {7, 5}} {
		if request("extract", invalid[0], invalid[1]).Code != 400 {
			t.Fatal("bad range accepted")
		}
	}
	source := filepath.Join(dir, "source.mp4")
	res := request("extract", 11, 34)
	if res.Code != 200 {
		t.Fatalf("zip %d", res.Code)
	}
	z, err := zip.NewReader(bytes.NewReader(res.Body.Bytes()), int64(res.Body.Len()))
	must(t, err)
	if len(z.File) != 24 {
		t.Fatal("dropped frames")
	}
	for i, item := range z.File {
		if item.Name != fmt.Sprintf("frame-%06d.png", i+12) {
			t.Fatal("incorrect file sequence")
		}
		entry, err := item.Open()
		must(t, err)
		data, err := io.ReadAll(entry)
		must(t, err)
		entry.Close()
		if i == 0 || i == 23 {
			want, err := extractFrame(ctx, source, 11+i)
			must(t, err)
			if !bytes.Equal(data, want) {
				t.Fatal("wrong zip endpoint")
			}
		}
	}
	for _, span := range [][2]int{{11, 34}, {0, 0}, {47, 47}} {
		res = request("trim", span[0], span[1])
		if res.Code != 200 {
			t.Fatalf("trim %v: %d", span, res.Code)
		}
		var clip videoInfo
		must(t, json.Unmarshal(res.Body.Bytes(), &clip))
		if clip.ID == info.ID || clip.Frames != span[1]-span[0]+1 {
			t.Fatal("wrong new clip")
		}
		dest := filepath.Join(s.videoDir(owner, clip.ID), "source.mp4")
		for j, idx := range span {
			original, err := extractFrame(ctx, source, idx)
			must(t, err)
			cropped, err := extractFrame(ctx, dest, j*(clip.Frames-1))
			must(t, err)
			a, err := png.Decode(bytes.NewReader(original))
			must(t, err)
			b, err := png.Decode(bytes.NewReader(cropped))
			must(t, err)
			for k := range 48 {
				x := 96 + k*16 + 6
				ar, ag, ab, _ := a.At(x, 404).RGBA()
				br, bg, bb, _ := b.At(x, 404).RGBA()
				if (ar+ag+ab > 85000) != (br+bg+bb > 85000) {
					t.Fatal("wrong boundary frame")
				}
			}
		}
		if clip.Frames == 24 {
			audio, err := mediaTool(ctx, "ffprobe", "-select_streams", "a:0", "-show_entries", "stream=duration", "-of", "csv=p=0", dest)
			must(t, err)
			secs, err := strconv.ParseFloat(string(bytes.TrimSpace(audio)), 64)
			must(t, err)
			if secs < 1.97 || secs > 2.03 {
				t.Fatalf("trimmed audio duration %f", secs)
			}
		}
	}
	var check videoInfo
	must(t, probeVideo(ctx, source, &check))
	if check.Frames != 48 {
		t.Fatal("source changed")
	}
}

func TestVideoMultiBatchZIP(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	src := filepath.Join(dir, "sequence.mp4")
	_, err := mediaTool(ctx, "ffmpeg", "-f", "lavfi", "-i", "nullsrc=s=160x90:r=10,geq=lum=16+N:cb=128:cr=128", "-frames:v", "137", "-c:v", "libx264", "-crf", "0", src)
	must(t, err)
	var info videoInfo
	must(t, probeVideo(ctx, src, &info))
	if info.Frames != 137 || zipLimit(info) != 120 {
		t.Fatal("unexpected split")
	}
	next := 0
	for _, span := range [][2]int{{0, 119}, {120, 136}} {
		path, err := extractZIP(ctx, src, t.TempDir(), info, nil, span[0], span[1])
		must(t, err)
		z, err := zip.OpenReader(path)
		must(t, err)
		for _, item := range z.File {
			if item.Name != fmt.Sprintf("frame-%06d.png", next+1) {
				t.Fatal("batch gap or duplicate")
			}
			entry, err := item.Open()
			must(t, err)
			img, err := png.Decode(entry)
			must(t, err)
			entry.Close()
			r, _, _, _ := img.At(80, 45).RGBA()
			want := next * 255 / 219
			if value := int(r >> 8); value < want-2 || value > want+2 {
				t.Fatalf("wrong content at %d: %d", next, value)
			}
			next++
		}
		must(t, z.Close())
	}
	if next != 137 {
		t.Fatalf("only got %d frames", next)
	}
}
