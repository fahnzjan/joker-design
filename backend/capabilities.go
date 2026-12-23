package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

// One authorized quality mapping. Ratio is kept for older saved profiles.
type imageRule struct {
	omitN        bool   // resolved from the profile, never accepted from the client
	Kind         string `json:"kind"` // generation, edit-multipart, edit-json
	Default      bool   `json:"use_default,omitempty"`
	QualityLabel string `json:"quality_label,omitempty"`
	Tier         string `json:"tier,omitempty"`
	Ratio        string `json:"ratio,omitempty"`
	Size         string `json:"size,omitempty"`
	Quality      string `json:"quality,omitempty"`
	Resolution   string `json:"resolution,omitempty"`
}

type profile struct {
	Counts   *numberOptions `json:"counts,omitempty"`
	Count    string         `json:"count,omitempty"`
	Ratios   []string       `json:"ratios,omitempty"`
	SizeMode string         `json:"size_mode,omitempty"`
	Provider string         `json:"provider"`
	Rules    []imageRule    `json:"rules"`
}

var pixels = regexp.MustCompile(`^([1-9][0-9]{0,4})x([1-9][0-9]{0,4})$`)
var aspect = regexp.MustCompile(`^([1-9][0-9]{0,4}):([1-9][0-9]{0,4})$`)
var parameter = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,40}$`)

func (r imageRule) edit() bool { return r.Kind != "generation" }

func (m model) checkProfile() error {
	p := m.Profile
	if p == nil {
		return nil
	}
	if p.Counts != nil && len(p.Counts.choices(8)) == 0 {
		return fmt.Errorf("请配置 1 至 8 张之间的有效生成张数")
	}
	if p.Count != "" && p.Count != "one" && p.Count != "omit" {
		return fmt.Errorf("图片数量字段无效")
	}
	if len(p.Ratios) > 0 && p.SizeMode != ratioSize {
		return fmt.Errorf("请选择按画幅传递尺寸")
	}
	switch p.SizeMode {
	case "", configuredSize, customPixels:
	case ratioSize:
		if !validOptions(p.Ratios, aspect) {
			return fmt.Errorf("请填写有效且不重复的画幅，如 16:9、1:1")
		}
	case pixStudioQuality, seedreamSize:
		if m.legacyImage(p.SizeMode).id == "" {
			return fmt.Errorf("旧版尺寸协议与模型不匹配")
		}
	default:
		return fmt.Errorf("未知的尺寸协议")
	}
	if p.Rules == nil {
		return fmt.Errorf("请明确提交组合列表，清空时使用空列表")
	}
	if len(p.Rules) > 256 {
		return fmt.Errorf("每个模型最多配置 256 个组合")
	}
	if p.Provider != "" && (!validName(p.Provider) || strings.TrimSpace(p.Provider) != p.Provider) {
		return fmt.Errorf("请检查公开的通道名称（最多 40 字）")
	}
	type choice struct {
		Edit                      bool
		QualityLabel, Tier, Ratio string
	}
	seen := map[choice]bool{}
	for i, r := range p.Rules {
		if err := m.checkRule(r); err != nil {
			return fmt.Errorf("第 %d 行：%w", i+1, err)
		}
		k := choice{r.edit(), r.QualityLabel, r.Tier, sizeRatio(r.Size)}
		if seen[k] {
			return fmt.Errorf("第 %d 行：同一模式的质量和尺寸映射重复", i+1)
		}
		seen[k] = true
	}
	return nil
}

func (m model) checkRule(r imageRule) error {
	switch r.Kind {
	case "generation":
		if len(m.Routes) > 0 && !m.canGenerate() {
			return fmt.Errorf("此模型的接口列表不含文生图")
		}
	case "edit-multipart", "edit-json":
		if len(m.Routes) > 0 && !m.canEdit() {
			return fmt.Errorf("此模型的接口列表不含图生图")
		}
	default:
		return fmt.Errorf("请选择任务和请求格式")
	}
	if r.Default {
		if r != (imageRule{Kind: r.Kind, Default: true}) {
			return fmt.Errorf("上游默认不能指定档位、比例或请求参数")
		}
		return nil
	}
	useRatios := m.Profile != nil && m.Profile.SizeMode == ratioSize
	if useRatios && (r.Size != "" || r.Ratio != "") {
		return fmt.Errorf("按画幅传递时请留空图片尺寸")
	}
	if r.Tier == "" && r.QualityLabel == "" && sizeRatio(r.Size) == "" {
		return fmt.Errorf("请填写质量名称或分辨率档位")
	}
	for _, label := range []string{r.Tier, r.QualityLabel} {
		if label != "" && (!validName(label) || strings.TrimSpace(label) != label || utf8.RuneCountInString(label) > 20) {
			return fmt.Errorf("质量、分辨率名称各限 20 字")
		}
	}
	if r.Size == "" && r.Quality == "" && r.Resolution == "" && !useRatios {
		return fmt.Errorf("请填写上游参数或选择上游默认")
	}
	for _, s := range []string{r.Quality, r.Resolution} {
		if s != "" && !parameter.MatchString(s) {
			return fmt.Errorf("quality、resolution 仅支持字母、数字、点、短横线和下划线，最多 40 位")
		}
	}
	if r.Ratio != "" && !matchesSize(r.Ratio, r.Size) {
		return fmt.Errorf("旧画幅与 size 不一致")
	}
	if pixels.MatchString(r.Size) && r.Resolution != "" {
		return fmt.Errorf("精确尺寸须省略 resolution")
	}
	if r.Size != "" && sizeRatio(r.Size) == "" && !parameter.MatchString(r.Size) {
		return fmt.Errorf("size 参数无效")
	}
	return nil
}

// Public choices contain no credential IDs, secrets or provider request parameters.
type publicOption struct {
	Frames       []frame `json:"frames,omitempty"`
	Code         string  `json:"code"`
	Edit         bool    `json:"edit"`
	Default      bool    `json:"use_default,omitempty"`
	QualityLabel string  `json:"quality_label,omitempty"`
	Tier         string  `json:"tier,omitempty"`
	Ratio        string  `json:"ratio,omitempty"`
	Pixels       string  `json:"pixels,omitempty"`
}
type publicModel struct {
	Counts   *numberOptions `json:"counts,omitempty"`
	ID       string         `json:"id"`
	Variant  string         `json:"variant"`
	Provider string         `json:"provider,omitempty"`
	Options  []publicOption `json:"options"`
}

func fingerprint(values ...any) string {
	data, _ := json.Marshal(values)
	hash := sha256.Sum256(data)
	return hex.EncodeToString(hash[:16])
}
func (m model) public(tokenID string) publicModel {
	out := publicModel{ID: m.ID, Variant: fingerprint(tokenID, m.ID), Options: []publicOption{}}
	if m.isDisabled() || m.Profile == nil || m.checkProfile() != nil {
		return out
	}
	out.Provider = m.Profile.Provider
	out.Counts = m.Profile.Counts
	if out.Counts == nil {
		out.Counts = &numberOptions{Min: 1, Max: 8, Step: 1}
	}
	for _, r := range m.Profile.Rules {
		opt := publicOption{
			Code: fingerprint(out.Variant, out.Provider, r),
			Edit: r.edit(), Default: r.Default, QualityLabel: r.QualityLabel, Tier: r.Tier,
			Frames: m.frames(r),
		}
		if m.Profile.Count != "" || len(m.Profile.Ratios) > 0 {
			opt.Code = fingerprint(out.Variant, out.Provider, r, m.Profile.SizeMode, m.Profile.Count, m.Profile.Ratios)
		} else if m.Profile.SizeMode != "" {
			opt.Code = fingerprint(out.Variant, out.Provider, r, m.Profile.SizeMode)
		}
		// Preserve older readers of single fixed mappings only.
		if len(opt.Frames) == 1 {
			opt.Ratio = opt.Frames[0].Ratio
			opt.Pixels = opt.Frames[0].Pixels
		}
		out.Options = append(out.Options, opt)
	}
	return out
}
func (m model) configured() bool {
	return m.Profile != nil && len(m.Profile.Rules) > 0 && m.checkProfile() == nil
}

func catalog(tokens []credential) []publicModel {
	out := []publicModel{}
	for _, t := range tokens {
		if t.Disabled {
			continue
		}
		for _, m := range t.Models {
			if item := m.public(t.ID); len(item.Options) > 0 {
				out = append(out, item)
			}
		}
	}
	return out
}

// Re-resolve every request against the current enabled profiles. Stale choices
// never fall through to another merchant with the same upstream model ID.
func resolveRule(tokens []credential, f fields, edit bool) (credential, imageRule, bool) {
	for _, t := range tokens {
		if t.Disabled {
			continue
		}
		for _, m := range t.Models {
			if m.ID != f.Model {
				continue
			}
			for i, opt := range m.public(t.ID).Options {
				if opt.Edit != edit {
					continue
				}
				rule := m.Profile.Rules[i]
				if f.Option == opt.Code {
					mapped, ok := m.framedRule(rule, f.Ratio)
					return t, mapped, ok
				}
			}
		}
	}
	return credential{}, imageRule{}, false
}

func chosenProvider(token credential, id string) string {
	for _, m := range token.Models {
		if m.ID == id && m.Profile != nil {
			return m.Profile.Provider
		}
	}
	return ""
}
