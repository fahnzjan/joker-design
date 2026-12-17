package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

type config struct {
	BaseURL string `json:"base_url"`
	APIKey  string `json:"api_key"`
}

func readConfig() (config, error) {
	cfg := config{BaseURL: "https://subrouter.ai/v1"}
	data, err := os.ReadFile("config.local.json")
	if err == nil {
		if json.Unmarshal(data, &cfg) != nil {
			return cfg, errors.New("invalid config.local.json")
		}
	} else if !os.IsNotExist(err) {
		return cfg, err
	}
	if v, ok := os.LookupEnv("MIRA_API_KEY"); ok {
		cfg.APIKey = v
	}
	if v := os.Getenv("MIRA_BASE_URL"); v != "" {
		cfg.BaseURL = v
	}
	cfg.APIKey = strings.TrimSpace(cfg.APIKey)
	cfg.BaseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	u, err := url.Parse(cfg.BaseURL)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
		(u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback()))) {
		return cfg, errors.New("invalid image service URL: expected HTTPS or loopback HTTP")
	}
	if u.Path == "" {
		cfg.BaseURL += "/v1"
	}
	return cfg, nil
}

type service struct {
	db     *store
	cfg    config
	client *http.Client
	slots  chan struct{}
}

func newService(cfg config, db *store) http.Handler {
	s := &service{db: db, cfg: cfg, slots: make(chan struct{}, 4), client: &http.Client{
		Timeout:       10 * time.Minute,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /session", db.status)
	mux.HandleFunc("POST /login", db.login)
	mux.HandleFunc("POST /register", db.register)
	mux.HandleFunc("GET /admin/session", db.status)
	mux.HandleFunc("POST /admin/login", db.login)
	mux.HandleFunc("POST /admin/logout", db.logout)
	mux.HandleFunc("POST /logout", db.logout)
	mux.HandleFunc("GET /admin", db.required(true, db.overview))
	mux.HandleFunc("POST /admin/users", db.required(true, db.saveUser))
	mux.HandleFunc("POST /admin/tokens", db.required(true, db.saveToken))
	mux.HandleFunc("POST /admin/remove", db.required(true, db.deleteToken))
	mux.HandleFunc("POST /admin/discover", db.required(true, s.discover))
	mux.HandleFunc("GET /models", db.required(false, func(w http.ResponseWriter, r *http.Request, u user) {
		respond(w, map[string]any{"data": catalog(db.enabled())})
	}))
	mux.HandleFunc("POST /images/generations", db.required(false, s.handle))
	mux.HandleFunc("POST /images/edits", db.required(false, s.handle))
	mux.HandleFunc("GET /tasks/{id}", db.required(false, s.handle))
	return http.NewCrossOriginProtection().Handler(mux)
}

func fail(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"message": message}})
}

var taskID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,250}$`)

// Sign IDs so clients cannot query arbitrary tasks belonging to the shared account.
func taskToken(key, uid, id string) string {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte("mira-task:" + uid + ":" + id))
	return id + "_" + hex.EncodeToString(mac.Sum(nil))
}

func (s *service) handle(w http.ResponseWriter, r *http.Request, u user) {
	w.Header().Set("Cache-Control", "no-store")
	tokens := s.db.enabled()
	var key string
	if len(tokens) == 0 {
		fail(w, 503, "图片服务尚未配置，暂时可使用本地预览。")
		return
	}
	path := r.URL.Path
	if token := r.PathValue("id"); token != "" {
		i := strings.LastIndexByte(token, '_')
		if i > 0 && taskID.MatchString(token[:i]) {
			for _, t := range tokens {
				if hmac.Equal([]byte(token), []byte(taskToken(t.Key, u.ID, token[:i]))) {
					key = t.Key
					break
				}
			}
		}
		if key == "" {
			fail(w, 400, "任务编号无效。")
			return
		}
		path = "/tasks/" + token[:i]
	}
	var body io.Reader
	contentType := ""
	if r.Method == http.MethodPost {
		select {
		case s.slots <- struct{}{}:
			defer func() { <-s.slots }()
		default:
			fail(w, 429, "当前生成请求较多，请稍后再试。")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 12<<20)
		var err error
		var modelID string
		body, contentType, err = imageRequest(r, &modelID)
		if err != nil {
			fail(w, 400, "请检查提示词、图片格式、尺寸和模型。")
			return
		}
		key = selectKey(tokens, modelID, path == "/images/edits")
	}
	if key == "" {
		fail(w, 403, "当前模型未配置可用令牌，请刷新模型列表。")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), r.Method, s.cfg.BaseURL+path, body)
	if err != nil {
		fail(w, 500, "图片服务配置有误。")
		return
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Accept", "application/json")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := s.client.Do(req)
	if err != nil {
		fail(w, 502, "无法连接图片服务，请稍后重试。")
		return
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		switch res.StatusCode {
		case 401, 403:
			fail(w, 502, "图片服务授权失败，请联系管理员。")
		case 429:
			fail(w, 429, "图片服务额度不足或请求过于频繁。")
		case 400, 422:
			fail(w, 400, "图片服务拒绝了请求，请检查模型和生成参数。")
		default:
			fail(w, 502, "图片服务暂时不可用。")
		}
		return
	}
	// Only return the fields consumed by Mira. Never relay provider headers or diagnostics.
	limit := int64(48 << 20)
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		fail(w, 502, "图片响应过大或不完整。")
		return
	}
	var out imageResponse
	if json.Unmarshal(data, &out) != nil || out.Status == "failed" || (out.Error != nil && string(out.Error) != "null") {
		fail(w, 502, "图片服务未能完成任务，请检查模型或更换提示词。")
		return
	}
	out.Error = nil
	if out.ID != "" && taskID.MatchString(out.ID) {
		out.ID = taskToken(key, u.ID, out.ID)
	} else {
		out.ID = ""
	}
	encoded, err := json.Marshal(out)
	if err != nil || bytes.Contains(encoded, []byte(key)) {
		fail(w, 502, "图片服务响应异常。")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(res.StatusCode)
	w.Write(encoded)
}

type image struct {
	URL    string `json:"url,omitempty"`
	Base64 string `json:"b64_json,omitempty"`
}
type imageResponse struct {
	ID     string  `json:"id,omitempty"`
	Status string  `json:"status,omitempty"`
	Data   []image `json:"data,omitempty"`
	Result *struct {
		Images []image `json:"images"`
	} `json:"result,omitempty"`
	Error json.RawMessage `json:"error,omitempty"`
}

func main() {
	cfg, err := readConfig()
	if err != nil {
		log.Fatal(err)
	}
	db, err := openStore("data", cfg.APIKey)
	if err != nil {
		log.Fatal(err)
	}
	addr := os.Getenv("MIRA_LISTEN")
	if addr == "" {
		addr = "127.0.0.1:8787"
	}
	log.Printf("Mira image API listening on %s (enabled tokens: %d)", addr, len(db.enabled()))
	server := http.Server{Addr: addr, Handler: newService(cfg, db), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 45 * time.Second, IdleTimeout: 60 * time.Second}
	log.Fatal(server.ListenAndServe())
}
