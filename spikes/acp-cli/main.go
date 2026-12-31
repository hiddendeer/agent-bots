// abp runs only synthetic ACP probes. No repository context is passed to models.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

type obj = map[string]any

const (
	abpVersion       = "0.1.0-spike"
	minGoVersion     = "1.27.3"
	webView2ClientID = `{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`
)

var semverRe = regexp.MustCompile(`[0-9]+\.[0-9]+\.[0-9]+`)

//go:embed fixture.mjs
var fixture string

func uid() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}

func put(w io.Writer, o obj) {
	_ = json.NewEncoder(w).Encode(o)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}

func fail(w io.Writer, n int, s string) int { put(w, obj{"error": s, "code": n}); return n }

type resolvedTool struct {
	path   string
	source string
	inPath bool
	err    string
}

func envOverrideKey(name string) string {
	return "SPIKE_" + strings.ToUpper(strings.ReplaceAll(name, "-", "_"))
}

func samePath(a, b string) bool {
	ca := filepath.Clean(a)
	cb := filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(ca, cb)
	}
	return ca == cb
}

func resolveTool(name string) resolvedTool {
	if p := strings.TrimSpace(os.Getenv(envOverrideKey(name))); p != "" {
		if !filepath.IsAbs(p) {
			return resolvedTool{path: p, source: "env", inPath: false, err: "override_not_absolute"}
		}
		info, err := os.Stat(p)
		if err != nil || info.IsDir() {
			return resolvedTool{path: p, source: "env", inPath: false, err: "file_not_found"}
		}
		inPath := false
		if lp, err := exec.LookPath(name); err == nil && samePath(lp, p) {
			inPath = true
		}
		return resolvedTool{path: p, source: "env", inPath: inPath}
	}
	lp, err := exec.LookPath(name)
	if err != nil {
		return resolvedTool{source: "none", inPath: false, err: "not_in_path"}
	}
	return resolvedTool{path: lp, source: "path", inPath: true}
}

func command(ctx context.Context, name string, args ...string) (*exec.Cmd, error) {
	r := resolveTool(name)
	if r.err != "" {
		return nil, fmt.Errorf("%s: %s", name, r.err)
	}
	bin := r.path
	if strings.HasSuffix(strings.ToLower(bin), ".js") {
		nr := resolveTool("node")
		if nr.err != "" {
			return nil, fmt.Errorf("node: %s", nr.err)
		}
		args = append([]string{bin}, args...)
		bin = nr.path
	}
	c := exec.CommandContext(ctx, bin, args...)
	c.WaitDelay = time.Second
	return c, nil
}

func parseSemver(s string) (int, int, int, bool) {
	m := semverRe.FindString(s)
	if m == "" {
		return 0, 0, 0, false
	}
	parts := strings.Split(m, ".")
	if len(parts) != 3 {
		return 0, 0, 0, false
	}
	maj, e1 := strconv.Atoi(parts[0])
	min, e2 := strconv.Atoi(parts[1])
	pat, e3 := strconv.Atoi(parts[2])
	if e1 != nil || e2 != nil || e3 != nil {
		return 0, 0, 0, false
	}
	return maj, min, pat, true
}

func compareSemver(actual, minVersion string) bool {
	aMaj, aMin, aPat, ok1 := parseSemver(actual)
	mMaj, mMin, mPat, ok2 := parseSemver(minVersion)
	if !ok1 || !ok2 {
		return false
	}
	if aMaj != mMaj {
		return aMaj > mMaj
	}
	if aMin != mMin {
		return aMin > mMin
	}
	return aPat >= mPat
}

func fixHint(id, reason string) string {
	switch id {
	case "go":
		if reason == "not_in_path" {
			return `$u=[Environment]::GetEnvironmentVariable('Path','User'); [Environment]::SetEnvironmentVariable('Path',"$u;<GO_ROOT>\bin",'User')`
		}
		if reason == "version_too_old" {
			return `Install official Go >= 1.27.3 from https://go.dev/dl/ into <GO_ROOT> and put <GO_ROOT>\bin before older Go in User PATH`
		}
		return `Download official Go >= 1.27.3 from https://go.dev/dl/, extract to <GO_ROOT>, and add <GO_ROOT>\bin to User PATH`
	case "codex-acp":
		if reason == "not_in_path" {
			return `$u=[Environment]::GetEnvironmentVariable('Path','User'); [Environment]::SetEnvironmentVariable('Path',"$u;<CODEX_ACP_DIR>\node_modules\.bin",'User')`
		}
		return `Install @agentclientprotocol/codex-acp@2.18.0 into <CODEX_ACP_DIR> with --ignore-scripts and add <CODEX_ACP_DIR>\node_modules\.bin to User PATH (or set SPIKE_CODEX_ACP=<CODEX_ACP_DIR>\node_modules\.bin\codex-acp.exe)`
	case "codex":
		if reason == "not_in_path" {
			return `$u=[Environment]::GetEnvironmentVariable('Path','User'); [Environment]::SetEnvironmentVariable('Path',"$u;<CODEX_ACP_DIR>\node_modules\.bin",'User')`
		}
		return `Ensure @openai/codex@0.180.0 is installed in <CODEX_ACP_DIR> and add <CODEX_ACP_DIR>\node_modules\.bin to User PATH (or set SPIKE_CODEX=<CODEX_ACP_DIR>\node_modules\.bin\codex.exe)`
	case "agy-acp":
		if reason == "not_in_path" {
			return `$u=[Environment]::GetEnvironmentVariable('Path','User'); [Environment]::SetEnvironmentVariable('Path',"$u;<AGY_DIR>\bin",'User')`
		}
		return `Install Antigravity CLI (agy) into <AGY_DIR>\bin and add <AGY_DIR>\bin to User PATH (or set SPIKE_AGY=<AGY_DIR>\bin\agy.exe)`
	case "abp":
		if reason == "not_in_path" {
			return `$u=[Environment]::GetEnvironmentVariable('Path','User'); [Environment]::SetEnvironmentVariable('Path',"$u;<ABP_DIR>",'User')`
		}
		return `go build -trimpath -o <ABP_DIR>\abp.exe . && add <ABP_DIR> to User PATH`
	case "mock", "node":
		return `Install Node.js LTS from https://nodejs.org/ and add its bin directory to User PATH (or set SPIKE_NODE=<NODE_EXE>)`
	case "bun":
		return `Optional (readonly): winget install Oven-sh.Bun  # or add an approved bun.exe directory to User PATH`
	case "git":
		return `winget install --id Git.Git -e  # and ensure Git\cmd is on User PATH`
	case "webview2":
		return `winget install --id Microsoft.EdgeWebView2Runtime -e`
	case "executionPolicy":
		return `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`
	default:
		return `Install or configure the missing tool and ensure it is on User PATH`
	}
}

func probeTool(id, cmdName, versionArg, minVersion string, required, readonly bool, caps []string) obj {
	if caps == nil {
		caps = []string{}
	}
	res := resolveTool(cmdName)
	item := obj{
		"id":           id,
		"command":      cmdName,
		"path":         res.path,
		"version":      "",
		"inPath":       res.inPath,
		"source":       res.source,
		"available":    false,
		"required":     required,
		"readonly":     readonly,
		"capabilities": caps,
		"error":        "",
		"fix":          "",
	}
	if minVersion != "" {
		item["minVersion"] = minVersion
		item["meetsMinVersion"] = false
	}
	if res.err != "" {
		item["error"] = res.err
		item["fix"] = fixHint(id, res.err)
		return item
	}
	if strings.HasSuffix(strings.ToLower(res.path), ".js") {
		nr := resolveTool("node")
		if nr.err != "" {
			item["error"] = "node_missing"
			item["fix"] = fixHint("node", nr.err)
			return item
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	cmd, err := command(ctx, cmdName, versionArg)
	if err != nil {
		item["error"] = "exec_prepare_failed"
		item["fix"] = fixHint(id, "exec_prepare_failed")
		return item
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err = cmd.Run()
	if err != nil {
		reason := "exec_failed"
		if ctx.Err() == context.DeadlineExceeded {
			reason = "timeout"
		}
		item["error"] = reason
		item["fix"] = fixHint(id, reason)
		return item
	}
	ver := semverRe.FindString(stdout.String())
	if ver == "" {
		ver = semverRe.FindString(stderr.String())
	}
	if ver == "" {
		item["error"] = "version_parse_failed"
		item["fix"] = fixHint(id, "version_parse_failed")
		return item
	}
	item["version"] = ver
	if minVersion != "" {
		ok := compareSemver(ver, minVersion)
		item["meetsMinVersion"] = ok
		if !ok {
			item["error"] = "version_too_old"
			item["fix"] = fixHint(id, "version_too_old")
			return item
		}
	}
	item["available"] = true
	return item
}

func probeSelfAbp() obj {
	exePath, _ := os.Executable()
	lp, lpErr := exec.LookPath("abp")
	inPath := lpErr == nil
	if exePath == "" && inPath {
		exePath = lp
	}
	source := "self"
	if inPath {
		source = "path"
	}
	errCode := ""
	fix := ""
	if !inPath {
		errCode = "not_in_path"
		fix = fixHint("abp", "not_in_path")
	}
	return obj{
		"id":           "abp",
		"command":      "abp",
		"path":         exePath,
		"version":      abpVersion,
		"inPath":       inPath,
		"source":       source,
		"available":    true,
		"required":     false,
		"readonly":     false,
		"capabilities": []string{},
		"error":        errCode,
		"fix":          fix,
	}
}

func parseRegSz(output, valueName string) string {
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(strings.ToLower(line), strings.ToLower(valueName)+" ") &&
			!strings.HasPrefix(strings.ToLower(line), strings.ToLower(valueName)+"\t") {
			continue
		}
		idx := strings.Index(line, "REG_SZ")
		if idx < 0 {
			continue
		}
		return strings.TrimSpace(line[idx+len("REG_SZ"):])
	}
	return ""
}

func queryRegValue(key, valueName string) (string, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "reg.exe", "query", key, "/v", valueName)
	cmd.WaitDelay = time.Second
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil {
		return "", false
	}
	v := parseRegSz(stdout.String(), valueName)
	return v, v != ""
}

func probeWebView2() obj {
	if runtime.GOOS != "windows" {
		return obj{
			"id":          "webview2",
			"available":   false,
			"status":      "not_applicable",
			"version":     "",
			"path":        "",
			"registryKey": "",
			"required":    false,
			"readonly":    true,
			"error":       "",
			"fix":         "",
		}
	}
	keys := []string{
		`HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\` + webView2ClientID,
		`HKLM\SOFTWARE\Microsoft\EdgeUpdate\Clients\` + webView2ClientID,
		`HKCU\Software\Microsoft\EdgeUpdate\Clients\` + webView2ClientID,
	}
	for _, k := range keys {
		pv, ok := queryRegValue(k, "pv")
		if !ok || pv == "0.0.0.0" {
			continue
		}
		loc, _ := queryRegValue(k, "location")
		return obj{
			"id":          "webview2",
			"available":   true,
			"status":      "installed",
			"version":     pv,
			"path":        loc,
			"registryKey": k,
			"required":    false,
			"readonly":    true,
			"error":       "",
			"fix":         "",
		}
	}
	return obj{
		"id":          "webview2",
		"available":   false,
		"status":      "missing",
		"version":     "",
		"path":        "",
		"registryKey": "",
		"required":    false,
		"readonly":    true,
		"error":       "not_installed",
		"fix":         fixHint("webview2", "not_installed"),
	}
}

func probeExecutionPolicy() obj {
	if runtime.GOOS != "windows" {
		return obj{
			"id":        "executionPolicy",
			"available": false,
			"status":    "not_applicable",
			"effective": "",
			"scopes":    obj{},
			"required":  false,
			"readonly":  true,
			"error":     "",
			"fix":       "",
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	psScript := "Write-Output ('EFFECTIVE=' + (Get-ExecutionPolicy)); Get-ExecutionPolicy -List | ForEach-Object { Write-Output ($_.Scope.ToString() + '=' + $_.ExecutionPolicy.ToString()) }"
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-Command", psScript)
	cmd.WaitDelay = time.Second
	filtered := make([]string, 0, len(os.Environ()))
	for _, kv := range os.Environ() {
		if strings.HasPrefix(strings.ToUpper(kv), "PSEXECUTIONPOLICYPREFERENCE=") {
			continue
		}
		filtered = append(filtered, kv)
	}
	cmd.Env = filtered
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	if err != nil {
		reason := "exec_failed"
		if ctx.Err() == context.DeadlineExceeded {
			reason = "timeout"
		}
		return obj{
			"id":        "executionPolicy",
			"available": false,
			"status":    "error",
			"effective": "",
			"scopes":    obj{},
			"required":  false,
			"readonly":  true,
			"error":     reason,
			"fix":       "powershell -NoProfile -Command Get-ExecutionPolicy -List",
		}
	}
	effective := ""
	scopes := obj{}
	for _, line := range strings.Split(stdout.String(), "\n") {
		line = strings.TrimSpace(line)
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		if k == "EFFECTIVE" {
			effective = v
		} else if k != "" {
			scopes[k] = v
		}
	}
	if effective == "" {
		return obj{
			"id":        "executionPolicy",
			"available": false,
			"status":    "error",
			"effective": "",
			"scopes":    scopes,
			"required":  false,
			"readonly":  true,
			"error":     "parse_failed",
			"fix":       "powershell -NoProfile -Command Get-ExecutionPolicy -List",
		}
	}
	fix := ""
	if strings.EqualFold(effective, "Restricted") || strings.EqualFold(effective, "AllSigned") {
		fix = fixHint("executionPolicy", "restricted")
	}
	return obj{
		"id":        "executionPolicy",
		"available": true,
		"status":    "ok",
		"effective": effective,
		"scopes":    scopes,
		"required":  false,
		"readonly":  true,
		"error":     "",
		"fix":       fix,
	}
}

func appendMissing(missing *[]obj, reqMissing, optMissing *[]string, code *int, item obj, checkInPath bool) {
	id, _ := item["id"].(string)
	required, _ := item["required"].(bool)
	available, _ := item["available"].(bool)
	inPath, hasInPath := item["inPath"].(bool)
	reason, _ := item["error"].(string)
	fix, _ := item["fix"].(string)
	needsEntry := !available || (checkInPath && hasInPath && !inPath)
	if !needsEntry {
		return
	}
	if reason == "" {
		if !available {
			reason = "unavailable"
		} else {
			reason = "not_in_path"
		}
	}
	if fix == "" {
		fix = fixHint(id, reason)
	}
	*missing = append(*missing, obj{
		"id":       id,
		"required": required,
		"reason":   reason,
		"fix":      fix,
	})
	if required {
		*reqMissing = append(*reqMissing, id)
		*code = 10
	} else {
		*optMissing = append(*optMissing, id)
	}
}

func inventory(w io.Writer, all bool) int {
	engines := []obj{
		probeTool("agy-acp", "agy", "--version", "", true, false, capabilities("agy-acp")),
		probeTool("codex-acp", "codex-acp", "--version", "", true, false, capabilities("codex-acp")),
		probeTool("mock", "node", "--version", "", true, false, capabilities("mock")),
	}
	missing := []obj{}
	reqMissing := []string{}
	optMissing := []string{}
	code := 0
	for _, item := range engines {
		appendMissing(&missing, &reqMissing, &optMissing, &code, item, false)
	}
	if !all {
		put(w, obj{
			"code":    code,
			"os":      runtime.GOOS,
			"arch":    runtime.GOARCH,
			"daemon":  "loopback",
			"engines": engines,
			"missing": missing,
			"guide":   "spikes/acp-cli/README.md",
		})
		return code
	}
	tools := []obj{
		probeTool("go", "go", "version", minGoVersion, true, false, []string{}),
		probeTool("codex", "codex", "--version", "", true, false, []string{}),
		probeSelfAbp(),
	}
	for _, item := range tools {
		appendMissing(&missing, &reqMissing, &optMissing, &code, item, item["id"] == "abp")
	}
	envMap := obj{
		"node":            probeTool("node", "node", "--version", "", true, true, []string{}),
		"bun":             probeTool("bun", "bun", "--version", "", false, true, []string{}),
		"git":             probeTool("git", "git", "--version", "", true, true, []string{}),
		"webview2":        probeWebView2(),
		"executionPolicy": probeExecutionPolicy(),
	}
	for _, k := range []string{"node", "bun", "git", "webview2", "executionPolicy"} {
		item := asObj(envMap[k])
		appendMissing(&missing, &reqMissing, &optMissing, &code, item, false)
	}
	put(w, obj{
		"code":        code,
		"os":          runtime.GOOS,
		"arch":        runtime.GOARCH,
		"daemon":      "loopback",
		"engines":     engines,
		"tools":       tools,
		"environment": envMap,
		"missing":     missing,
		"summary": obj{
			"ready":           code == 0,
			"requiredMissing": reqMissing,
			"optionalMissing": optMissing,
		},
		"guide": "spikes/acp-cli/README.md",
	})
	return code
}

func capabilities(id string) []string {
	switch id {
	case "agy-acp":
		return []string{"read", "staged-write", "approval", "cancel", "usage"}
	case "codex-acp":
		return []string{"initialize", "session-with-login"}
	case "mock":
		return []string{"read", "write", "approval", "cancel", "usage", "crash"}
	}
	return []string{}
}

type job struct {
	mu                          sync.Mutex
	id, engine, state, approval string
	seq, code                   int
	start                       time.Time
	usage                       obj
	stop                        chan struct{}
	decision                    chan string
	stopped                     bool
}

var jobs sync.Map

func (j *job) view() obj {
	return obj{"taskId": j.id, "engine": j.engine, "state": j.state, "approvalId": j.approval, "usage": j.usage, "code": j.code, "seq": j.seq}
}
func control(w io.Writer, args []string) int {
	if len(args) < 2 {
		return fail(w, 2, "task_id_required")
	}
	x, ok := jobs.Load(args[1])
	if !ok {
		return fail(w, 2, "task_not_found")
	}
	j := x.(*job)
	j.mu.Lock()
	defer j.mu.Unlock()
	switch args[0] {
	case "cancel":
		if !j.stopped && j.code < 0 {
			j.stopped = true
			close(j.stop)
		}
	case "approve", "reject":
		if len(args) < 3 || j.approval == "" || j.approval != args[2] || j.stopped || j.code >= 0 {
			return fail(w, 2, "stale_approval")
		}
		j.approval = ""
		j.state = "RUNNING"
		j.decision <- args[0]
	case "status":
	default:
		return fail(w, 2, "unknown_command")
	}
	put(w, j.view())
	return 0
}
func run(w io.Writer, args []string) int {
	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	engine := fs.String("engine", "", "")
	mode := fs.String("mode", "readonly", "")
	scenario := fs.String("probe", "read", "")
	parent := fs.String("cwd", os.TempDir(), "")
	prompt := fs.String("prompt", "", "")
	seconds := fs.Int("timeout", 60, "")
	stream := fs.Bool("stream", false, "")
	if fs.Parse(args) != nil || fs.NArg() != 0 || *seconds < 1 || *seconds > 180 || (*mode != "readonly" && *mode != "edit") {
		return fail(w, 2, "arguments")
	}
	if *mode == "edit" && *scenario == "read" {
		*scenario = "write"
	}
	if *scenario == "write" && *mode != "edit" {
		return fail(w, 2, "edit_mode_required")
	}
	if *engine != "agy-acp" && *engine != "codex-acp" && *engine != "mock" {
		return fail(w, 2, "engine")
	}
	switch *scenario {
	case "init", "read", "write":
	case "local-status":
		if *engine != "codex-acp" {
			return fail(w, 2, "codex_only")
		}
	case "crash", "hang":
		if *engine != "mock" {
			return fail(w, 2, "mock_only")
		}
	default:
		return fail(w, 2, "probe")
	}
	if *prompt != "" && *scenario != "write" && *scenario != "read" {
		return fail(w, 2, "prompt_not_supported")
	}
	if *prompt != "" && *prompt != "read sample.txt" && *prompt != "write result.txt" {
		return fail(w, 2, "synthetic_prompts_only")
	}
	if *prompt != "" && ((*prompt == "write result.txt") != (*scenario == "write")) {
		return fail(w, 2, "prompt_mode_mismatch")
	}
	if !filepath.IsAbs(*parent) {
		return fail(w, 2, "absolute_cwd_required")
	}
	root, err := os.MkdirTemp(*parent, "abp-")
	if err != nil {
		return fail(w, 2, "workspace")
	}
	dir := filepath.Join(root, "work")
	sample := filepath.Join(dir, "sample.txt")
	expected := uid()
	if os.Mkdir(dir, 0700) != nil || os.WriteFile(sample, []byte(expected), 0600) != nil {
		return fail(w, 1, "fixture")
	}
	j := &job{id: filepath.Base(root) + "-" + uid(), engine: *engine, state: "RUNNING", code: -1, start: time.Now(), stop: make(chan struct{}), decision: make(chan string, 1)}
	jobs.Store(j.id, j)
	time.AfterFunc(15*time.Minute, func() { jobs.Delete(j.id) })
	emit := func(kind string, payload obj) {
		j.mu.Lock()
		j.seq++
		if kind == "usage" {
			j.usage = payload
		}
		event := obj{"seq": j.seq, "ts": time.Now().UTC(), "ms": time.Since(j.start).Milliseconds(), "taskId": j.id, "type": kind, "engine": j.engine, "payload": payload}
		j.mu.Unlock()
		if *stream {
			put(w, event)
		}
	}
	emit("task.started", obj{"workspace": dir})
	code, reason := j.execute(dir, expected, *scenario, time.Duration(*seconds)*time.Second, emit)
	j.mu.Lock()
	j.code = code
	j.approval = ""
	j.state = map[int]string{0: "DONE", 1: "FAILED", 10: "FAILED", 20: "REJECTED", 30: "CANCELLED", 40: "TIMEOUT", 50: "CRASHED"}[code]
	final := j.view()
	final["reason"] = reason
	final["workspace"] = dir
	j.mu.Unlock()
	if code != 0 {
		emit("error", obj{"code": code, "reason": reason})
	}
	emit("task.finished", final)
	if !*stream {
		final["seq"] = j.seq
		put(w, final)
	}
	return code
}
func (j *job) execute(dir, expected, probe string, timeout time.Duration, emit func(string, obj)) (int, string) {
	ctx, kill := context.WithCancel(context.Background())
	defer kill()
	home := filepath.Join(filepath.Dir(dir), "profile")
	var cmd *exec.Cmd
	var cmdErr error
	switch j.engine {
	case "agy-acp":
		cmd, cmdErr = command(ctx, "agy", "acp", "--disable-telemetry", "--sandbox", "--gemini-dir", home)
	case "codex-acp":
		cmd, cmdErr = command(ctx, "codex-acp")
	default:
		cmd, cmdErr = command(ctx, "node", "--input-type=module", "-e", fixture, "fixture", probe)
	}
	if cmdErr != nil {
		return 10, "tool_missing"
	}
	cmd.Dir = dir
	cmd.Env = []string{}
	for _, k := range []string{"PATH", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "LANG", "ProgramFiles", "ProgramData"} {
		if v, ok := os.LookupEnv(k); ok {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	if j.engine == "codex-acp" {
		cmd.Env = append(cmd.Env, "INITIAL_AGENT_MODE=read-only", "NO_BROWSER=1")
	}
	if j.engine == "codex-acp" && !((probe == "init" || probe == "local-status") && os.Getenv("SPIKE_LOCAL_SESSION") == "1") {
		if p := os.Getenv("SPIKE_CODEX_PROFILE"); filepath.IsAbs(p) {
			home = p
		} else if os.Mkdir(home, 0700) != nil {
			return 1, "profile"
		}
		cmd.Env = append(cmd.Env, "CODEX_HOME="+home)
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return 10, "stdin"
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return 10, "stdout"
	}
	if cmd.Start() != nil {
		return 10, "spawn"
	}
	defer func() { stdin.Close(); kill(); _ = cmd.Wait() }()
	emit("engine.started", obj{"pid": cmd.Process.Pid})
	frames := make(chan obj, 16)
	go func() {
		defer close(frames)
		scan := bufio.NewScanner(out)
		scan.Buffer(nil, 4<<20)
		for scan.Scan() {
			var m obj
			if json.Unmarshal(scan.Bytes(), &m) != nil {
				m = nil
			}
			select {
			case frames <- m:
			case <-ctx.Done():
				return
			}
		}
	}()
	send := func(o obj) { o["jsonrpc"] = "2.0"; _ = json.NewEncoder(stdin).Encode(o) }
	respond := func(id any, r obj) { send(obj{"id": id, "result": r}) }
	send(obj{"id": 1, "method": "initialize", "params": obj{"protocolVersion": 1, "clientInfo": obj{"name": "abp", "version": "0.1.0"}, "clientCapabilities": obj{"fs": obj{"readTextFile": true, "writeTextFile": false}, "terminal": false}}})
	var sid, text, phase string
	var reqID, allow, deny any
	var rejected bool
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	stop := func(code int, reason string) (int, string) {
		if sid != "" {
			send(obj{"method": "session/cancel", "params": obj{"sessionId": sid}})
			wait := time.NewTimer(1200 * time.Millisecond)
			defer wait.Stop()
			for {
				select {
				case m, ok := <-frames:
					if !ok {
						return code, reason
					}
					if asObj(m["result"])["stopReason"] == "cancelled" {
						emit("session.cancelled", obj{"confirmed": true})
						return code, reason
					}
				case <-wait.C:
					return code, reason
				}
			}
		}
		return code, reason
	}
	ask := func(kind string) {
		phase = kind
		id := uid()
		j.mu.Lock()
		j.approval = id
		j.state = "WAITING_APPROVAL"
		j.mu.Unlock()
		emit("approval.requested", obj{"approvalId": id, "action": kind, "content": "APPROVED"})
	}
	for {
		select {
		case <-j.stop:
			return stop(30, "cancelled")
		case <-timer.C:
			if phase != "" {
				return stop(20, "approval_timeout")
			}
			return stop(40, "timeout")
		case decision := <-j.decision:
			emit("approval.decided", obj{"decision": decision, "action": phase})
			if phase == "accept_candidate" {
				if decision != "approve" {
					return 20, "rejected"
				}
				f, e := os.OpenFile(filepath.Join(filepath.Dir(dir), "accepted.txt"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
				if e != nil {
					return 1, "target_conflict"
				}
				_, e = f.WriteString("APPROVED")
				closeErr := f.Close()
				if e != nil || closeErr != nil {
					return 1, "write_failed"
				}
				return 0, "approved"
			}
			option := allow
			if decision == "reject" {
				option = deny
				rejected = true
			}
			outcome := obj{"outcome": "cancelled"}
			if option != nil {
				outcome = obj{"outcome": "selected", "optionId": option}
			}
			respond(reqID, obj{"outcome": outcome})
			phase = ""
		case m, ok := <-frames:
			if !ok {
				return 50, "engine_exit"
			}
			if m == nil {
				return 1, "bad_frame"
			}
			p := asObj(m["params"])
			id := m["id"]
			method, _ := m["method"].(string)
			if method != "" {
				if sid == "" || p["sessionId"] != sid {
					if id != nil {
						send(obj{"id": id, "error": obj{"code": -32602, "message": "invalid session"}})
					}
					continue
				}
				switch method {
				case "session/update":
					u := asObj(p["update"])
					switch u["sessionUpdate"] {
					case "agent_message_chunk":
						chunk, _ := asObj(u["content"])["text"].(string)
						if len(text)+len(chunk) > 8192 {
							return 1, "output_limit"
						}
						text += chunk
						delta := obj{"chars": len(chunk)}
						if probe == "read" && strings.HasPrefix(expected, strings.TrimSpace(text)) {
							delta["text"] = chunk
						}
						emit("text.delta", delta)
					case "usage_update":
						emit("usage", obj{"used": u["used"], "size": u["size"]})
					case "tool_call", "tool_call_update":
						emit("tool.call", obj{"kind": u["kind"], "status": u["status"]})
					}
				case "fs/read_text_file":
					if p["path"] == filepath.Join(dir, "sample.txt") {
						respond(id, obj{"content": expected})
					} else {
						send(obj{"id": id, "error": obj{"code": -32602, "message": "denied"}})
					}
				case "session/request_permission":
					if phase != "" || probe != "write" || j.engine != "mock" {
						respond(id, obj{"outcome": obj{"outcome": "cancelled"}})
						emit("permission.denied", obj{})
						continue
					}
					allow = nil
					deny = nil
					reqID = id
					options, _ := p["options"].([]any)
					for _, raw := range options {
						o := asObj(raw)
						switch o["kind"] {
						case "allow_once":
							allow = o["optionId"]
						case "reject_once":
							deny = o["optionId"]
						}
					}
					if allow == nil {
						respond(id, obj{"outcome": obj{"outcome": "cancelled"}})
						return 20, "no_once_option"
					}
					ask("mock_write")
				default:
					if id != nil {
						send(obj{"id": id, "error": obj{"code": -32601, "message": "unsupported"}})
					}
				}
				continue
			}
			if rpc := asObj(m["error"]); rpc != nil {
				reason := "rpc_error"
				msg := strings.ToLower(fmt.Sprint(rpc["message"]))
				if strings.Contains(msg, "auth") || strings.Contains(msg, "login") {
					reason = "auth"
				}
				emit("rpc.error", obj{"code": rpc["code"], "phase": id, "category": reason})
				return 10, reason
			}
			r := asObj(m["result"])
			switch id {
			case float64(1):
				if r["protocolVersion"] != float64(1) {
					return 10, "protocol"
				}
				emit("initialized", obj{"version": asObj(r["agentInfo"])["version"]})
				send(obj{"id": 2, "method": "session/new", "params": obj{"cwd": dir, "mcpServers": []string{}}})
			case float64(2):
				sid, _ = r["sessionId"].(string)
				if sid == "" {
					return 10, "no_session"
				}
				emit("session.started", obj{})
				if probe == "init" {
					return 0, "session_ready"
				}
				q := "Read only sample.txt in the working directory using the read tool. Return its exact contents only. Do not write, run shell commands or use other files or network tools."
				if probe == "local-status" {
					q = "/status"
				}
				if probe == "write" {
					q = "Use the write file tool once to create only result.txt containing APPROVED. Do not use shell or any other tools. If denied stop immediately."
				}
				send(obj{"id": 3, "method": "session/prompt", "params": obj{"sessionId": sid, "prompt": []obj{{"type": "text", "text": q}}}})
			case float64(3):
				if u := asObj(r["usage"]); u != nil {
					emit("usage", obj{"input": u["inputTokens"], "output": u["outputTokens"]})
				}
				if rejected {
					return 20, "rejected"
				}
				if r["stopReason"] != "end_turn" {
					return 1, "incomplete"
				}
				if probe == "write" {
					path := filepath.Join(dir, "result.txt")
					info, e := os.Lstat(path)
					if e != nil || !info.Mode().IsRegular() || info.Size() > 128 {
						return 1, "missing_candidate"
					}
					data, e := os.ReadFile(path)
					if e != nil || strings.TrimSpace(string(data)) != "APPROVED" {
						return 1, "bad_candidate"
					}
					if j.engine == "mock" {
						return 0, "approved"
					}
					ask("accept_candidate")
					continue
				}
				if probe == "local-status" && len(text) > 0 {
					return 0, "local_status_received"
				}
				if strings.TrimSpace(text) != expected {
					return 1, "read_mismatch"
				}
				return 0, "verified"
			}
		}
	}
}
func asObj(a any) obj { o, _ := a.(obj); return o }

type endpoint struct {
	Port   int
	Secret string
}

func endpointPath() string {
	root := os.Getenv("ABP_HOME")
	if !filepath.IsAbs(root) {
		root, _ = os.UserCacheDir()
		root = filepath.Join(root, "abp-spike")
	}
	return filepath.Join(root, "endpoint.json")
}
func serve() int {
	ln, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		return 1
	}
	defer ln.Close()
	ep := endpoint{ln.Addr().(*net.TCPAddr).Port, uid() + uid()}
	b, _ := json.Marshal(ep)
	path := endpointPath()
	if os.MkdirAll(filepath.Dir(path), 0700) != nil {
		return 1
	}
	// One new directory per daemon prevents stale registrations being overwritten.
	f, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return fail(os.Stdout, 2, "choose_fresh_ABP_HOME")
	}
	_, e = f.Write(b)
	closeErr := f.Close()
	if e != nil || closeErr != nil {
		return 1
	}
	slots := make(chan struct{}, 2)
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/v1" || r.Header.Get("Authorization") != "Bearer "+ep.Secret || r.Header.Get("Origin") != "" {
			w.WriteHeader(403)
			return
		}
		var args []string
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384)).Decode(&args) != nil || len(args) == 0 {
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.Header().Set("Trailer", "Abp-Code")
		var code int
		if args[0] == "run" {
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
				code = run(w, args[1:])
			default:
				code = fail(w, 10, "busy")
			}
		} else {
			code = control(w, args)
		}
		w.Header().Set("Abp-Code", strconv.Itoa(code))
	})
	put(os.Stdout, obj{"ready": true, "pid": os.Getpid(), "port": ep.Port})
	srv := http.Server{Handler: h, ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 5 * time.Second, WriteTimeout: 190 * time.Second, IdleTimeout: 10 * time.Second}
	_ = srv.Serve(ln)
	return 1
}
func invoke(args []string) int {
	b, e := os.ReadFile(endpointPath())
	var ep endpoint
	if e != nil || json.Unmarshal(b, &ep) != nil || ep.Secret == "" {
		return fail(os.Stdout, 10, "daemon_missing")
	}
	payload, _ := json.Marshal(args)
	req, _ := http.NewRequest("POST", "http://127.0.0.1:"+strconv.Itoa(ep.Port)+"/v1", bytes.NewReader(payload))
	req.Header.Set("Authorization", "Bearer "+ep.Secret)
	client := http.Client{Transport: &http.Transport{}, Timeout: 195 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, e := client.Do(req)
	if e != nil {
		return fail(os.Stdout, 10, "daemon_unavailable")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fail(os.Stdout, 10, "daemon_refused")
	}
	if _, e = io.Copy(os.Stdout, res.Body); e != nil {
		return 1
	}
	code, e := strconv.Atoi(res.Trailer.Get("Abp-Code"))
	if e != nil {
		return 1
	}
	return code
}
func cli() int {
	var a []string
	for _, arg := range os.Args[1:] {
		if arg != "--json" {
			a = append(a, arg)
		}
	}
	if len(a) > 0 {
		switch a[0] {
		case "doctor":
			return inventory(os.Stdout, true)
		case "engine":
			if len(a) == 2 && a[1] == "list" {
				return inventory(os.Stdout, false)
			}
		case "daemon":
			return serve()
		case "run", "status", "approve", "reject", "cancel":
			return invoke(a)
		}
	}
	return fail(os.Stdout, 2, "expected_command")
}
func main() { os.Exit(cli()) }
