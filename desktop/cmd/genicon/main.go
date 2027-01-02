package main

import (
	"bytes"
	"encoding/binary"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
)

const (
	appDisplayName = "Guse"
	appIdentifier  = "local.guse.desktop"
	appVersion     = "0.2.0"
	appExeName     = "Guse.exe"
)

var windowsIconSizes = []int{16, 24, 32, 48, 64, 128, 256}

var (
	colorBg     = [3]float64{238, 241, 245} // #EEF1F5
	colorBorder = [3]float64{214, 220, 229} // #D6DCE5
	colorGlyph  = [3]float64{45, 55, 72}    // #2D3748
)

const (
	cx          = 128.0
	cy          = 128.0
	rectHalf    = 116.0
	rectRadius  = 54.0
	strokeWidth = 5.5
	outerR      = 64.0
	innerR      = 41.0
	gapCutAngle = -38.0 * math.Pi / 180.0
	barLeft     = 129.0
	barTop      = 120.0
	barBottom   = 142.0
)

func main() {
	dir := flag.String("dir", ".", "target desktop directory")
	fromICO := flag.Bool("from-ico", false, "reuse existing assets/guse-icon.ico frames to regenerate .syso resources")
	flag.Parse()

	assetsDir := filepath.Join(*dir, "assets")
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		fatalf("mkdir assets: %v", err)
	}

	var images [][]byte
	if *fromICO {
		var err error
		images, err = readICOFrames(filepath.Join(assetsDir, "guse-icon.ico"))
		if err != nil {
			fatalf("read ico frames: %v", err)
		}
		if len(images) != len(windowsIconSizes) {
			fatalf("expected %d ico frames, got %d", len(windowsIconSizes), len(images))
		}
	} else {
		svg := buildSVG()
		if err := os.WriteFile(filepath.Join(assetsDir, "guse-icon.svg"), []byte(svg), 0o644); err != nil {
			fatalf("write svg: %v", err)
		}

		images = make([][]byte, len(windowsIconSizes))
		for i, size := range windowsIconSizes {
			var buf bytes.Buffer
			if err := png.Encode(&buf, renderIcon(size)); err != nil {
				fatalf("encode %dpx png: %v", size, err)
			}
			images[i] = buf.Bytes()
		}

		// Largest frame is 256x256.
		if err := os.WriteFile(filepath.Join(assetsDir, "guse-icon.png"), images[len(images)-1], 0o644); err != nil {
			fatalf("write png: %v", err)
		}

		ico := buildICO(images)
		if err := os.WriteFile(filepath.Join(assetsDir, "guse-icon.ico"), ico, 0o644); err != nil {
			fatalf("write ico: %v", err)
		}
	}

	for _, arch := range []string{"amd64", "arm64"} {
		syso, err := buildWinResSyso(images, arch)
		if err != nil {
			fatalf("build syso %s: %v", arch, err)
		}
		out := filepath.Join(*dir, "guse_windows_"+arch+".syso")
		if err := os.WriteFile(out, syso, 0o644); err != nil {
			fatalf("write %s: %v", out, err)
		}
	}

	fmt.Printf("generated Guse icon assets and Windows .syso resources in %s\n", *dir)
}

func readICOFrames(path string) ([][]byte, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if len(raw) < 6 {
		return nil, fmt.Errorf("ico header too short")
	}
	count := int(binary.LittleEndian.Uint16(raw[4:6]))
	if len(raw) < 6+16*count {
		return nil, fmt.Errorf("ico directory truncated")
	}
	frames := make([][]byte, count)
	for i := 0; i < count; i++ {
		entry := raw[6+16*i : 6+16*(i+1)]
		size := int(binary.LittleEndian.Uint32(entry[8:12]))
		off := int(binary.LittleEndian.Uint32(entry[12:16]))
		if off < 0 || size < 0 || off+size > len(raw) {
			return nil, fmt.Errorf("ico frame %d out of bounds", i)
		}
		buf := make([]byte, size)
		copy(buf, raw[off:off+size])
		frames[i] = buf
	}
	return frames, nil
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}

func roundedRectSDF(u, v float64) float64 {
	qx := math.Abs(u-cx) - (rectHalf - rectRadius)
	qy := math.Abs(v-cy) - (rectHalf - rectRadius)
	ox := math.Max(qx, 0)
	oy := math.Max(qy, 0)
	return math.Hypot(ox, oy) + math.Min(math.Max(qx, qy), 0) - rectRadius
}

func inGlyphG(u, v float64) bool {
	dx := u - cx
	dy := v - cy
	dist := math.Hypot(dx, dy)

	if dist >= innerR && dist <= outerR {
		if !(dx > 0 && dy < (barTop-cy) && math.Atan2(dy, dx) > gapCutAngle) {
			return true
		}
	}
	if dist <= outerR && u >= barLeft && v >= barTop && v <= barBottom {
		return true
	}
	return false
}

// renderIcon uses 8x8 analytical supersampling for crisp edges across all icon sizes.
func renderIcon(size int) *image.NRGBA {
	const ss = 8
	dst := image.NewNRGBA(image.Rect(0, 0, size, size))
	scale := 256.0 / float64(size)
	invSamples := 1.0 / float64(ss*ss)

	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			var rSum, gSum, bSum, aSum float64
			for sy := 0; sy < ss; sy++ {
				v := (float64(y) + (float64(sy)+0.5)/float64(ss)) * scale
				for sx := 0; sx < ss; sx++ {
					u := (float64(x) + (float64(sx)+0.5)/float64(ss)) * scale
					d := roundedRectSDF(u, v)
					if d > 0 {
						continue
					}
					var c [3]float64
					if inGlyphG(u, v) {
						c = colorGlyph
					} else if d >= -strokeWidth {
						c = colorBorder
					} else {
						c = colorBg
					}
					rSum += c[0]
					gSum += c[1]
					bSum += c[2]
					aSum += 1.0
				}
			}
			if aSum == 0 {
				continue
			}
			dst.SetNRGBA(x, y, color.NRGBA{
				R: uint8(math.Round(rSum / aSum)),
				G: uint8(math.Round(gSum / aSum)),
				B: uint8(math.Round(bSum / aSum)),
				A: uint8(math.Round(aSum * invSamples * 255.0)),
			})
		}
	}
	return dst
}

func buildSVG() string {
	// Outer arc endpoint at -38 deg.
	ox1 := cx + outerR*math.Cos(gapCutAngle)
	oy1 := cy + outerR*math.Sin(gapCutAngle)
	// Outer arc intersection with bar top (v = 120).
	dyTop := barTop - cy
	ox2 := cx + math.Sqrt(outerR*outerR-dyTop*dyTop)
	oy2 := barTop
	// Inner arc intersection with bar bottom (v = 142).
	dyBot := barBottom - cy
	ix1 := cx + math.Sqrt(innerR*innerR-dyBot*dyBot)
	iy1 := barBottom
	// Inner arc endpoint at -38 deg.
	ix2 := cx + innerR*math.Cos(gapCutAngle)
	iy2 := cy + innerR*math.Sin(gapCutAngle)

	half := strokeWidth / 2
	rx := rectRadius - half
	rectXY := (cx - rectHalf) + half
	rectSize := rectHalf*2 - strokeWidth

	return fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <rect x="%.2f" y="%.2f" width="%.2f" height="%.2f" rx="%.2f" fill="#EEF1F5" stroke="#D6DCE5" stroke-width="%.1f"/>
  <path d="M %.2f %.2f A %.0f %.0f 0 1 0 %.2f %.2f L %.0f %.0f L %.0f %.0f L %.2f %.2f A %.0f %.0f 0 1 1 %.2f %.2f Z" fill="#2D3748"/>
</svg>
`,
		rectXY, rectXY, rectSize, rectSize, rx, strokeWidth,
		ox1, oy1, outerR, outerR, ox2, oy2,
		barLeft, barTop,
		barLeft, barBottom,
		ix1, iy1, innerR, innerR, ix2, iy2,
	)
}

func buildICO(images [][]byte) []byte {
	var out bytes.Buffer
	_ = binary.Write(&out, binary.LittleEndian, [3]uint16{0, 1, uint16(len(images))})
	offset := uint32(6 + 16*len(images))
	for i, s := range windowsIconSizes {
		dim := byte(s)
		if s >= 256 {
			dim = 0
		}
		out.Write([]byte{dim, dim, 0, 0})
		_ = binary.Write(&out, binary.LittleEndian, [2]uint16{1, 32})
		_ = binary.Write(&out, binary.LittleEndian, [2]uint32{uint32(len(images[i])), offset})
		offset += uint32(len(images[i]))
	}
	for _, img := range images {
		out.Write(img)
	}
	return out.Bytes()
}

// buildWinResSyso emits a COFF .rsrc object matching github.com/egoist/mygo/cmd/mygo/winres.go.
func buildWinResSyso(images [][]byte, goarch string) ([]byte, error) {
	arch, ok := map[string]struct{ machine, relocation uint16 }{
		"amd64": {0x8664, 0x0003}, // IMAGE_REL_AMD64_ADDR32NB
		"arm64": {0xAA64, 0x0002}, // IMAGE_REL_ARM64_ADDR32NB
	}[goarch]
	if !ok {
		return nil, fmt.Errorf("unsupported goarch %q", goarch)
	}

	const (
		rtIcon      = 3
		rtGroupIcon = 14
		rtVersion   = 16
		rtManifest  = 24
		langUS      = 0x0409
	)

	groupBuf := bytes.Buffer{}
	_ = binary.Write(&groupBuf, binary.LittleEndian, [3]uint16{0, 1, uint16(len(images))})
	iconMap := make(map[uint16][]byte, len(images))
	for i, img := range images {
		id := uint16(i + 1)
		iconMap[id] = img
		dim := byte(windowsIconSizes[i])
		if windowsIconSizes[i] >= 256 {
			dim = 0
		}
		groupBuf.Write([]byte{dim, dim, 0, 0})
		_ = binary.Write(&groupBuf, binary.LittleEndian, [2]uint16{1, 32})
		_ = binary.Write(&groupBuf, binary.LittleEndian, uint32(len(img)))
		_ = binary.Write(&groupBuf, binary.LittleEndian, id)
	}

	res := map[uint16]map[uint16][]byte{
		rtIcon:      iconMap,
		rtGroupIcon: {1: groupBuf.Bytes()},
		rtVersion:   {1: versionInfo(langUS)},
		rtManifest:  {1: []byte(windowsManifest())},
	}

	types := sortedKeys(res)
	dirSize := func(n int) int { return 16 + 8*n }
	size := dirSize(len(types))
	for _, t := range types {
		size += dirSize(len(res[t])) + len(res[t])*dirSize(1)
	}
	entriesAt := size
	count := 0
	for _, t := range types {
		count += len(res[t])
	}
	dataAt := entriesAt + 16*count

	raw := make([]byte, dataAt)
	le := binary.LittleEndian
	dir := func(at, n int) {
		le.PutUint16(raw[at+14:], uint16(n))
	}
	var relocs []uint32
	var data bytes.Buffer
	dir(0, len(types))
	next := dirSize(len(types))
	entry := entriesAt
	for i, t := range types {
		le.PutUint32(raw[16+8*i:], uint32(t))
		le.PutUint32(raw[16+8*i+4:], uint32(next)|0x80000000)
		ids := sortedKeys(res[t])
		idDir := next
		dir(idDir, len(ids))
		next += dirSize(len(ids))
		for j, id := range ids {
			le.PutUint32(raw[idDir+16+8*j:], uint32(id))
			le.PutUint32(raw[idDir+16+8*j+4:], uint32(next)|0x80000000)
			dir(next, 1)
			le.PutUint32(raw[next+16:], uint32(langUS))
			le.PutUint32(raw[next+20:], uint32(entry))
			next += dirSize(1)

			for data.Len()%8 != 0 {
				data.WriteByte(0)
			}
			le.PutUint32(raw[entry:], uint32(dataAt+data.Len()))
			le.PutUint32(raw[entry+4:], uint32(len(res[t][id])))
			relocs = append(relocs, uint32(entry))
			entry += 16
			data.Write(res[t][id])
		}
	}
	raw = append(raw, data.Bytes()...)
	for len(raw)%4 != 0 {
		raw = append(raw, 0)
	}

	var out bytes.Buffer
	const headerSize, sectionHeaderSize = 20, 40
	rawAt := headerSize + sectionHeaderSize
	relocAt := rawAt + len(raw)
	symbolsAt := relocAt + 10*len(relocs)
	_ = binary.Write(&out, le, struct {
		Machine, Sections                   uint16
		Time, Symbols, SymbolCount          uint32
		OptionalHeaderSize, Characteristics uint16
	}{arch.machine, 1, 0, uint32(symbolsAt), 1, 0, 0})
	_ = binary.Write(&out, le, struct {
		Name                                        [8]byte
		VirtualSize, VirtualAddress, RawSize, RawAt uint32
		RelocAt, LineNumbersAt                      uint32
		Relocs, LineNumbers                         uint16
		Characteristics                             uint32
	}{[8]byte{'.', 'r', 's', 'r', 'c'}, 0, 0, uint32(len(raw)), uint32(rawAt), uint32(relocAt), 0, uint16(len(relocs)), 0, 0x40000040})
	out.Write(raw)
	for _, r := range relocs {
		_ = binary.Write(&out, le, r)
		_ = binary.Write(&out, le, uint32(0))
		_ = binary.Write(&out, le, arch.relocation)
	}
	out.Write([]byte{'.', 'r', 's', 'r', 'c', 0, 0, 0})
	_ = binary.Write(&out, le, uint32(0))
	_ = binary.Write(&out, le, uint16(1))
	_ = binary.Write(&out, le, uint16(0))
	out.Write([]byte{3, 0})
	_ = binary.Write(&out, le, uint32(4))
	return out.Bytes(), nil
}

func sortedKeys[V any](m map[uint16]V) []uint16 {
	keys := make([]uint16, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

func parseVersion4(v string) [4]uint16 {
	var out [4]uint16
	v, _, _ = strings.Cut(v, "-")
	for i, part := range strings.SplitN(v, ".", 4) {
		n, _ := strconv.Atoi(part)
		out[i] = uint16(n)
	}
	return out
}

func windowsManifest() string {
	v := parseVersion4(appVersion)
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity type="win32" name="%s" version="%d.%d.%d.%d" processorArchitecture="*"/>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
      <activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>
    </windowsSettings>
  </application>
</assembly>
`, appIdentifier, v[0], v[1], v[2], v[3])
}

func versionInfo(langID uint16) []byte {
	v := parseVersion4(appVersion)
	fixed := make([]byte, 52)
	le := binary.LittleEndian
	le.PutUint32(fixed[0:], 0xFEEF04BD)
	le.PutUint32(fixed[4:], 0x00010000)
	le.PutUint32(fixed[8:], uint32(v[0])<<16|uint32(v[1]))
	le.PutUint32(fixed[12:], uint32(v[2])<<16|uint32(v[3]))
	copy(fixed[16:24], fixed[8:16])
	le.PutUint32(fixed[24:], 0x3F)
	le.PutUint32(fixed[32:], 0x00040004)
	le.PutUint32(fixed[36:], 1)

	var table []verNode
	for _, kv := range [][2]string{
		{"CompanyName", appDisplayName},
		{"FileDescription", appDisplayName},
		{"FileVersion", appVersion},
		{"InternalName", appExeName},
		{"OriginalFilename", appExeName},
		{"ProductName", appDisplayName},
		{"ProductVersion", appVersion},
		{"MyGoIdentifier", appIdentifier},
	} {
		text := utf16.Encode([]rune(kv[1] + "\x00"))
		val := make([]byte, 2*len(text))
		for i, u := range text {
			le.PutUint16(val[2*i:], u)
		}
		table = append(table, verNode{key: kv[0], text: true, value: val, valueLen: len(text)})
	}
	langTable := verNode{key: fmt.Sprintf("%04x%04x", langID, 1200), text: true, children: table}
	translation := []byte{byte(langID), byte(langID >> 8), 0xB0, 0x04}
	root := verNode{key: "VS_VERSION_INFO", value: fixed, valueLen: len(fixed), children: []verNode{
		{key: "StringFileInfo", text: true, children: []verNode{langTable}},
		{key: "VarFileInfo", text: true, children: []verNode{{key: "Translation", value: translation, valueLen: len(translation)}}},
	}}
	return root.encode()
}

type verNode struct {
	key      string
	text     bool
	value    []byte
	valueLen int
	children []verNode
}

func (n verNode) encode() []byte {
	b := make([]byte, 6)
	for _, u := range utf16.Encode([]rune(n.key + "\x00")) {
		b = binary.LittleEndian.AppendUint16(b, u)
	}
	pad := func() {
		for len(b)%4 != 0 {
			b = append(b, 0)
		}
	}
	pad()
	b = append(b, n.value...)
	for _, child := range n.children {
		pad()
		b = append(b, child.encode()...)
	}
	binary.LittleEndian.PutUint16(b[0:], uint16(len(b)))
	binary.LittleEndian.PutUint16(b[2:], uint16(n.valueLen))
	if n.text {
		binary.LittleEndian.PutUint16(b[4:], 1)
	}
	return b
}
