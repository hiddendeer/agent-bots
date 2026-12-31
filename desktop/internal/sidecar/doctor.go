package sidecar

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"agent-bots-pi/desktop/internal/proc"
)

// DoctorEntry mirrors a single entry reported by `abp doctor --json`.
type DoctorEntry struct {
	ID              string            `json:"id"`
	Command         string            `json:"command,omitempty"`
	Path            string            `json:"path,omitempty"`
	Version         string            `json:"version,omitempty"`
	InPath          bool              `json:"inPath,omitempty"`
	Source          string            `json:"source,omitempty"`
	Available       bool              `json:"available"`
	Required        bool              `json:"required,omitempty"`
	Readonly        bool              `json:"readonly,omitempty"`
	Capabilities    []string          `json:"capabilities,omitempty"`
	Error           string            `json:"error,omitempty"`
	Fix             string            `json:"fix,omitempty"`
	MinVersion      string            `json:"minVersion,omitempty"`
	MeetsMinVersion *bool             `json:"meetsMinVersion,omitempty"`
	Status          string            `json:"status,omitempty"`
	Effective       string            `json:"effective,omitempty"`
	Scopes          map[string]string `json:"scopes,omitempty"`
	RegistryKey     string            `json:"registryKey,omitempty"`
}

// DoctorSummary mirrors `summary` in `abp doctor --json`.
type DoctorSummary struct {
	Ready           bool     `json:"ready"`
	RequiredMissing []string `json:"requiredMissing"`
	OptionalMissing []string `json:"optionalMissing"`
}

// DoctorPayload mirrors the JSON output of `abp doctor --json`.
type DoctorPayload struct {
	Code        int                    `json:"code"`
	OS          string                 `json:"os,omitempty"`
	Arch        string                 `json:"arch,omitempty"`
	Daemon      string                 `json:"daemon,omitempty"`
	Engines     []DoctorEntry          `json:"engines,omitempty"`
	Tools       []DoctorEntry          `json:"tools,omitempty"`
	Environment map[string]DoctorEntry `json:"environment,omitempty"`
	Missing     []string               `json:"missing,omitempty"`
	Summary     *DoctorSummary         `json:"summary,omitempty"`
	Guide       string                 `json:"guide,omitempty"`
}

// SummaryCard is a concise view model for the 6 headline checks.
type SummaryCard struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	Available bool   `json:"available"`
	Version   string `json:"version"`
	InPath    bool   `json:"inPath"`
	Required  bool   `json:"required"`
	Error     string `json:"error"`
	Fix       string `json:"fix"`
	Path      string `json:"path"`
}

// DoctorResult wraps the exact `abp doctor --json` payload with CLI provenance.
type DoctorResult struct {
	CLI          string         `json:"cli"`
	ExitCode     int            `json:"exitCode"`
	CheckedAt    string         `json:"checkedAt"`
	OK           bool           `json:"ok"`
	Doctor       *DoctorPayload `json:"doctor"`
	SummaryCards []SummaryCard  `json:"summaryCards"`
	Error        string         `json:"error"`
	Fix          string         `json:"fix"`
}

// ProbeResult wraps the result of a whitelisted readonly `abp run` probe.
type ProbeResult struct {
	CLI        string         `json:"cli"`
	Engine     string         `json:"engine"`
	Probe      string         `json:"probe"`
	Timeout    int            `json:"timeout"`
	ExitCode   int            `json:"exitCode"`
	DurationMs int64          `json:"durationMs"`
	OK         bool           `json:"ok"`
	Parsed     map[string]any `json:"result"`
	Stderr     string         `json:"stderr"`
	Fix        string         `json:"fix"`
}

// RuntimeStateFile is written atomically without any secrets so a reused
// backend can discover the desktop shell's loopback status URL and ABP_HOME.
type RuntimeStateFile struct {
	UpdatedAt      string `json:"updatedAt"`
	ShellURL       string `json:"shellUrl"`
	ShellPID       int    `json:"shellPid"`
	AbpHome        string `json:"abpHome"`
	WorkbenchPort  int    `json:"workbenchPort"`
	WorkbenchMode  string `json:"workbenchMode"`
	AbpDaemonMode  string `json:"abpDaemonMode"`
}

var allowedProbes = map[string]map[string]bool{
	"mock":      {"read": true, "init": true},
	"agy-acp":   {"init": true, "read": true},
	"codex-acp": {"init": true, "local-status": true},
}

// CacheDir returns the per-user cache directory for desktop shell logs and state.
func CacheDir() string {
	base, err := os.UserCacheDir()
	if err != nil || base == "" {
		base = os.TempDir()
	}
	return filepath.Join(base, "pi-workbench-desktop")
}

// ResolveAbpBinary locates the `abp` executable: explicit override > ABP_BIN > PATH.
func ResolveAbpBinary(override string) (string, error) {
	candidate := strings.TrimSpace(override)
	if candidate == "" {
		candidate = strings.TrimSpace(os.Getenv("ABP_BIN"))
	}
	if candidate != "" {
		info, err := os.Stat(candidate)
		if err != nil || info.IsDir() {
			return "", fmt.Errorf("abp override not found: %s", candidate)
		}
		return candidate, nil
	}
	lp, err := exec.LookPath("abp")
	if err != nil {
		return "", errors.New("abp not found in PATH")
	}
	return lp, nil
}

// BuildReadonlyProbeArgs validates and builds the exact `abp run` arguments for
// a whitelisted readonly probe.
func BuildReadonlyProbeArgs(engine, probe string, timeoutSec int) ([]string, int, error) {
	engine = strings.TrimSpace(engine)
	if engine == "" {
		engine = "mock"
	}
	probeSet, ok := allowedProbes[engine]
	if !ok {
		return nil, 0, fmt.Errorf("unsupported engine %q", engine)
	}
	probe = strings.TrimSpace(probe)
	if probe == "" {
		switch engine {
		case "mock":
			probe = "read"
		default:
			probe = "init"
		}
	}
	if !probeSet[probe] {
		return nil, 0, fmt.Errorf("unsupported probe %q for engine %q", probe, engine)
	}
	if timeoutSec <= 0 {
		timeoutSec = 30
	}
	if timeoutSec < 5 {
		timeoutSec = 5
	}
	if timeoutSec > 60 {
		timeoutSec = 60
	}
	args := []string{
		"run",
		"--engine", engine,
		"--probe", probe,
		"--mode", "readonly",
		"--cwd", os.TempDir(),
		"--timeout", fmt.Sprintf("%d", timeoutSec),
		"--json",
	}
	return args, timeoutSec, nil
}

// ParseDoctorJSON decodes `abp doctor --json` output and builds the 6 summary cards.
func ParseDoctorJSON(raw []byte) (*DoctorPayload, []SummaryCard, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, BuildSummaryCards(nil), errors.New("empty doctor output")
	}
	var payload DoctorPayload
	if err := json.Unmarshal(trimmed, &payload); err != nil {
		return nil, BuildSummaryCards(nil), err
	}
	return &payload, BuildSummaryCards(&payload), nil
}

// BuildSummaryCards extracts the 6 core runtime status cards from a DoctorPayload.
func BuildSummaryCards(d *DoctorPayload) []SummaryCard {
	find := func(items []DoctorEntry, id string) (DoctorEntry, bool) {
		for _, item := range items {
			if item.ID == id {
				return item, true
			}
		}
		return DoctorEntry{}, false
	}
	var engines, tools []DoctorEntry
	var env map[string]DoctorEntry
	if d != nil {
		engines = d.Engines
		tools = d.Tools
		env = d.Environment
	}
	type spec struct {
		id, label   string
		entry       DoctorEntry
		found       bool
		defaultReq  bool
		isWebView2  bool
	}
	goEntry, goOk := find(tools, "go")
	codexEntry, codexOk := find(engines, "codex-acp")
	agyEntry, agyOk := find(engines, "agy-acp")
	bunEntry, bunOk := env["bun"]
	nodeEntry, nodeOk := env["node"]
	wvEntry, wvOk := env["webview2"]

	specs := []spec{
		{"go", "Go", goEntry, goOk, true, false},
		{"codex-acp", "codex-acp", codexEntry, codexOk, true, false},
		{"agy-acp", "agy", agyEntry, agyOk, true, false},
		{"bun", "Bun", bunEntry, bunOk, false, false},
		{"node", "Node.js", nodeEntry, nodeOk, true, false},
		{"webview2", "WebView2", wvEntry, wvOk, false, true},
	}

	cards := make([]SummaryCard, 0, len(specs))
	for _, s := range specs {
		card := SummaryCard{
			ID:       s.id,
			Label:    s.label,
			Required: s.defaultReq,
			Error:    "not_reported",
		}
		if s.found {
			card.Available = s.entry.Available
			card.Version = s.entry.Version
			card.InPath = s.entry.InPath
			if s.isWebView2 && s.entry.Available {
				card.InPath = true
			}
			card.Required = s.entry.Required
			card.Error = s.entry.Error
			card.Fix = s.entry.Fix
			card.Path = s.entry.Path
		}
		cards = append(cards, card)
	}
	return cards
}

// RunDoctor executes `abp doctor --json` and returns the structured result.
func RunDoctor(ctx context.Context, abpOverride string) DoctorResult {
	res := DoctorResult{
		CLI:          "abp doctor --json",
		CheckedAt:    time.Now().UTC().Format(time.RFC3339),
		SummaryCards: BuildSummaryCards(nil),
	}
	bin, err := ResolveAbpBinary(abpOverride)
	if err != nil {
		res.ExitCode = 10
		res.Error = err.Error()
		res.Fix = "Build abp from spikes/acp-cli and add its directory to User PATH (or pass --abp-bin / set ABP_BIN), then run: abp doctor --json"
		return res
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, bin, "doctor", "--json")
	proc.HideConsole(cmd)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	runErr := cmd.Run()
	exitCode := 0
	if runErr != nil {
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else {
			exitCode = 10
		}
	}
	res.ExitCode = exitCode
	payload, cards, parseErr := ParseDoctorJSON(stdout.Bytes())
	res.SummaryCards = cards
	if parseErr == nil {
		res.Doctor = payload
		res.OK = exitCode == 0
		if !res.OK {
			res.Error = fmt.Sprintf("exit_%d", exitCode)
			res.Fix = "Inspect missing items above and follow each item's fix command, then re-run: abp doctor --json"
		}
		return res
	}
	res.Error = parseErr.Error()
	if s := strings.TrimSpace(stderr.String()); s != "" {
		res.Error = res.Error + ": " + s
	}
	res.Fix = "Verify abp is executable and up to date, then run: abp doctor --json"
	return res
}

// RunReadonlyProbe executes a whitelisted readonly `abp run` probe.
func RunReadonlyProbe(ctx context.Context, abpOverride, abpHome, engine, probe string, timeoutSec int) (ProbeResult, error) {
	args, clampedTimeout, err := BuildReadonlyProbeArgs(engine, probe, timeoutSec)
	if err != nil {
		return ProbeResult{}, err
	}
	cli := "abp " + strings.Join(args, " ")
	out := ProbeResult{
		CLI:     cli,
		Engine:  engine,
		Probe:   probe,
		Timeout: clampedTimeout,
	}
	if out.Engine == "" {
		out.Engine = "mock"
	}
	if out.Probe == "" {
		out.Probe = args[4]
	}
	bin, err := ResolveAbpBinary(abpOverride)
	if err != nil {
		out.ExitCode = 10
		out.Stderr = err.Error()
		out.Fix = "Ensure abp is on User PATH (or pass --abp-bin / set ABP_BIN), then run: abp doctor --json"
		return out, nil
	}
	cctx, cancel := context.WithTimeout(ctx, time.Duration(clampedTimeout+10)*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, bin, args...)
	proc.HideConsole(cmd)
	env := os.Environ()
	if strings.TrimSpace(abpHome) != "" {
		env = setEnv(env, "ABP_HOME", abpHome)
	}
	cmd.Env = env
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	started := time.Now()
	runErr := cmd.Run()
	out.DurationMs = time.Since(started).Milliseconds()
	if runErr != nil {
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) {
			out.ExitCode = exitErr.ExitCode()
		} else {
			out.ExitCode = 10
			out.Stderr = runErr.Error()
		}
	}
	if s := strings.TrimSpace(stderr.String()); s != "" {
		out.Stderr = s
	}
	trimmed := bytes.TrimSpace(stdout.Bytes())
	if len(trimmed) > 0 {
		var parsed map[string]any
		if json.Unmarshal(trimmed, &parsed) == nil {
			out.Parsed = parsed
		}
	}
	out.OK = out.ExitCode == 0
	if !out.OK {
		if out.ExitCode == 10 {
			out.Fix = "Ensure abp daemon is running with matching ABP_HOME and run: abp doctor --json"
		} else {
			out.Fix = "Inspect details and retry in CLI: " + cli
		}
	}
	return out, nil
}

// WriteRuntimeState atomically writes non-sensitive shell metadata to the cache dir.
func WriteRuntimeState(state RuntimeStateFile) error {
	dir := CacheDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	state.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	data, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	target := filepath.Join(dir, "runtime-state.json")
	tmp := target + fmt.Sprintf(".tmp-%d", os.Getpid())
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

func setEnv(env []string, key, value string) []string {
	prefix := key + "="
	out := make([]string, 0, len(env)+1)
	replaced := false
	for _, kv := range env {
		if strings.HasPrefix(kv, prefix) {
			if !replaced {
				out = append(out, prefix+value)
				replaced = true
			}
			continue
		}
		out = append(out, kv)
	}
	if !replaced {
		out = append(out, prefix+value)
	}
	return out
}
