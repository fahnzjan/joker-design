package main

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Only parse bounded table cells and known wire formats. Never interpret
// Markdown as a template, a request destination, or a source of extra fields.
type docField struct {
	kind, detail string
	required     bool
}
type docFields map[string]docField

// Some merchants list two spellings of the same wire field in one cell.
// Keep separate rows ambiguous, and send only the documented primary name.
func docParameterName(cell string) string {
	name := strings.TrimSpace(inlineMarkup.Replace(cell))
	if name == "size / aspect_ratio" || name == "size/aspect_ratio" {
		return "size"
	}
	return name
}

func readFields(doc string) docFields {
	fields := docFields{}
	for _, line := range strings.Split(doc, "\n") {
		line = strings.TrimSpace(line)
		var cols []string
		if strings.HasPrefix(line, "|") {
			cols = strings.Split(strings.Trim(line, "|"), "|")
		} else {
			cols = strings.Split(line, "\t")
		}
		if len(cols) != 4 {
			continue
		}
		for i, col := range cols {
			cols[i] = strings.Trim(col, " `*\t\r")
		}
		name := docParameterName(cols[0])
		if !fieldName.MatchString(name) {
			continue
		}
		if _, exists := fields[name]; exists || len(fields) >= 96 || sensitiveField.MatchString(name) {
			return nil
		}
		required := slices.Contains([]string{"是", "必填", "required", "yes", "true"}, strings.ToLower(cols[2]))
		detail := strings.ReplaceAll(cols[3], "`", "")
		if len(detail) > 1024 {
			return nil
		}
		fields[name] = docField{strings.ToLower(cols[1]), detail, required}
	}
	return fields
}

func (fields docFields) oneOf(names ...string) string {
	found := ""
	for _, name := range names {
		if _, ok := fields[name]; ok {
			if found != "" {
				return ""
			}
			found = name
		}
	}
	return found
}

func (fields docFields) canSupply(names ...string) bool {
	for key, field := range fields {
		if field.required && !slices.Contains(names, key) {
			return false
		}
	}
	return true
}

var (
	ratioValues      = regexp.MustCompile(`\b[1-9][0-9]{0,3}:[1-9][0-9]{0,3}\b`)
	resolutionValues = regexp.MustCompile(`\b(?:[1-9][0-9]{2,3}[pP]|[0-9](?:\.[0-9])?[kK])\b`)
	secondRange      = regexp.MustCompile(`\b([1-9][0-9]{0,2})\s*[-~～–—至]\s*([1-9][0-9]{0,2})\s*(?:秒|s\b|seconds?)`)
	tierPairs        = regexp.MustCompile(`\b(low|medium|high)\s*(?:→|->|=|对应)\s*([0-9](?:\.[0-9])?[kK])\b`)
	videoPoll        = regexp.MustCompile(`/v1/videos/\{(?:task_id|id|video_id)\}`)
	videoContentPath = regexp.MustCompile(`/v1/videos/\{(?:task_id|id|video_id)\}/content`)
	// A standalone instruction such as "使用 JSON，…" specifies the request
	// format. A response example or "响应使用 JSON" does not.
	inlineMarkup    = strings.NewReplacer("`", "", "*", "")
	jsonInstruction = regexp.MustCompile(`(?m)(?:^|[，,。；;：:])\s*[-—•]*\s*` +
		`(?:本模型|请求(?:体|格式)?|提交(?:时|任务时)?)?\s*(?:请|应|须|必须)?(?:使用|采用|仅接受|只接受)\s*` +
		`json[ \t]*(?:提交|格式|请求|调用|发送|[，,。；;：:]|$)`)
	// A top-level array supplied as input also identifies the request format.
	// Only use this wording alongside a documented array parameter.
	jsonVideoArray = regexp.MustCompile(`(?m)(?:^|[，,。；;：:])\s*[-—•]*\s*(?:参考视频(?:或音频)?|reference_videos)\s*(?:通过|以)\s*顶层\s*json\s*数组(?:的形式)?传入`)
)

func values(pattern *regexp.Regexp, detail string) []string {
	var out []string
	for _, value := range pattern.FindAllString(detail, -1) {
		if !slices.Contains(out, value) {
			out = append(out, value)
		}
	}
	return out
}

func (l marketplaceListing) documentedPreset(m model, has func(string, string) bool) (preset, bool) {
	provider := strings.TrimSpace(l.Provider)
	if provider == "" {
		provider = l.Slug
	}
	if !validName(provider) || sensitiveField.MatchString(provider) || len(l.ParamsDoc) > 64<<10 {
		return preset{}, false
	}
	doc := l.ParamsDoc
	fields := readFields(doc)
	if len(fields) == 0 || fields["prompt"].kind == "" || strings.Contains(strings.ToLower(doc), "idempotency-key") {
		return preset{}, false
	}
	listing := strconv.Itoa(l.ID)
	result := model{ID: m.ID}
	if has("openai-video", "/v1/videos") {
		v := videoSpec{Model: m.ID, Provider: provider, Listing: listing}
		if !v.fromTable(fields, doc) {
			return preset{}, false
		}
		result.Routes = []string{"openai-video"}
		result.VideoRoute = listing
		result.VideoProfile = &v
	} else {
		if !fields.canSupply("model", "prompt", "size", "quality", "resolution", "image_urls", "image", "n") {
			return preset{}, false
		}
		p := &profile{Provider: provider, SizeMode: configuredSize, Count: "omit"}
		if fields["n"].required {
			p.Count = "one"
		}
		ratios := values(ratioValues, fields["size"].detail)
		if len(ratios) > 0 && !fields["size"].required {
			p.SizeMode = ratioSize
			p.Ratios = ratios
		}
		var rules []imageRule
		if fields["size"].required || fields["resolution"].required && fields["quality"].required {
			return preset{}, false
		}
		if !fields["quality"].required {
			for _, tier := range values(resolutionValues, fields["resolution"].detail) {
				rules = append(rules, imageRule{Tier: tier, Resolution: tier})
			}
		}
		if len(rules) == 0 && !fields["resolution"].required {
			for _, pair := range tierPairs.FindAllStringSubmatch(fields["quality"].detail, -1) {
				rules = append(rules, imageRule{Tier: pair[2], Quality: pair[1]})
			}
		}
		if len(rules) == 0 {
			if fields["resolution"].required || fields["quality"].required {
				return preset{}, false
			}
			if len(ratios) > 0 {
				rules = []imageRule{{Tier: "默认画质"}}
			} else {
				rules = []imageRule{{Default: true}}
			}
		}
		add := func(route, kind string) {
			result.Routes = append(result.Routes, route)
			for _, rule := range rules {
				rule.Kind = kind
				p.Rules = append(p.Rules, rule)
			}
		}
		if has("image-generation", "/v1/images/generations") && !fields["image_urls"].required && !fields["image"].required {
			add("image-generation", "generation")
		}
		if has("image-edit", "/v1/images/edits") {
			detail := strings.ToLower(fields["image_urls"].detail)
			if !fields["image"].required && (strings.Contains(detail, "base64") || strings.Contains(detail, "data uri")) {
				add("image-edit", "edit-json")
			} else if fields["image"].kind == "file" && !fields["image_urls"].required {
				add("image-edit", "edit-multipart")
			}
		}
		result.Profile = p
		if !result.configured() {
			return preset{}, false
		}
	}
	return preset{provider, listing, result}, true
}

func (v *videoSpec) fromTable(fields docFields, doc string) bool {
	p := &videoProtocol{Duration: fields.oneOf("seconds", "duration"), Ratio: fields.oneOf("ratio", "size", "aspect_ratio")}
	// PixStudio's Flash table declares the OpenAI video endpoint and JSON
	// array inputs, but omits its transport and polling examples.
	flash := v.Listing == "31163" && v.Model == "seedance-2.6-flash" && strings.EqualFold(v.Provider, "PixStudio") &&
		fields["reference_videos"].kind == "string[]" && !strings.Contains(doc, "/v1/videos/")
	if p.Duration == "" || p.Ratio == "" || (!videoPoll.MatchString(doc) && !flash) || strings.Contains(doc, "/v1/tasks/") {
		return false
	}
	duration := fields[p.Duration]
	bounds := secondRange.FindAllStringSubmatch(duration.detail, -1)
	if len(bounds) != 1 {
		return false
	}
	v.Min, _ = strconv.Atoi(bounds[0][1])
	v.Max, _ = strconv.Atoi(bounds[0][2])
	switch duration.kind {
	case "string":
		asString := true
		p.StringDuration = &asString
	case "integer 或 string", "string 或 integer":
		// Some OpenAI-compatible gateways validate seconds as a string
		// before the merchant sees the request. Keep duration numeric.
		if p.Duration == "seconds" {
			asString := true
			p.StringDuration = &asString
		}
	case "integer", "int", "number":
	default:
		return false
	}
	// The tail of an enum can explicitly list unsupported resolutions.
	allowed, _, _ := strings.Cut(fields["resolution"].detail, "不支持")
	v.Resolutions = values(resolutionValues, allowed)
	v.Ratios = values(ratioValues, fields[p.Ratio].detail)
	if name := fields.oneOf("generate_audio", "audio"); name != "" && slices.Contains([]string{"bool", "boolean"}, fields[name].kind) {
		p.Audio = name
		v.Audio = true
	}
	if !fields.canSupply("model", "prompt", p.Duration, p.Ratio, "resolution", p.Audio) {
		return false
	}
	lower := strings.ToLower(doc)
	plain := inlineMarkup.Replace(lower)
	ref := fields["reference_videos"]
	jsonBody := flash || strings.Contains(lower, "application/json") || jsonInstruction.MatchString(plain) ||
		(ref.kind == "string[]" && jsonVideoArray.MatchString(plain))
	formBody := strings.Contains(lower, "multipart/form-data")
	if jsonBody == formBody {
		return false
	}
	p.Format = "json"
	if formBody {
		p.Format = "multipart"
	}
	if !formBody && ref.kind == "string[]" &&
		strings.Contains(strings.ToLower(ref.detail), "mp4") && strings.Contains(strings.ToLower(ref.detail), "http") {
		p.Reference = "reference_videos"
	}
	p.Content = flash || videoContentPath.MatchString(doc)
	nested := strings.Contains(doc, "task_result.videos") || (strings.Contains(doc, `"task_result"`) && strings.Contains(doc, `"videos"`))
	direct := strings.Contains(doc, "video_url") && !strings.Contains(doc, "video_urls")
	switch {
	case nested && direct:
		return false
	case nested:
		p.Result = "task_result.videos[0].url"
	case direct:
		p.Result = "video_url"
	case p.Content:
		p.Result = "content"
	default:
		return false
	}
	p.TaskID = strings.Contains(doc, "/v1/videos/{task_id}")
	v.Protocol = p
	*v = v.withDurationDefault().withParameterDefaults()
	return v.valid()
}
