package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Keep the actual wire field names and types. Never retain auth headers, upload
// bytes or bearer links. Only the admin detail endpoint reads these snapshots.
type generationExchange struct {
	Method      string `json:"method"`
	Path        string `json:"path"`
	ContentType string `json:"content_type,omitempty"`
	Request     string `json:"request,omitempty"`
	HTTP        int    `json:"http,omitempty"`
	Response    string `json:"response,omitempty"`
	Error       string `json:"error,omitempty"`
}

type generationParameters struct {
	Submit *generationExchange `json:"submit,omitempty"`
	Query  *generationExchange `json:"query,omitempty"`
}

var privateField = regexp.MustCompile(`(?i)^(?:.*[-_])?(?:authorization|cookie|password|(?:client[-_]?)?secret|(?:api|access|private|secret)[-_]?key|(?:access|refresh|auth|id|session|security)?[-_]?token|signature|credential)$`)
var privateText = regexp.MustCompile(`(?i)https?://[^\s"'<>]+|bearer\s+[^\s"',;]+|sk-[a-z0-9_-]{10,}`)

func scrubValue(value any, key string, depth int) any {
	if depth > 48 {
		return "[嵌套层级超出归档上限]"
	}
	clean := func(s string) string {
		if key != "" {
			s = strings.ReplaceAll(s, key, "[已隐藏]")
		}
		return privateText.ReplaceAllString(s, "[已隐藏]")
	}
	switch v := value.(type) {
	case string:
		if strings.HasPrefix(v, "data:") && strings.Contains(v, ";base64,") {
			return fmt.Sprintf("[媒体数据，%d 字符]", len(v))
		}
		if len(v) > 1<<20 {
			return "[字段超出归档上限]"
		}
		return clean(v)
	case map[string]any:
		out := make(map[string]any, len(v))
		for field, x := range v {
			name := clean(field)
			switch {
			case privateField.MatchString(field):
				out[name] = "[已隐藏]"
			case field == "b64_json" || field == "base64" || field == "bytesBase64Encoded":
				out[name] = "[媒体数据]"
			default:
				out[name] = scrubValue(x, key, depth+1)
			}
		}
		return out
	case []any:
		for i, x := range v {
			v[i] = scrubValue(x, key, depth+1)
		}
	}
	return value
}

func parameterText(data []byte, key string) string {
	if len(data) == 0 {
		return ""
	}
	var value any
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	if err := d.Decode(&value); err != nil || d.Decode(new(any)) != io.EOF {
		if len(data) > 64<<10 || http.DetectContentType(data) == "application/octet-stream" {
			return "[响应非 JSON 或不完整]"
		}
		value = string(data)
	}
	b, err := json.MarshalIndent(scrubValue(value, key, 0), "", "  ")
	if err != nil || len(b) > 1<<20 {
		return "[参数超出归档上限]"
	}
	return string(b)
}

func generationSubmit(path, contentType string, data []byte, key string) *generationExchange {
	typ, options, _ := mime.ParseMediaType(contentType)
	e := &generationExchange{Method: "POST", Path: path, ContentType: typ}
	if typ == "multipart/form-data" {
		fields := map[string]any{}
		reader := multipart.NewReader(bytes.NewReader(data), options["boundary"])
		for {
			part, err := reader.NextPart()
			if err == io.EOF {
				break
			}
			if err != nil {
				e.Error = "无法读取表单参数"
				return e
			}
			if part.FileName() != "" {
				size, _ := io.Copy(io.Discard, part)
				fields[part.FormName()] = map[string]any{"filename": part.FileName(), "type": part.Header.Get("Content-Type"), "bytes": size}
			} else {
				b, _ := io.ReadAll(part)
				fields[part.FormName()] = string(b)
			}
		}
		data, _ = json.Marshal(fields)
	}
	e.Request = parameterText(data, key)
	return e
}

func (db *store) generationDetail(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	id, uid := q.Get("detail"), q.Get("user_id")
	var params generationParameters
	sql := `SELECT coalesce(document->'parameters','{}'::jsonb) FROM mira_generations WHERE id=$1 AND user_id=$2`
	if q.Get("kind") == "video" {
		sql = `SELECT coalesce(result->'parameters','{}'::jsonb) FROM mira_generation_jobs
 WHERE id=$1 AND user_id=$2 AND kind='video' AND result->>'variant'<>''`
	}
	err := db.pool.QueryRow(r.Context(), sql, id, uid).Scan(&params)
	if errors.Is(err, pgx.ErrNoRows) {
		http.NotFound(w, r)
		return
	}
	if !dbFailed(w, err) {
		respond(w, params)
	}
}
