package main

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestCompareSemver(t *testing.T) {
	cases := []struct {
		actual string
		min    string
		want   bool
	}{
		{"1.27.5", "1.27.3", true},
		{"1.27.3", "1.27.3", true},
		{"1.27.2", "1.27.3", false},
		{"1.26.9", "1.27.3", false},
		{"2.0.0", "1.27.3", true},
	}
	for _, tc := range cases {
		if got := compareSemver(tc.actual, tc.min); got != tc.want {
			t.Fatalf("compareSemver(%q, %q) = %v, want %v", tc.actual, tc.min, got, tc.want)
		}
	}
}

func TestProbeMissingOverrideDoesNotLeakNodeVersion(t *testing.T) {
	missingDir := t.TempDir()
	t.Setenv("SPIKE_CODEX_ACP", filepath.Join(missingDir, "missing-codex-acp.js"))
	t.Setenv("SPIKE_CODEX", filepath.Join(missingDir, "missing-codex.js"))

	for _, full := range []bool{false, true} {
		var buf bytes.Buffer
		code := inventory(&buf, full)
		if code != 10 {
			t.Fatalf("inventory(all=%v) code = %d, want 10; out=%s", full, code, buf.String())
		}
		var doc map[string]any
		if err := json.Unmarshal(buf.Bytes(), &doc); err != nil {
			t.Fatalf("inventory(all=%v) invalid json: %v; out=%s", full, err, buf.String())
		}
		if doc["code"] != float64(10) {
			t.Fatalf("json code = %v, want 10", doc["code"])
		}
		engines, ok := doc["engines"].([]any)
		if !ok || len(engines) == 0 {
			t.Fatalf("engines missing or empty: %v", doc["engines"])
		}
		foundCodexAcp := false
		for _, raw := range engines {
			item := raw.(map[string]any)
			if item["capabilities"] == nil {
				t.Fatalf("engine %v has null capabilities", item["id"])
			}
			if item["id"] == "codex-acp" {
				foundCodexAcp = true
				if item["available"] != false {
					t.Fatalf("codex-acp available = %v, want false", item["available"])
				}
				if item["version"] != "" {
					t.Fatalf("codex-acp version leaked: %q", item["version"])
				}
				if item["inPath"] != false {
					t.Fatalf("codex-acp inPath = %v, want false", item["inPath"])
				}
				if item["error"] != "file_not_found" {
					t.Fatalf("codex-acp error = %v, want file_not_found", item["error"])
				}
				if item["fix"] == "" {
					t.Fatalf("codex-acp fix command is empty")
				}
			}
		}
		if !foundCodexAcp {
			t.Fatalf("codex-acp entry not found in engines")
		}
		missing, ok := doc["missing"].([]any)
		if !ok || len(missing) == 0 {
			t.Fatalf("missing list empty for all=%v", full)
		}
		hasCodexAcpMissing := false
		for _, raw := range missing {
			m := raw.(map[string]any)
			if m["id"] == "codex-acp" {
				hasCodexAcpMissing = true
			}
		}
		if !hasCodexAcpMissing {
			t.Fatalf("missing list does not include codex-acp for all=%v: %v", full, missing)
		}
		if full {
			tools, ok := doc["tools"].([]any)
			if !ok {
				t.Fatalf("tools missing in doctor output")
			}
			foundCodex := false
			for _, raw := range tools {
				item := raw.(map[string]any)
				if item["capabilities"] == nil {
					t.Fatalf("tool %v has null capabilities", item["id"])
				}
				if item["id"] == "codex" {
					foundCodex = true
					if item["available"] != false || item["version"] != "" || item["error"] != "file_not_found" || item["fix"] == "" {
						t.Fatalf("unexpected codex item: %+v", item)
					}
				}
			}
			if !foundCodex {
				t.Fatalf("codex entry not found in tools")
			}
		}
	}
}

func TestProbeNotInPathReturnsFixCommands(t *testing.T) {
	emptyPath := t.TempDir()
	t.Setenv("PATH", emptyPath)
	t.Setenv("SPIKE_GO", "")
	t.Setenv("SPIKE_CODEX_ACP", "")
	t.Setenv("SPIKE_CODEX", "")
	t.Setenv("SPIKE_AGY", "")
	t.Setenv("SPIKE_NODE", "")

	item := probeTool("codex-acp", "codex-acp", "--version", "", true, false, capabilities("codex-acp"))
	if item["inPath"] != false {
		t.Fatalf("inPath = %v, want false", item["inPath"])
	}
	if item["available"] != false {
		t.Fatalf("available = %v, want false", item["available"])
	}
	if item["version"] != "" {
		t.Fatalf("version = %q, want empty", item["version"])
	}
	if item["error"] != "not_in_path" {
		t.Fatalf("error = %v, want not_in_path", item["error"])
	}
	if item["fix"] == "" {
		t.Fatalf("fix command is empty")
	}
}
