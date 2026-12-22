package main

import (
	"bytes"
	"context"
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

	"mira/backend/internal/database"
)

type config struct {
	VideoReferenceBase string `json:"video_reference_base"`
	DatabaseURL        string `json:"database_url"`
	BaseURL            string `json:"base_url"`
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
	if v, ok := os.LookupEnv("MIRA_DATABASE_URL"); ok {
		cfg.DatabaseURL = v
	}
	if v := os.Getenv("MIRA_BASE_URL"); v != "" {
		cfg.BaseURL = v
	}
	if v := os.Getenv("MIRA_VIDEO_REFERENCE_BASE"); v != "" {
		cfg.VideoReferenceBase = v
	}
	cfg.VideoReferenceBase = strings.TrimRight(strings.TrimSpace(cfg.VideoReferenceBase), "/")
	if cfg.VideoReferenceBase != "" {
		u, err := url.Parse(cfg.VideoReferenceBase)
		if err != nil || !validMediaURL(u) || u.RawQuery != "" || u.Fragment != "" || u.Hostname() == "localhost" {
			return cfg, errors.New("invalid video reference base: expected public HTTPS URL")
		}
	}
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
	exports    timelineExports
	references videoReferences
	market     marketCache
	db         *store
	cfg        config
	client     *http.Client
	slots      chan struct{}
	videoSlots chan struct{}
}

func newService(cfg config, db *store) http.Handler {
	return newServiceWithTransport(cfg, db, nil)
}

func newServiceWithTransport(cfg config, db *store, transport http.RoundTripper) http.Handler {
	s := &service{db: db, cfg: cfg, slots: make(chan struct{}, 4), client: &http.Client{
		Transport:     transport,
		Timeout:       10 * time.Minute,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	mux := http.NewServeMux()
	s.videoSlots = make(chan struct{}, 2)
	s.videoRoutes(mux)
	mux.HandleFunc("GET /session", db.status)
	mux.HandleFunc("GET /workspace", db.required(false, db.getWorkspace))
	mux.HandleFunc("POST /workspace", db.required(false, db.saveWorkspace))
	mux.HandleFunc("POST /workspace/assets", db.required(false, db.uploadWorkspaceAsset))
	mux.HandleFunc("GET /workspace/assets/{name}", db.required(false, db.workspaceAsset))
	mux.HandleFunc("POST /login", db.login)
	mux.HandleFunc("POST /register", db.register)
	mux.HandleFunc("GET /admin/session", db.status)
	mux.HandleFunc("POST /admin/login", db.login)
	mux.HandleFunc("POST /admin/logout", db.logout)
	mux.HandleFunc("POST /logout", db.logout)
	mux.HandleFunc("GET /admin", db.required(true, db.overview))
	mux.HandleFunc("GET /admin/generations", db.required(true, db.listGenerations))
	mux.HandleFunc("GET /admin/assets/{name}", db.required(true, db.serveAsset))
	mux.HandleFunc("GET /admin/presets", db.required(true, db.listPresets))
	mux.HandleFunc("POST /admin/presets", db.required(true, db.savePreset))
	mux.HandleFunc("POST /admin/presets/remove", db.required(true, db.deletePreset))
	mux.HandleFunc("GET /admin/users", db.required(true, db.listUsers))
	mux.HandleFunc("GET /admin/tokens", db.required(true, db.listTokens))
	mux.HandleFunc("POST /admin/users", db.required(true, db.saveUser))
	mux.HandleFunc("POST /admin/tokens", db.required(true, db.saveToken))
	mux.HandleFunc("POST /admin/tokens/reorder", db.required(true, db.reorderTokens))
	mux.HandleFunc("POST /admin/remove", db.required(true, db.deleteToken))
	mux.HandleFunc("POST /admin/discover", db.required(true, s.discover))
	mux.HandleFunc("GET /presets", db.listPublicPresets)
	mux.HandleFunc("GET /models", func(w http.ResponseWriter, r *http.Request) {
		tokens, err := s.channels(r.Context(), false)
		if !dbFailed(w, err) {
			respond(w, map[string]any{"data": catalog(tokens)})
		}
	})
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

func (s *service) channels(ctx context.Context, withCredential bool) ([]credential, error) {
	tokens, err := s.db.channels(ctx, withCredential)
	if err == nil && s.cfg.BaseURL == "https://subrouter.ai/v1" {
		for _, t := range tokens {
			for i := range t.Models {
				t.Models[i].gatewayChannel = t.Name
			}
		}
	}
	return tokens, err
}

func (s *service) handle(w http.ResponseWriter, r *http.Request, u user) {
	w.Header().Set("Cache-Control", "no-store")
	tokens, err := s.channels(r.Context(), true)
	if dbFailed(w, err) {
		return
	}
	var key string
	if len(tokens) == 0 {
		fail(w, 503, "图片服务尚未配置，暂时可使用本地预览。")
		return
	}
	path := r.URL.Path
	var recordID string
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
		rawTaskID := token[:i]
		recordID, err = s.db.findGenerationByTask(r.Context(), u.ID, rawTaskID)
		if dbFailed(w, err) {
			return
		}
		path = "/tasks/" + rawTaskID
	}
	var body io.Reader
	exchange := &generationExchange{Method: r.Method, Path: path}
	contentType := ""
	var meta imageMeta
	var chosen credential
	var rule imageRule
	if r.Method == http.MethodPost {
		select {
		case s.slots <- struct{}{}:
			defer func() { <-s.slots }()
		default:
			fail(w, 429, "当前生成请求较多，请稍后再试。")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 12<<20)
		if parseImageRequest(r, &meta) != nil {
			fail(w, 400, "请检查提示词、图片格式、模型和所选组合。")
			return
		}
		var ok bool
		chosen, rule, ok = resolveRule(tokens, meta.Fields, path == "/images/edits")
		if !ok && meta.Fields.Ratio != "" && chosen.ID != "" {
			fail(w, 400, "当前档位没有匹配的画幅，请重新选择。")
			return
		}
		if ok {
			key = chosen.Key
			payload, typ, err := imageRequest(meta, rule)
			if err != nil {
				fail(w, 400, "图片参数转换失败。")
				return
			}
			body, contentType = payload, typ
			exchange = generationSubmit(path, typ, payload.Bytes(), key)
		}
	}
	if key == "" {
		fail(w, 403, "该模型未开放此任务、档位或比例，请刷新模型列表后重新选择。")
		return
	}
	if r.Method == http.MethodPost {
		now := time.Now().UTC()
		recordID = randomID()
		kind := "generation"
		if path == "/images/edits" {
			kind = "edit"
		}
		refAsset := ""
		if ext := mimeExt(meta.RefKind); ext != "" && len(meta.RefData) > 0 {
			if saved, err := s.db.writeAsset(recordID+"-ref."+ext, meta.RefData); err == nil {
				refAsset = saved
			}
		}
		err = s.db.addGeneration(r.Context(), generationRecord{
			ID:                recordID,
			Parameters:        generationParameters{Submit: exchange},
			UserID:            u.ID,
			UserName:          u.Name,
			Kind:              kind,
			Model:             meta.Fields.Model,
			TokenName:         chosen.Name,
			Prompt:            meta.Fields.Prompt,
			Size:              rule.Size,
			QualityLabel:      rule.QualityLabel,
			Tier:              rule.Tier,
			Ratio:             rule.Ratio,
			ProviderDefault:   rule.Default,
			RequestQuality:    rule.Quality,
			RequestResolution: rule.Resolution,
			Provider:          chosenProvider(chosen, meta.Fields.Model),
			Status:            "processing",
			ReferenceAsset:    refAsset,
			CreatedAt:         now,
			UpdatedAt:         now,
		})
		if dbFailed(w, err) {
			return
		}
	}
	recordExchange := func(rec *generationRecord) {
		if r.Method == http.MethodPost {
			rec.Parameters.Submit = exchange
		} else {
			rec.Parameters.Query = exchange
		}
	}
	var providerElapsed *int64
	markFailed := func(msg string, usage *tokenUsage) {
		if recordID == "" {
			return
		}
		s.db.updateGeneration(recordID, func(rec *generationRecord) {
			exchange.Error = msg
			recordExchange(rec)
			rec.Status = "failed"
			rec.ProviderElapsedSeconds = providerElapsed
			rec.Error = msg
			if usage != nil {
				rec.Usage = usage
			}
		})
	}
	req, err := http.NewRequestWithContext(r.Context(), r.Method, s.cfg.BaseURL+path, body)
	if err != nil {
		markFailed("图片服务配置有误。", nil)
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
		markFailed("无法连接图片服务，请稍后重试。", nil)
		fail(w, 502, "无法连接图片服务，请稍后重试。")
		return
	}
	defer res.Body.Close()
	exchange.HTTP = res.StatusCode
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		if data, err := io.ReadAll(io.LimitReader(res.Body, (1<<20)+1)); err == nil && len(data) <= 1<<20 {
			exchange.Response = parameterText(data, key)
		}
		var msg string
		var code int
		switch res.StatusCode {
		case 401, 403:
			code, msg = 502, "图片服务授权失败，请联系管理员。"
		case 429:
			code, msg = 429, "图片服务额度不足或请求过于频繁。"
		case 400, 422:
			code, msg = 400, "图片服务拒绝了请求，请检查模型和生成参数。"
		default:
			code, msg = 502, "图片服务暂时不可用。"
		}
		markFailed(msg, nil)
		fail(w, code, msg)
		return
	}
	// Only return the fields consumed by the client. Never relay provider headers or diagnostics.
	limit := int64(48 << 20)
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		markFailed("图片响应过大或不完整。", nil)
		fail(w, 502, "图片响应过大或不完整。")
		return
	}
	exchange.Response = parameterText(data, key)
	usage, quality, providerElapsed := extractGenerationInfo(data)
	var out imageResponse
	if json.Unmarshal(data, &out) != nil || out.Status == "failed" || (out.Error != nil && string(out.Error) != "null") {
		markFailed("图片服务未能完成任务，请检查模型或更换提示词。", usage)
		fail(w, 502, "图片服务未能完成任务，请检查模型或更换提示词。")
		return
	}
	out.Error = nil
	rawUpstreamID := ""
	if out.ID != "" && taskID.MatchString(out.ID) {
		rawUpstreamID = out.ID
		out.ID = taskToken(key, u.ID, out.ID)
	} else {
		out.ID = ""
	}
	if recordID != "" {
		updateMetadata := func(rec *generationRecord) {
			recordExchange(rec)
			if providerElapsed != nil {
				rec.ProviderElapsedSeconds = providerElapsed
			}
			if rawUpstreamID != "" {
				rec.TaskID = rawUpstreamID
			}
			if usage != nil {
				rec.Usage = usage
			}
			if quality != "" {
				rec.Quality = quality
			}
		}
		imgs := out.Data
		if len(imgs) == 0 && out.Result != nil {
			imgs = out.Result.Images
		}
		if len(imgs) > 0 {
			assets, jobs := s.db.archiveImages(recordID, imgs)
			s.db.updateGeneration(recordID, func(rec *generationRecord) {
				updateMetadata(rec)
				rec.Status = "completed"
				rec.Error = ""
				rec.Assets = assets
			})
			if len(jobs) > 0 {
				s.archiveRemoteAssets(jobs)
			}
		} else {
			nextStatus := out.Status
			if nextStatus == "" {
				if res.StatusCode == http.StatusAccepted {
					nextStatus = "pending"
				} else {
					nextStatus = "processing"
				}
			}
			s.db.updateGeneration(recordID, func(rec *generationRecord) {
				updateMetadata(rec)
				rec.Status = nextStatus
			})
		}
	}
	encoded, err := json.Marshal(out)
	if err != nil || bytes.Contains(encoded, []byte(key)) {
		markFailed("图片服务响应异常。", usage)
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
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	if len(os.Args) > 2 || (len(os.Args) == 2 && os.Args[1] != "import-json") {
		return errors.New("用法: go run . [import-json]")
	}
	cfg, err := readConfig()
	if err != nil {
		return err
	}
	ctx := context.Background()
	pool, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err = database.Migrate(ctx, pool); err != nil {
		return err
	}
	if len(os.Args) == 2 {
		if err = importJSON(ctx, pool, "data"); err != nil {
			return err
		}
		log.Print("旧版数据导入完成，原始文件已保留。")
		return nil
	}
	db, err := openStore(ctx, pool, "data")
	if err != nil {
		return err
	}
	addr := os.Getenv("MIRA_LISTEN")
	if addr == "" {
		addr = "127.0.0.1:8787"
	}
	log.Printf("小丑创作 image API listening on %s", addr)
	server := http.Server{Addr: addr, Handler: newService(cfg, db), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 45 * time.Second, IdleTimeout: 60 * time.Second}
	return server.ListenAndServe()
}
