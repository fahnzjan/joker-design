package main

import (
	"slices"
	"strconv"
	"strings"
)

// Backwards-compatible defaults for old size modes and incomplete listings.
type imagePreset struct {
	id, slug, provider, mode string
	ratios                   []string
	edges                    []int
	omitN                    bool
}

var imagePresets = map[int]imagePreset{
	27770: {id: "seedream-5-5", slug: "pixstudio", provider: "PixStudio", mode: seedreamSize, ratios: []string{"1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "2:1", "1:2"}},
	30616: {id: "gemini-nano-banana-3", slug: "pixstudio", provider: "PixStudio", mode: pixStudioQuality, ratios: []string{"1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "5:4", "4:5", "21:9", "4:1", "1:4", "8:1", "1:8"}},
	5826:  {id: "gpt-image-2", slug: "pixstudio", provider: "PixStudio", mode: pixStudioQuality, omitN: true, ratios: []string{"1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "5:4", "4:5", "2:1", "1:2", "3:1", "1:3", "21:9", "9:21"}},
	30693: {id: "gemini-nano-banana-3", slug: "4k-image", provider: "4K生图", mode: customPixels, edges: []int{1, 2, 4, 8}},
	17326: {id: "gemini-nano-banana-2.1", slug: "4k-image", provider: "4K生图", mode: customPixels, edges: []int{1, 2}},
	5805:  {id: "gemini-3-pro-image", slug: "4k-image", provider: "4K生图", mode: customPixels, edges: []int{1, 2}},
}

func (p imagePreset) rules(kind string) []imageRule {
	switch p.mode {
	case seedreamSize:
		return []imageRule{{Kind: kind, Tier: "1K", Resolution: "1K"}, {Kind: kind, Tier: "1.5K", Resolution: "1.5K"}, {Kind: kind, Tier: "2K", Resolution: "2K"}}
	case pixStudioQuality:
		return []imageRule{{Kind: kind, Tier: "1K", Quality: "low"}, {Kind: kind, Tier: "2K", Quality: "medium"}, {Kind: kind, Tier: "4K", Quality: "high"}}
	case customPixels:
		var rules []imageRule
		for _, k := range p.edges {
			edge := strconv.Itoa(k * 1024)
			rules = append(rules, imageRule{Kind: kind, Tier: strconv.Itoa(k) + "K", Size: edge + "x" + edge})
		}
		return rules
	}
	return nil
}

func (m model) expandImageDefaults() {
	p := m.Profile
	if p == nil {
		return
	}
	if p.Count == "" {
		p.Count = "one"
	}
	if ratios := m.legacyImage(p.SizeMode).ratios; len(ratios) > 0 {
		p.Ratios = ratios
		p.SizeMode = ratioSize
	}
}

func reviewedModel(id string) bool {
	for _, p := range imagePresets {
		if p.id == id {
			return true
		}
	}
	return slices.ContainsFunc(videoSpecs, func(v videoSpec) bool { return v.Model == id })
}

// Defaults for records saved before profiles existed and for offline setup.
var videoSpecs = []videoSpec{
	videoSpec{Listing: "6225", Provider: "PixStudio", Model: "minimax-h3", Durations: &numberOptions{Min: 1, Max: 15, Step: 1}, Resolutions: []string{"480p", "768p"}, Ratios: []string{"16:9", "9:16", "1:1"},
		Protocol: &videoProtocol{Format: "multipart", Duration: "seconds", Ratio: "size", Result: "task_result.videos[0].url", Content: true}}.withParameterDefaults(),
	videoSpec{Listing: "11101", Provider: "PixStudio", Model: "wan3.0-video", Durations: &numberOptions{Min: 2, Max: 30, Step: 1}, Resolutions: []string{"480P", "720P", "1080P"}, Ratios: []string{"16:9", "9:16", "1:1", "4:3", "3:4"}, Audio: true,
		Protocol: &videoProtocol{Format: "json", Duration: "seconds", Ratio: "size", Audio: "generate_audio", Result: "task_result.videos[0].url"}}.withParameterDefaults(),
	videoSpec{Listing: "30657", Provider: "7Code", Model: "seedance-2.0-fast", Durations: &numberOptions{Min: 4, Max: 15, Step: 1}, Resolutions: []string{"480p", "720p", "1080p"}, Ratios: []string{"16:9", "9:16", "1:1"}, Audio: true,
		Protocol: &videoProtocol{Format: "json", Duration: "duration", Ratio: "ratio", Audio: "generate_audio", Result: "video_url", TaskID: true}}.withParameterDefaults(),
	videoSpec{Listing: "31020", Provider: "PixStudio", Model: "kling-v4.5-preview", Durations: &numberOptions{Min: 3, Max: 45, Step: 1}, Resolutions: []string{"1080p", "480p"}, Ratios: []string{"16:9", "9:16", "4:3", "3:4", "1:1", "21:9"}, FixedAudio: true,
		Protocol: &videoProtocol{Format: "json", Duration: "seconds", Ratio: "size", Result: "task_result.videos[0].url"}}.withParameterDefaults(),
}

// Legacy profiles have no protocol field. Match only known SubRouter channels,
// model IDs and wire shapes. A different gateway or ambiguous route stays literal.
func (m model) sizeMode() string {
	if m.Profile != nil && m.Profile.SizeMode != "" {
		return m.Profile.SizeMode
	}
	if m.gatewayChannel == "" {
		return configuredSize
	}
	for _, p := range imagePresets {
		if p.id == m.ID && strings.EqualFold(m.gatewayChannel, p.provider) && p.mode != pixStudioQuality {
			return p.mode
		}
	}
	return configuredSize
}

func (m model) legacyImage(mode string) imagePreset {
	for _, p := range imagePresets {
		if p.id == m.ID && p.mode == mode {
			return p
		}
	}
	return imagePreset{}
}

func (m model) seedreamResolution(r imageRule) bool {
	return m.sizeMode() == seedreamSize && r.Size == "" && r.Quality == "" && slices.Contains([]string{"1K", "1.5K", "2K"}, r.Resolution)
}

func (m model) omitImageCount() bool {
	p := m.Profile
	if p == nil {
		return false
	}
	if p.Count != "" {
		return p.Count == "omit"
	}
	legacy := m.legacyImage(pixStudioQuality)
	return legacy.omitN && (p.SizeMode == pixStudioQuality || strings.EqualFold(p.Provider, legacy.provider) || strings.EqualFold(m.gatewayChannel, legacy.provider))
}
