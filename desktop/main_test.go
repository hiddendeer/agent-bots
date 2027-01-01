package main

import (
	"bytes"
	"image/png"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestParseFlagsDefaultsAndValidation(t *testing.T) {
	opts := parseFlags(nil)
	if opts.port != 8787 {
		t.Fatalf("expected default port 8787, got %d", opts.port)
	}
	if opts.mode != "workbench" {
		t.Fatalf("expected default mode workbench, got %q", opts.mode)
	}

	opts = parseFlags([]string{"--mode", "unknown", "--screenshot-delay", "-50"})
	if opts.mode != "workbench" {
		t.Fatalf("expected invalid mode coerced to workbench, got %q", opts.mode)
	}
	if opts.screenshotDelay != 0 {
		t.Fatalf("expected negative delay clamped to 0, got %d", opts.screenshotDelay)
	}

	opts = parseFlags([]string{"--mode", "diagnostics", "--auto-exit", "--backend", "go-only", "--auth-mode", "compat"})
	if opts.mode != "diagnostics" || !opts.autoExit || opts.backend != "go-only" || opts.authMode != "compat" {
		t.Fatalf("unexpected parsed flags: %+v", opts)
	}
}

func TestMainWindowOptionsHidesNativeMenuBar(t *testing.T) {
	opts := mainWindowOptions("http://127.0.0.1:8787/")
	if opts.Title != "Guse" {
		t.Fatalf("expected Title=Guse, got %q", opts.Title)
	}
	if !opts.AutoHideMenuBar {
		t.Fatalf("expected AutoHideMenuBar=true")
	}
	if opts.TitleBarStyle != mygo.TitleBarHidden {
		t.Fatalf("expected TitleBarStyle=hidden, got %q", opts.TitleBarStyle)
	}
	if opts.TitleBarHeight != mainTitleBarHeight {
		t.Fatalf("expected TitleBarHeight=%d, got %d", mainTitleBarHeight, opts.TitleBarHeight)
	}
	if opts.Frameless {
		t.Fatalf("expected Frameless=false")
	}
	if opts.HideWindowButtons {
		t.Fatalf("expected HideWindowButtons=false")
	}
	if opts.BackgroundColor != "#ffffff" {
		t.Fatalf("expected BackgroundColor=#ffffff, got %q", opts.BackgroundColor)
	}
	if opts.Width != 1360 || opts.Height != 860 {
		t.Fatalf("expected 1360x860, got %dx%d", opts.Width, opts.Height)
	}
	if opts.MinWidth != 960 || opts.MinHeight != 640 {
		t.Fatalf("expected min 960x640, got %dx%d", opts.MinWidth, opts.MinHeight)
	}
	if opts.URL != "http://127.0.0.1:8787/" {
		t.Fatalf("unexpected URL: %q", opts.URL)
	}
}

func TestShouldAcceptPageTitle(t *testing.T) {
	if !shouldAcceptPageTitle("Guse") {
		t.Fatal("expected Guse to be accepted")
	}
	if !shouldAcceptPageTitle(" Guse · 任务中心 ") {
		t.Fatal("expected Guse prefixed title to be accepted")
	}
	for _, reject := range []string{"", "   ", "Pi 工作台", "Pi 协作工作台", "Other App"} {
		if shouldAcceptPageTitle(reject) {
			t.Fatalf("expected %q to be rejected", reject)
		}
	}
}

func TestEmbeddedAppIconAssets(t *testing.T) {
	cfg, err := png.DecodeConfig(bytes.NewReader(appIconPNG))
	if err != nil {
		t.Fatalf("decode embedded appIconPNG: %v", err)
	}
	if cfg.Width != 256 || cfg.Height != 256 {
		t.Fatalf("expected 256x256 PNG icon, got %dx%d", cfg.Width, cfg.Height)
	}
	svg := string(appIconSVG)
	if !strings.Contains(svg, "<svg") || !strings.Contains(svg, `viewBox="0 0 256 256"`) {
		t.Fatalf("embedded appIconSVG missing expected svg root/viewBox")
	}
}
