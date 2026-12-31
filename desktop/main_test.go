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

	opts = parseFlags([]string{"--mode", "diagnostics", "--auto-exit"})
	if opts.mode != "diagnostics" || !opts.autoExit {
		t.Fatalf("expected diagnostics+autoExit, got mode=%q autoExit=%v", opts.mode, opts.autoExit)
	}
}
