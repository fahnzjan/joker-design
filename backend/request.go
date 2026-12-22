package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strings"
	"unicode/utf8"
)

type fields struct {
	Ratio  string `json:"ratio,omitempty"`
	Model  string `json:"model"`
	Prompt string `json:"prompt"`
	Option string `json:"option,omitempty"`
	N      int    `json:"n"`
}

func (f fields) valid() bool {
	return (f.Ratio == "" || aspect.MatchString(f.Ratio)) && len(f.Option) == 32 &&
		f.N == 1 && strings.TrimSpace(f.Model) != "" && len(f.Model) <= 256 && strings.TrimSpace(f.Prompt) != "" && utf8.RuneCountInString(f.Prompt) <= 4000
}

type imageMeta struct {
	Fields  fields
	RefData []byte
	RefKind string
}

var invalid = errors.New("invalid image parameters")

func parseImageRequest(r *http.Request, meta *imageMeta) error {
	typ, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if r.URL.Path == "/images/generations" {
		if typ != "application/json" {
			return invalid
		}
		d := json.NewDecoder(r.Body)
		d.DisallowUnknownFields()
		if d.Decode(&meta.Fields) != nil || d.Decode(&struct{}{}) != io.EOF || !meta.Fields.valid() {
			return invalid
		}
		return nil
	}
	if typ != "multipart/form-data" || r.ParseMultipartForm(12<<20) != nil {
		return invalid
	}
	defer r.MultipartForm.RemoveAll()
	form := r.MultipartForm
	if len(form.File["image"]) != 1 || len(form.File) != 1 {
		return invalid
	}
	for name, values := range form.Value {
		if len(values) != 1 {
			return invalid
		}
		switch name {
		case "model", "prompt", "n", "option", "ratio":
		default:
			return invalid
		}
	}
	f := fields{Ratio: r.PostFormValue("ratio"), Model: r.PostFormValue("model"), Prompt: r.PostFormValue("prompt"), Option: r.PostFormValue("option"), N: 1}
	if !f.valid() || r.PostFormValue("n") != "1" {
		return invalid
	}
	meta.Fields = f
	header := form.File["image"][0]
	if header.Size > 10<<20 {
		return invalid
	}
	file, err := header.Open()
	if err != nil {
		return err
	}
	defer file.Close()
	data, err := io.ReadAll(file)
	if err != nil {
		return err
	}
	kind := http.DetectContentType(data)
	if kind != "image/jpeg" && kind != "image/png" && kind != "image/webp" {
		return invalid
	}
	meta.RefData = data
	meta.RefKind = kind
	return nil
}

// Rebuild the request from allowlisted fields only. Option codes never leave the service.
func imageRequest(meta imageMeta, rule imageRule) (*bytes.Buffer, string, error) {
	if rule.edit() != (len(meta.RefData) > 0) || (rule.edit() && rule.Kind != "edit-multipart" && rule.Kind != "edit-json") {
		return nil, "", invalid
	}
	f := meta.Fields
	if f.Ratio != "" && (f.Ratio != rule.Ratio || !matchesSize(f.Ratio, rule.Size)) {
		return nil, "", invalid
	}
	params := map[string]string{"model": f.Model, "prompt": f.Prompt}
	for name, value := range map[string]string{"size": rule.Size, "resolution": rule.Resolution, "quality": rule.Quality} {
		if value != "" {
			params[name] = value
		}
	}
	var buf bytes.Buffer
	if rule.Kind != "edit-multipart" {
		out := map[string]any{}
		if !rule.omitN {
			out["n"] = 1
		}
		for k, v := range params {
			out[k] = v
		}
		if rule.Kind == "edit-json" {
			out["image_urls"] = []string{"data:" + meta.RefKind + ";base64," + base64.StdEncoding.EncodeToString(meta.RefData)}
		}
		err := json.NewEncoder(&buf).Encode(out)
		return &buf, "application/json", err
	}
	data, kind := meta.RefData, meta.RefKind
	writer := multipart.NewWriter(&buf)
	if !rule.omitN {
		params["n"] = "1"
	}
	for name, value := range params {
		if writer.WriteField(name, value) != nil {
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
