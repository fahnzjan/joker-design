package main

import (
	"fmt"
	"slices"
	"strconv"
)

// A frame describes a request, not a guarantee about the returned image.
type frame struct {
	Ratio  string `json:"ratio"`
	Pixels string `json:"pixels,omitempty"`
	Custom bool   `json:"custom,omitempty"`
}

const (
	ratioSize        = "ratios"
	configuredSize   = "configured"
	customPixels     = "custom-pixels"
	seedreamSize     = "pixstudio-seedream"
	pixStudioQuality = "pixstudio-quality"
)

// parseDimension accepts only strings already matched by aspect or pixels.
func parseDimension(parts []string) (int, int) {
	a, _ := strconv.Atoi(parts[1])
	b, _ := strconv.Atoi(parts[2])
	return a, b
}

func matchesSize(ratio, size string) bool {
	parts := aspect.FindStringSubmatch(ratio)
	if parts == nil {
		return false
	}
	if size == ratio {
		return true
	}
	dims := pixels.FindStringSubmatch(size)
	if dims == nil {
		return false
	}
	a, b := parseDimension(parts)
	w, h := parseDimension(dims)
	return w*b == h*a
}

func sizeRatio(size string) string {
	if aspect.MatchString(size) {
		return size
	}
	dims := pixels.FindStringSubmatch(size)
	if dims == nil {
		return ""
	}
	w, h := parseDimension(dims)
	a, b := w, h
	for b != 0 {
		a, b = b, a%b
	}
	return fmt.Sprintf("%d:%d", w/a, h/a)
}

// These are the application's composition shortcuts. The pixel endpoint takes
// custom WxH, not a vendor list of ratios. Fit exactly inside the configured
// square; never round the ratio, increase either edge or invent a tier.
var canvasRatios = []string{"1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "4:5", "5:4"}

func (m model) frames(r imageRule) []frame {
	if r.Default {
		return nil
	}
	var ratios []string
	if m.sizeMode() == ratioSize && r.Size == "" {
		ratios = m.Profile.Ratios
	} else if m.seedreamResolution(r) {
		ratios = m.legacyImage(seedreamSize).ratios
	} else if m.sizeMode() == pixStudioQuality && r.Size == "" && r.Resolution == "" && slices.Contains([]string{"low", "medium", "high"}, r.Quality) {
		ratios = m.legacyImage(pixStudioQuality).ratios
	}
	if len(ratios) > 0 {
		var result []frame
		for _, ratio := range ratios {
			result = append(result, frame{Ratio: ratio})
		}
		return result
	}
	ratio := sizeRatio(r.Size)
	if ratio == "" {
		return nil
	}
	if r.Ratio != "" {
		ratio = r.Ratio
	}
	if aspect.MatchString(r.Size) {
		return []frame{{Ratio: ratio}}
	}
	if m.sizeMode() != customPixels || sizeRatio(r.Size) != "1:1" || r.Tier == "" {
		return []frame{{Ratio: ratio, Pixels: r.Size}}
	}
	edge, _ := parseDimension(pixels.FindStringSubmatch(r.Size))
	result := []frame{{Ratio: ratio, Pixels: r.Size}}
	for _, candidate := range canvasRatios {
		if candidate == "1:1" {
			continue
		}
		a, b := parseDimension(aspect.FindStringSubmatch(candidate))
		factor := edge / max(a, b)
		if factor > 0 {
			result = append(result, frame{Ratio: candidate, Pixels: fmt.Sprintf("%dx%d", a*factor, b*factor), Custom: true})
		}
	}
	return result
}

// Apply the requested frame to a copy. Older callers that omit ratio keep
// their saved size. Neither the input rule nor the stored profile is changed.
func (m model) framedRule(r imageRule, requested string) (imageRule, bool) {
	if r.Ratio == "" {
		r.Ratio = sizeRatio(r.Size)
	}
	r.omitN = m.omitImageCount()
	if m.seedreamResolution(r) && r.edit() {
		r.Kind = "edit-json"
	}
	if requested == "" {
		return r, true
	}
	for _, f := range m.frames(r) {
		if requested != f.Ratio {
			continue
		}
		r.Ratio = f.Ratio
		r.Size = f.Pixels
		if r.Size == "" {
			r.Size = f.Ratio
		}
		return r, true
	}
	return imageRule{}, false
}
