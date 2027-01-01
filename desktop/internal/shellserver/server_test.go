package shellserver

import (
	"strings"
	"testing"
)

func TestShellPagesIncludeFusedTitleBarDragRegion(t *testing.T) {
	pages := map[string]string{
		"index":       indexHTML,
		"diagnostics": diagnosticsHTML,
	}
	required := []string{
		`<div class="titlebar-drag" aria-hidden="true"></div>`,
		`--mygo-titlebar-height`,
		`--app-region: drag`,
		`<title>Guse`,
		`<link rel="icon"`,
		`class="logo">G<`,
	}
	for name, html := range pages {
		for _, want := range required {
			if !strings.Contains(html, want) {
				t.Errorf("%s HTML missing %q", name, want)
			}
		}
		if strings.Contains(html, "Pi 协作工作台") {
			t.Errorf("%s HTML still contains legacy brand %q", name, "Pi 协作工作台")
		}
	}
}
