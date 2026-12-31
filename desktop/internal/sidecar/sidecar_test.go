package sidecar

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLogBufferRingOrder(t *testing.T) {
	lb := NewLogBuffer("")
	defer lb.Close()
	for i := 0; i < maxRingLines+5; i++ {
		lb.Append("line")
	}
	tail := lb.Tail(500)
	if len(tail) != maxRingLines {
		t.Fatalf("expected %d lines, got %d", maxRingLines, len(tail))
	}
	last2 := lb.Tail(2)
	if len(last2) != 2 {
		t.Fatalf("expected 2 tail lines, got %d", len(last2))
	}
}

func TestBuildReadonlyProbeArgsWhitelist(t *testing.T) {
	args, timeout, err := BuildReadonlyProbeArgs("mock", "read", 2)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if timeout != 5 {
		t.Fatalf("expected timeout clamped to 5, got %d", timeout)
	}
	foundReadonly := false
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "--mode" && args[i+1] == "readonly" {
			foundReadonly = true
		}
	}
	if !foundReadonly {
		t.Fatalf("expected --mode readonly in args: %v", args)
	}

	if _, _, err := BuildReadonlyProbeArgs("mock", "write", 15); err == nil {
		t.Fatal("expected write probe to be rejected")
	}
	if _, _, err := BuildReadonlyProbeArgs("unknown", "read", 15); err == nil {
		t.Fatal("expected unknown engine to be rejected")
	}
	if _, clamped, err := BuildReadonlyProbeArgs("codex-acp", "local-status", 999); err != nil || clamped != 60 {
		t.Fatalf("expected codex-acp local-status clamped to 60, got clamped=%d err=%v", clamped, err)
	}
}

func TestParseDoctorJSONAndSummaryCards(t *testing.T) {
	sample := []byte(`{
		"code": 0,
		"os": "windows",
		"arch": "amd64",
		"engines": [
			{"id":"agy-acp","available":true,"version":"1.6.6","inPath":true,"required":true},
			{"id":"codex-acp","available":true,"version":"2.18.0","inPath":true,"required":true}
		],
		"tools": [
			{"id":"go","available":true,"version":"1.27.5","inPath":true,"required":true}
		],
		"environment": {
			"bun":{"id":"bun","available":true,"version":"1.5.0","inPath":true,"required":false},
			"node":{"id":"node","available":true,"version":"26.15.1","inPath":true,"required":true},
			"webview2":{"id":"webview2","available":true,"version":"159.0.4402.78","required":false}
		},
		"missing":[],
		"summary":{"ready":true,"requiredMissing":[],"optionalMissing":[]}
	}`)
	payload, cards, err := ParseDoctorJSON(sample)
	if err != nil {
		t.Fatalf("ParseDoctorJSON failed: %v", err)
	}
	if !payload.Summary.Ready || len(cards) != 6 {
		t.Fatalf("unexpected parsed doctor result: ready=%v cards=%d", payload.Summary.Ready, len(cards))
	}
	for _, c := range cards {
		if !c.Available {
			t.Fatalf("expected card %s available=true", c.ID)
		}
		if !c.InPath {
			t.Fatalf("expected card %s inPath=true", c.ID)
		}
	}
}

func TestDiscoverProjectRoot(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "src", "mcp"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "package.json"), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "src", "mcp", "server.ts"), []byte(""), 0o644); err != nil {
		t.Fatal(err)
	}
	got := DiscoverProjectRoot(root)
	if got != root {
		t.Fatalf("expected %s, got %s", root, got)
	}
}
