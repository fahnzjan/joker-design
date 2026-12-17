package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strconv"
	"strings"
	"unicode/utf8"
)

type fields struct {
	Model  string `json:"model"`
	Prompt string `json:"prompt"`
	Size   string `json:"size"`
	N      int    `json:"n"`
}

func (f fields) valid() bool {
	w, h, ok := strings.Cut(f.Size, "x")
	width, e1 := strconv.Atoi(w)
	height, e2 := strconv.Atoi(h)
	return ok && e1 == nil && e2 == nil && width >= 1 && height >= 1 && width <= 4096 && height <= 4096 &&
		f.N == 1 && strings.TrimSpace(f.Model) != "" && len(f.Model) <= 256 && strings.TrimSpace(f.Prompt) != "" && utf8.RuneCountInString(f.Prompt) <= 4000
}

var invalid = errors.New("invalid image parameters")

// Rebuild both request types so no extra provider options, URLs or credentials pass through.
func imageRequest(r *http.Request, modelID *string) (io.Reader, string, error) {
	typ, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	var f fields
	var buf bytes.Buffer
	if r.URL.Path == "/images/generations" {
		if typ != "application/json" {
			return nil, "", invalid
		}
		d := json.NewDecoder(io.LimitReader(r.Body, 64<<10))
		d.DisallowUnknownFields()
		if d.Decode(&f) != nil || d.Decode(&struct{}{}) != io.EOF || !f.valid() {
			return nil, "", invalid
		}
		*modelID = f.Model
		err := json.NewEncoder(&buf).Encode(f)
		return &buf, typ, err
	}
	if typ != "multipart/form-data" || r.ParseMultipartForm(12<<20) != nil {
		return nil, "", invalid
	}
	defer r.MultipartForm.RemoveAll()
	form := r.MultipartForm
	f = fields{Model: r.PostFormValue("model"), Prompt: r.PostFormValue("prompt"), Size: r.PostFormValue("size"), N: 1}
	if !f.valid() || r.PostFormValue("n") != "1" || len(form.File["image"]) != 1 || len(form.File) != 1 || len(form.Value) != 4 {
		return nil, "", invalid
	}
	*modelID = f.Model
	header := form.File["image"][0]
	if header.Size > 10<<20 {
		return nil, "", invalid
	}
	file, err := header.Open()
	if err != nil {
		return nil, "", err
	}
	defer file.Close()
	data, err := io.ReadAll(file)
	if err != nil {
		return nil, "", err
	}
	kind := http.DetectContentType(data)
	if kind != "image/jpeg" && kind != "image/png" && kind != "image/webp" {
		return nil, "", invalid
	}
	writer := multipart.NewWriter(&buf)
	for name, value := range form.Value {
		if len(value) != 1 || writer.WriteField(name, value[0]) != nil {
			return nil, "", invalid
		}
	}
	part, err := writer.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="image"; filename="reference.` + strings.TrimPrefix(kind, "image/") + `"`},
		"Content-Type":        {kind},
	})
	if err != nil {
		return nil, "", err
	}
	if _, err = part.Write(data); err != nil {
		return nil, "", err
	}
	return &buf, writer.FormDataContentType(), writer.Close()
}
