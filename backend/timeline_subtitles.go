package main

import (
	"errors"
	"fmt"
	imglib "image"
	"image/color"
	"image/draw"
	"image/png"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/gobold"
	"golang.org/x/image/font/gofont/goregular"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"
)

type subtitleStyle struct {
	Font, Color, StrokeColor, BackgroundColor, Position string
	FontSize, StrokeWidth, BackgroundOpacity            int
}

var subtitleColor = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)

func (s *subtitleStyle) valid() bool {
	return s == nil || ((s.Font == "sans" || s.Font == "bold" || s.Font == "serif") &&
		(s.Position == "top" || s.Position == "middle" || s.Position == "bottom") &&
		s.FontSize >= 16 && s.FontSize <= 120 && s.StrokeWidth >= 0 && s.StrokeWidth <= 8 &&
		s.BackgroundOpacity >= 0 && s.BackgroundOpacity <= 100 && subtitleColor.MatchString(s.Color) &&
		subtitleColor.MatchString(s.StrokeColor) && subtitleColor.MatchString(s.BackgroundColor))
}

func subtitleFont(family string) (*opentype.Font, func()) {
	type choice struct {
		path  string
		index int
	}
	choices := []choice{}
	const hiragino = "/System/Library/Fonts/Hiragino Sans GB.ttc"
	switch family {
	case "serif":
		choices = append(choices, choice{"/System/Library/Fonts/Supplemental/Songti.ttc", 6},
			choice{"/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc", 2},
			choice{"/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 0})
	case "bold":
		choices = append(choices, choice{hiragino, 2}, choice{"/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 2},
			choice{"/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 0})
	default:
		choices = append(choices, choice{os.Getenv("MIRA_SUBTITLE_FONT"), 0}, choice{hiragino, 0},
			choice{"/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 2},
			choice{"/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", 0}, choice{"/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 0})
	}
	for _, c := range choices {
		f, err := os.Open(c.path)
		if err != nil {
			continue
		}
		if fonts, err := opentype.ParseCollectionReaderAt(f); err == nil {
			if face, err := fonts.Font(c.index); err == nil {
				return face, func() { f.Close() }
			}
		}
		f.Close()
	}
	if family == "serif" {
		return nil, func() {}
	}
	data := goregular.TTF
	if family == "bold" {
		data = gobold.TTF
	}
	face, _ := opentype.Parse(data)
	return face, func() {}
}

func subtitlePaint(hex string, alpha uint8) *imglib.Uniform {
	n, _ := strconv.ParseUint(hex[1:], 16, 32)
	return imglib.NewUniform(color.NRGBA{R: uint8(n >> 16), G: uint8(n >> 8), B: uint8(n), A: alpha})
}

// The preview and FFmpeg both composite this transparent frame. Dimensions
// in the timeline are expressed in pixels at 1080p.
func renderSubtitle(width, height int, text string, style *subtitleStyle) (*imglib.RGBA, error) {
	if style == nil {
		style = &subtitleStyle{Font: "sans", FontSize: 48, Color: "#ffffff", StrokeColor: "#000000", BackgroundColor: "#000000", BackgroundOpacity: 60, Position: "bottom"}
	}
	ttf, closeFont := subtitleFont(style.Font)
	defer closeFont()
	if ttf == nil {
		return nil, errors.New("服务端未安装所选字幕字体，请更换字体。")
	}
	scale := float64(height) / 1080
	size := float64(style.FontSize) * scale
	face, err := opentype.NewFace(ttf, &opentype.FaceOptions{Size: size, DPI: 72})
	if err != nil {
		return nil, errors.New("字幕字体无法加载，请检查服务端字体。")
	}
	defer face.Close()
	stroke := int(math.Round(scale * float64(style.StrokeWidth)))
	padX, padY, line := int(.45*size)+stroke, int(.12*size)+stroke, int(1.4*size)
	var lines []string
	var current string
	var advance fixed.Int26_6
	for _, r := range strings.ReplaceAll(text, "\r", "") {
		if r == '\n' {
			lines = append(lines, current)
			current = ""
			advance = 0
			continue
		}
		step, ok := face.GlyphAdvance(r)
		if !ok {
			return nil, fmt.Errorf("字幕字体缺少字符 %q，请更换字体。", r)
		}
		if (advance + step).Ceil() > width*9/10-2*padX {
			lines = append(lines, current)
			current = ""
			advance = 0
		}
		current += string(r)
		advance += step
	}
	lines = append(lines, current)
	margin := int(math.Round(float64(height) * .07))
	boxHeight := len(lines)*line + 2*padY
	if boxHeight > height-2*margin {
		return nil, errors.New("字幕行数过多，请缩小字号或拆分字幕。")
	}
	top := height - margin - boxHeight
	switch style.Position {
	case "top":
		top = margin
	case "middle":
		top = (height - boxHeight) / 2
	}
	img := imglib.NewRGBA(imglib.Rect(0, 0, width, height))
	boxWidth := 0
	for _, line := range lines {
		boxWidth = max(boxWidth, font.MeasureString(face, line).Ceil()+2*padX)
	}
	box := imglib.Rect((width-boxWidth)/2, top, (width+boxWidth)/2, top+boxHeight)
	draw.Draw(img, box, subtitlePaint(style.BackgroundColor, uint8((style.BackgroundOpacity*255+50)/100)), imglib.Point{}, draw.Src)
	mask := imglib.NewAlpha(box)
	d := font.Drawer{Dst: mask, Src: imglib.White, Face: face}
	metrics := face.Metrics()
	for j, text := range lines {
		d.Dot = fixed.P((width-d.MeasureString(text).Ceil())/2, top+padY+j*line+(line+metrics.Ascent.Ceil()-metrics.Descent.Ceil())/2)
		d.DrawString(text)
	}
	if stroke > 0 {
		ink := subtitlePaint(style.StrokeColor, 255)
		for y := -stroke; y <= stroke; y++ {
			for x := -stroke; x <= stroke; x++ {
				if x*x+y*y <= stroke*stroke {
					draw.DrawMask(img, box, ink, imglib.Point{}, mask, box.Min.Add(imglib.Pt(x, y)), draw.Over)
				}
			}
		}
	}
	draw.DrawMask(img, box, subtitlePaint(style.Color, 255), imglib.Point{}, mask, box.Min, draw.Over)
	return img, nil
}

func (s *service) previewSubtitle(w http.ResponseWriter, r *http.Request, _ user) {
	var input struct {
		Resolution, Text string
		Style            *subtitleStyle
	}
	if !decode(w, r, &input) {
		return
	}
	width, height := exportSize(input.Resolution)
	if width == 0 || !input.Style.valid() || strings.TrimSpace(input.Text) == "" || utf8.RuneCountInString(input.Text) > 240 {
		fail(w, 400, "字幕内容、样式或预览分辨率无效。")
		return
	}
	if !s.acquireVideoSlot(r.Context(), true) {
		fail(w, 429, "字幕预览繁忙，请稍后再试。")
		return
	}
	defer func() { <-s.videoSlots }()
	img, err := renderSubtitle(width, height, input.Text, input.Style)
	if err != nil {
		fail(w, 422, err.Error())
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Type", "image/png")
	encoder := png.Encoder{CompressionLevel: png.BestSpeed}
	encoder.Encode(w, img)
}

func (p renderPlan) subtitleInput(tmp string, first, end int) (string, error) {
	var manifest strings.Builder
	encoder := png.Encoder{CompressionLevel: png.BestSpeed}
	writtenBlank := false
	write := func(name string, img *imglib.RGBA, frames int) error {
		if frames <= 0 {
			return nil
		}
		fmt.Fprintf(&manifest, "file %s.png\noption framerate %d\nduration %.9f\n", name, p.fps, float64(frames)/float64(p.fps))
		if img == nil {
			if writtenBlank {
				return nil
			}
			img = imglib.NewRGBA(imglib.Rect(0, 0, p.width, p.height))
			writtenBlank = true
		}
		return writeFile(filepath.Join(tmp, name+".png"), func(w io.Writer) error { return encoder.Encode(w, img) })
	}
	at := first
	frame := func(t float64) int { return int(math.Ceil(t*float64(p.fps) - 1e-6)) }
	for i, cue := range p.captions {
		a, b := max(first, frame(cue.Start)), min(end, frame(cue.Start+cue.Duration))
		if b <= a {
			continue
		}
		if write("blank", nil, a-at) != nil {
			return "", errors.New("无法写入字幕背景。")
		}
		img, err := renderSubtitle(p.width, p.height, cue.Text, cue.Style)
		if err != nil {
			return "", err
		}
		if write(fmt.Sprintf("cue-%d", i), img, b-a) != nil {
			return "", errors.New("无法生成字幕画面。")
		}
		at = b
	}
	if at == first {
		return "", nil
	}
	path := filepath.Join(tmp, "captions.txt")
	if write("blank", nil, end-at) != nil || os.WriteFile(path, []byte(manifest.String()), 0600) != nil {
		return "", errors.New("写入字幕时间信息失败。")
	}
	return path, nil
}
