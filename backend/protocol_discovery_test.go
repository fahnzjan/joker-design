package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

const newVideoDoc = `| 参数 | 类型 | 必填 | 说明 |
| model | string | 是 | 模型 |
| prompt | string | 是 | 提示词 |
| seconds | string | 否 | 4–15 秒，传字符串 |
| resolution | enum | 否 | 480p、720p，默认 480p |
| aspect_ratio | string | 否 | 1:1、16:9 |
| audio | boolean | 否 | 音频 |
使用 JSON 提交 POST /v1/videos，轮询 GET /v1/videos/{task_id}，完成后读取 video_url。`

func videoListing() marketplaceListing {
	return marketplaceListing{ID: 78123, Model: "new-video", Provider: "Demo", Slug: "demo", Status: 1, Endpoints: videoEndpoints, ParamsDoc: newVideoDoc}
}

func TestVideoJSONRequestWording(t *testing.T) {
	const doc = `| prompt | string | 是 | 提示词 |
| seconds | integer 或 string | 否 | 4-30 秒，默认 5 |
| resolution | 枚举 | 否 | 480p、768p、1080p、2k、4k，默认 480p |
| size | string | 否 | 16:9、9:16、1:1、4:3、3:4、21:9、adaptive |
提交 POST /v1/videos
轮询 GET /v1/videos/{id}，读取 task_result.videos[0].url
下载 GET /v1/videos/{id}/content
`
	for _, tc := range []struct {
		note string
		ok   bool
	}{
		{"— 使用 JSON，resolution 放顶层并使用小写标准值", true},
		{"使用JSON。", true},
		{"请求体使用 `Json` 格式", true},
		{"本模型使用 JSON 提交", true},
		{"只接受 JSON 请求体", true},
		{"Content-Type: application/json", true},
		{"响应使用 JSON，包含任务编号", false},
		{"使用 JSON 返回任务编号", false},
		{"请勿使用 JSON，改用表单", false},
		{"使用 JSONP", false},
		{"使用 JSON，另支持 multipart/form-data", false},
		{"```json\n{\"status\":\"queued\"}\n```", false},
	} {
		t.Run(tc.note, func(t *testing.T) {
			l := videoListing()
			l.ParamsDoc = doc + tc.note
			item := describeModel(discoveryEntry{ID: l.Model}, merchantHint{}, []marketplaceListing{l}, true)
			if item.videoEnabled() != tc.ok {
				t.Fatalf("unexpected protocol recognition: %v", item.videoEnabled())
			}
			if !tc.ok {
				return
			}
			v := item.VideoProfile
			if v.Protocol.Format != "json" || v.Min != 4 || v.Max != 30 || len(v.Resolutions) != 5 || len(v.Ratios) != 6 || !v.Protocol.Content {
				t.Fatalf("incomplete video profile: %+v", v)
			}
			body, err := v.payload(videoInput{Prompt: "test", Seconds: 5, Resolution: "2k", Ratio: "16:9"})
			must(t, err)
			var sent map[string]any
			must(t, json.Unmarshal(body.data, &sent))
			if body.contentType != "application/json" || len(sent) != 5 || sent["seconds"] != "5" || sent["size"] != "16:9" || sent["resolution"] != "2k" {
				t.Fatal("wrong JSON request")
			}
		})
	}
}

func TestDiscoveredVideoDurationType(t *testing.T) {
	for _, tc := range []struct {
		field, kind string
		want        any
	}{
		{"seconds", "integer", float64(5)},
		{"seconds", "string 或 integer", "5"},
		{"duration", "integer 或 string", float64(5)},
		{"duration", "string", "5"},
	} {
		l := videoListing()
		l.ParamsDoc = strings.Replace(newVideoDoc, "seconds | string", tc.field+" | "+tc.kind, 1)
		preset, ok := l.match(model{ID: l.Model})
		if !ok {
			t.Fatalf("missing profile for %s %s", tc.field, tc.kind)
		}
		body, err := preset.Model.VideoProfile.payload(videoInput{Prompt: "test", Seconds: 5, Resolution: "720p", Ratio: "16:9"})
		must(t, err)
		var sent map[string]any
		must(t, json.Unmarshal(body.data, &sent))
		if sent[tc.field] != tc.want {
			t.Errorf("%s %s encoded as %#v", tc.field, tc.kind, sent[tc.field])
		}
	}
}

func TestVideoProfileRoundTrip(t *testing.T) {
	l := videoListing()
	item := describeModel(discoveryEntry{ID: l.Model}, merchantHint{}, []marketplaceListing{l}, true)
	if !item.videoEnabled() || !item.VideoProfile.Audio || item.VideoProfile.Min != 4 || item.VideoProfile.Max != 15 {
		t.Fatalf("missing video profile %+v", item)
	}
	db := fixtureStore(t)
	calls := 0
	serviceWithDB := func() http.Handler {
		return newServiceWithTransport(config{BaseURL: subRouterVideoBase}, db, videoTransport(func(r *http.Request) (*http.Response, error) {
			calls++
			response := `{"task_id":"job_42","status":"queued"}`
			if r.Header.Get("Authorization") != "Bearer "+mockKey {
				t.Fatal("lost binding")
			}
			switch r.Method + " " + r.URL.Path {
			case "POST /v1/videos":
				var fields map[string]any
				must(t, json.NewDecoder(r.Body).Decode(&fields))
				if len(fields) != 6 || fields["seconds"] != "5" || fields["aspect_ratio"] != "16:9" || fields["audio"] != false {
					t.Fatalf("wrong fields %v", fields)
				}
			case "GET /v1/videos/job_42":
				response = `{"status":"in_progress"}`
				if calls == 3 {
					response = `{"status":"failed"}`
				}
			case "GET /v1/tasks/job_42":
				response = `{"id":"job_42","status":"failed","type":"video","created_at":1797759208,"started_at":1797759230,"completed_at":1797759499}`
			default:
				t.Fatal("unexpected request")
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(response))}, nil
		}))
	}
	h := serviceWithDB()
	save := func(code int) {
		body, err := json.Marshal(tokenInfo{ID: "fixture-channel", Name: "Fixture", Models: []model{item.model}})
		must(t, err)
		call(t, h, "POST", "/admin/tokens", "application/json", bytes.NewReader(body), code)
	}
	save(200)
	db = reopenStore(t, db)
	h = serviceWithDB()
	catalog := call(t, h, "GET", "/video-models", "", nil, 200)
	var routes []videoChoice
	must(t, json.Unmarshal([]byte(catalog), &routes))
	if len(routes) != 1 || strings.Contains(catalog, "protocol") || strings.Contains(catalog, "fixture-channel") {
		t.Fatal("invalid public catalog")
	}
	in := `{"variant":"` + routes[0].Variant + `","prompt":"a","seconds":5,"resolution":"720p","ratio":"16:9","audio":false}`
	var clip videoInfo
	must(t, json.Unmarshal([]byte(call(t, h, "POST", "/videos", "application/json", strings.NewReader(in), 200)), &clip))
	if clip.Status != "queued" {
		t.Fatal("not queued")
	}
	item.VideoProfile.Protocol.Ratio = "prompt"
	save(400)
	item.VideoProfile.Protocol.Ratio = "size"
	item.VideoProfile.Protocol.Result = "task_result.videos[0].url"
	save(200)
	call(t, h, "POST", "/videos", "application/json", strings.NewReader(in), 409)
	disabled := true
	item.Disabled = &disabled
	save(200)
	body := call(t, h, "GET", "/videos/"+clip.ID, "", nil, 200)
	if !strings.Contains(body, "in_progress") || calls != 2 {
		t.Fatal("old job unavailable or POST repeated")
	}
	s := service{db: db}
	rec, err := readVideo(s.videoDir(user{ID: "u1"}, clip.ID))
	must(t, err)
	if rec.Spec == nil || rec.Spec.resultURL(videoReply{Status: "completed", VideoURL: "saved"}) != "saved" {
		t.Fatal("lost original protocol")
	}
	row, ok := videoGeneration(rec, "u1", "alice", time.Now())
	if !ok || row.Provider != "Demo" || row.Model != l.Model || row.Seconds != 5 {
		t.Fatal("dynamic route missing from history")
	}
	for range 2 {
		call(t, h, "GET", "/videos/"+clip.ID, "", nil, 200)
	}
	history := call(t, h, "GET", "/admin/generations", "", nil, 200)
	if calls != 4 || !strings.Contains(history, `"provider_elapsed_seconds":291`) || strings.Contains(history, "job_42") {
		t.Fatal("terminal timing must be fetched once and projected without the upstream ID")
	}
}

func TestUnknownListingAmbiguityAndLimits(t *testing.T) {
	l := videoListing()
	entry := discoveryEntry{ID: l.Model, Routes: []string{"openai-video"}}
	second := l
	second.Slug, second.Provider, second.ID = "another", "Another", 4988
	both := []marketplaceListing{l, second}
	item := describeModel(entry, merchantHint{}, both, true)
	if item.videoEnabled() || len(item.Suggestions) != 2 {
		t.Fatal("automatic ambiguous binding")
	}
	item = describeModel(entry, merchantHint{slug: "another"}, both, true)
	if !item.videoEnabled() || item.VideoRoute != "4988" {
		t.Fatal("merchant filter")
	}
	for _, doc := range []string{
		newVideoDoc + "\n| extra | string | 是 | 必须带 |",
		newVideoDoc + "\n| duration | int | 否 | 4-8 秒 |",
		newVideoDoc + "\nIdempotency-Key required",
		strings.Replace(newVideoDoc, "4–15", "4–75", 1),
		strings.Replace(newVideoDoc, "4–15 秒", "4–15 秒或 3-6 秒", 1),
		strings.Replace(newVideoDoc, "/v1/videos/{task_id}", "/v1/tasks/{task_id}", 1),
		strings.Replace(newVideoDoc, "使用 JSON 提交", "不明格式", 1),
	} {
		l.ParamsDoc = doc
		if describeModel(entry, merchantHint{}, []marketplaceListing{l}, true).videoEnabled() {
			t.Fatal("guessed ambiguous protocol")
		}
	}
	l = videoListing()
	entry.Routes = []string{"image-edit"}
	if describeModel(entry, merchantHint{}, []marketplaceListing{l}, true).videoEnabled() {
		t.Fatal("expanded permission")
	}
}

func TestDynamicImageMapping(t *testing.T) {
	l := marketplaceListing{ID: 98732, Model: "new-image", Slug: "example", Status: 1, Endpoints: imageEndpoints, ParamsDoc: `
| prompt | string | 是 | 提示词 |
| size | string | 否 | 1:1、3:4、16:9 |
| quality | enum | 否 | low → 1K，medium → 2K，high → 4K |
| image_urls | string[] | 编辑时必填 | Base64 Data URI |`}
	item := describeModel(discoveryEntry{ID: l.Model}, merchantHint{}, []marketplaceListing{l}, true)
	opts := item.public("channel").Options
	if len(opts) != 6 || len(opts[1].Frames) != 3 || !opts[4].Edit {
		t.Fatal("missing dynamic image choices")
	}
	tokens := []credential{{tokenInfo: tokenInfo{ID: "channel", Models: []model{item.model}}}}
	f := fields{Model: l.Model, Option: opts[4].Code, Prompt: "test", Ratio: "3:4", N: 1}
	_, rule, ok := resolveRule(tokens, f, true)
	if !ok {
		t.Fatal("could not resolve discovered rule")
	}
	body, kind, err := imageRequest(imageMeta{Fields: f, RefData: []byte("test"), RefKind: "image/png"}, rule)
	must(t, err)
	var fields map[string]any
	must(t, json.NewDecoder(body).Decode(&fields))
	if kind != "application/json" || fields["n"] != nil || fields["size"] != "3:4" || fields["quality"] != "medium" || fields["image_urls"] == nil {
		t.Fatalf("wrong image mapping %v", fields)
	}
	item.Profile.Ratios = []string{"3:4"}
	if _, _, ok := resolveRule(tokens, f, true); ok {
		t.Fatal("stale code accepted")
	}
	item.Profile.Ratios = []string{"3:4", "3:4"}
	if item.configured() {
		t.Fatal("accepted duplicate ratio")
	}
	item.Profile.Ratios = []string{"1:0"}
	if item.configured() {
		t.Fatal("invalid ratio")
	}
}

func TestImageCountCompatibility(t *testing.T) {
	for _, mode := range []string{pixStudioQuality, ratioSize} {
		m := model{ID: "gpt-image-2", Profile: &profile{Provider: "PixStudio", SizeMode: mode, Rules: []imageRule{{Kind: "generation", Tier: "2K", Quality: "medium"}}}}
		if mode == ratioSize {
			m.Profile.Count = "omit"
			m.Profile.Ratios = []string{"16:9"}
		}
		r, ok := m.framedRule(m.Profile.Rules[0], "16:9")
		if !ok || !r.omitN {
			t.Fatal("should omit n")
		}
		body, _, err := imageRequest(imageMeta{Fields: fields{Model: m.ID, Ratio: "16:9"}}, r)
		must(t, err)
		data, err := io.ReadAll(body)
		must(t, err)
		if bytes.Contains(data, []byte(`"n"`)) {
			t.Fatal("sent n")
		}
	}
}

func TestVideoTopLevelArrayInput(t *testing.T) {
	const doc = `| prompt | string | 是 | 描述 |
| seconds | integer | 否 | 4-30 秒 |
| resolution | 枚举 | 否 | 480p、720p、1080p |
| size | string | 否 | 16:9、9:16、1:1、4:3、3:4、21:9 |
| reference_videos | string[] | 否 | 公网 http/https 地址（mp4 或 mov） |
| generate_audio | boolean | 否 | 音轨 |
POST /v1/videos
GET /v1/videos/{id}，完成后读取 task_result.videos[0].url
GET /v1/videos/{id}/content
`
	const note = "参考视频或音频通过顶层 JSON 数组传入，只有一段时也使用数组。"
	l := videoListing()
	l.ParamsDoc = doc + note
	entry := discoveryEntry{ID: l.Model, Routes: []string{"openai-video"}}
	other := videoListing()
	other.ID, other.Provider, other.Slug = 123, "Other", "other"
	item := describeModel(entry, merchantHint{}, []marketplaceListing{other, l}, true)
	if !item.Info.Ambiguous || item.videoEnabled() || len(item.Suggestions) != 2 {
		t.Fatal("expected both protocols without binding a merchant")
	}
	v := item.Suggestions[1].Model.VideoProfile
	if v == nil || v.Min != 4 || v.Max != 30 || len(v.Resolutions) != 3 || len(v.Ratios) != 6 ||
		v.Protocol.Format != "json" || v.Protocol.Reference != "reference_videos" || !v.Protocol.Content ||
		v.Protocol.Duration != "seconds" || (v.Protocol.StringDuration != nil && *v.Protocol.StringDuration) || v.Protocol.Ratio != "size" ||
		v.Protocol.Audio != "generate_audio" || v.Protocol.Result != "task_result.videos[0].url" {
		t.Fatalf("incomplete video protocol: %+v", v)
	}
	for _, invalid := range []string{
		doc + "响应中的参考视频通过顶层 JSON 数组返回。",
		doc + "请勿将参考视频通过顶层 JSON 数组传入。",
		doc + note + "\nmultipart/form-data",
		strings.Replace(doc, "string[]", "file", 1) + note,
		strings.Replace(doc, "reference_videos", "other", 1) + note,
	} {
		l.ParamsDoc = invalid
		if _, ok := l.match(model{ID: l.Model}); ok {
			t.Fatal("ambiguous input format accepted")
		}
	}
}

func TestPixStudioSeedanceSeconds(t *testing.T) {
	l := videoListing()
	l.ID, l.Model, l.Provider, l.Slug = 11100, "seedance-2.5", "PixStudio", "pixstudio"
	l.ParamsDoc = `| prompt | string | 是 | 提示词 |
| seconds | integer | 否 | 4-30 秒 |
| resolution | 枚举 | 否 | 480p、720p、1080p |
| size | string | 否 | 16:9、9:16、1:1、4:3、3:4、21:9 |
| reference_videos | string[] | 否 | 公网 http/https 地址（mp4 或 mov） |
| generate_audio | boolean | 否 | 音轨 |
POST /v1/videos
GET /v1/videos/{id} task_result.videos[0].url
GET /v1/videos/{id}/content
参考视频或音频通过顶层 JSON 数组传入。`
	item := describeModel(discoveryEntry{ID: l.Model}, merchantHint{}, []marketplaceListing{l}, true)
	v := item.VideoProfile
	if v == nil || v.Protocol.StringDuration == nil || !*v.Protocol.StringDuration {
		t.Fatal("missing string default for PixStudio")
	}
	audio := true
	in := videoInput{Prompt: "sample", Seconds: 5, Resolution: "1080p", Ratio: "16:9", Audio: &audio}
	check := func(spec videoSpec, want any) {
		t.Helper()
		b, err := spec.payload(in)
		must(t, err)
		var fields map[string]any
		must(t, json.Unmarshal(b.data, &fields))
		if b.contentType != "application/json" || fields["seconds"] != want || fields["resolution"] != "1080p" || fields["size"] != "16:9" || fields["generate_audio"] != true || len(fields) != 6 {
			t.Fatalf("unexpected submitted fields %+v", fields)
		}
	}
	check(*v, "5")
	// Previously saved profiles omitted string_duration. Do not mutate their
	// source or override an explicit choice to send numeric seconds.
	v.Protocol.StringDuration = nil
	saved, ok := item.model.videoSpec()
	if !ok || v.Protocol.StringDuration != nil {
		t.Fatal("invalid or mutated saved profile")
	}
	check(saved, "5")
	v.Protocol.StringDuration = new(bool)
	data, err := json.Marshal(item.model)
	must(t, err)
	var manual model
	must(t, json.Unmarshal(data, &manual))
	spec, ok := manual.videoSpec()
	if !ok {
		t.Fatal("invalid manual profile")
	}
	check(spec, float64(5))
	v.Protocol.StringDuration = nil
	v.Listing = "30658"
	check(v.withDurationDefault(), float64(5))
}

func TestPixStudioFlashTable(t *testing.T) {
	l := videoListing()
	l.ID, l.Model, l.Provider, l.Slug = 31163, "seedance-2.6-flash", "PixStudio", "pixstudio"
	l.ParamsDoc = "| `model` | string | 是 | seedance-2.6-flash |\n" +
		"| `prompt` | string | 是 | 提示词 |\n" +
		"| `seconds` | integer 或 string | 否 | 4–30 秒整数 |\n" +
		"| `size` / `aspect_ratio` | 枚举 | 否 | 16:9、9:16、1:1、4:3、3:4、21:9、adaptive |\n" +
		"| `resolution` | 枚举 | 否 | 720p、1080p，默认 720p（不支持 480p / 4k） |\n" +
		"| generate_audio | boolean | 否 | 音轨 |\n" +
		"| reference_videos | string[] | 否 | 公网 HTTPS MP4/MOV |"
	other := videoListing()
	other.ID, other.Model, other.Provider, other.Slug = 31152, l.Model, "7Code", "7code"
	entry := discoveryEntry{ID: l.Model, Routes: []string{"openai-video"}}
	both := []marketplaceListing{other, l}
	item := describeModel(entry, merchantHint{}, both, true)
	if len(item.Suggestions) != 2 || item.videoEnabled() {
		t.Fatal("must suggest both without changing the binding")
	}
	item = describeModel(entry, merchantHint{slug: l.Slug}, both, true)
	v := item.VideoProfile
	if v == nil || v.Listing != "31163" || !v.valid() || v.Min != 4 || v.Max != 30 || !v.Audio || !v.Protocol.Content ||
		v.Protocol.Reference != "reference_videos" || strings.Join(v.Resolutions, ",") != "720p,1080p" || len(v.Ratios) != 6 {
		t.Fatalf("unexpected Flash profile %+v", v)
	}
	audio := false
	b, err := v.payload(videoInput{Prompt: "cloud", Seconds: 5, Ratio: "4:3", Resolution: "720p", Audio: &audio})
	must(t, err)
	var body map[string]any
	must(t, json.Unmarshal(b.data, &body))
	if body["size"] != "4:3" || body["seconds"] != "5" || body["generate_audio"] != false || len(body) != 6 {
		t.Fatal("wrong wire fields")
	}
	l.ID++
	if _, ok := l.match(model{ID: l.Model}); ok {
		t.Fatal("transport assumed for a different listing")
	}
}
