package main

import "testing"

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
	if !opts.AutoHideMenuBar {
		t.Fatalf("expected AutoHideMenuBar=true")
	}
	if opts.BackgroundColor != "#f7f7f8" {
		t.Fatalf("expected BackgroundColor=#f7f7f8, got %q", opts.BackgroundColor)
	}
	if opts.Width != 1360 || opts.Height != 860 {
		t.Fatalf("expected 1360x860, got %dx%d", opts.Width, opts.Height)
	}
	if opts.URL != "http://127.0.0.1:8787/" {
		t.Fatalf("unexpected URL: %q", opts.URL)
	}
}
