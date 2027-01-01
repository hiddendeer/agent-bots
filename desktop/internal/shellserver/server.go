package shellserver

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"sync"
	"time"

	"agent-bots-pi/desktop/internal/auth"
	"agent-bots-pi/desktop/internal/sidecar"
)

// Dependencies connects the shell loopback server to sidecar managers.
type Dependencies struct {
	Auth              *auth.Manager
	DoctorFn          func() sidecar.DoctorResult
	RefreshFn         func(ctx context.Context) sidecar.DoctorResult
	Workbench         *sidecar.WorkbenchManager
	WorkbenchStatusFn func() sidecar.WorkbenchStatus
	WorkbenchEntryFn  func(ctx context.Context) (string, error)
	AbpDaemon         *sidecar.AbpDaemonManager
	DesktopLog *sidecar.LogBuffer
	ProbeFn    func(ctx context.Context, engine, probe string, timeout int) (sidecar.ProbeResult, error)
	RestartFn  func(ctx context.Context, target string) error
	AppVersion string
	StartTime  time.Time
}

// Server serves local transition, recovery, and CLI-first diagnostics pages on 127.0.0.1:0.
type Server struct {
	deps   Dependencies
	ln     net.Listener
	http   *http.Server
	url    string
	mu     sync.Mutex
	closed bool
}

// Start binds an ephemeral loopback port and begins serving requests.
func Start(deps Dependencies) (*Server, error) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen shell server: %w", err)
	}
	s := &Server{
		deps: deps,
		ln:   ln,
		url:  fmt.Sprintf("http://127.0.0.1:%d", ln.Addr().(*net.TCPAddr).Port),
	}
	mux := http.NewServeMux()
	wrap := func(fn http.HandlerFunc) http.HandlerFunc {
		if deps.Auth != nil {
			return deps.Auth.WrapProtectedFunc(fn)
		}
		return fn
	}
	mux.HandleFunc("/", s.handleIndex)
	mux.HandleFunc("/diagnostics", s.handleDiagnostics)
	if deps.Auth != nil {
		mux.HandleFunc("/api/auth/bootstrap", deps.Auth.HandleBootstrap)
	}
	mux.HandleFunc("/api/shell/status", wrap(s.handleStatus))
	mux.HandleFunc("/api/shell/workbench-entry", wrap(s.handleWorkbenchEntry))
	mux.HandleFunc("/api/shell/doctor/refresh", wrap(s.handleDoctorRefresh))
	mux.HandleFunc("/api/shell/probe", wrap(s.handleProbe))
	mux.HandleFunc("/api/shell/restart", wrap(s.handleRestart))

	s.http = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 3 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      90 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	go func() {
		_ = s.http.Serve(ln)
	}()
	return s, nil
}

// URL returns the base loopback URL (without trailing slash).
func (s *Server) URL() string {
	return s.url
}

// Close gracefully shuts down the loopback server.
func (s *Server) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = s.http.Shutdown(ctx)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func (s *Server) currentWorkbenchStatus() sidecar.WorkbenchStatus {
	if s.deps.WorkbenchStatusFn != nil {
		return s.deps.WorkbenchStatusFn()
	}
	if s.deps.Workbench != nil {
		return s.deps.Workbench.Status()
	}
	return sidecar.WorkbenchStatus{State: "stopped", Mode: "none"}
}

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	wb := s.currentWorkbenchStatus()
	abp := s.deps.AbpDaemon.Status()
	doc := s.deps.DoctorFn()
	uptimeMs := time.Since(s.deps.StartTime).Milliseconds()
	wbCLI := wb.CLI
	if wbCLI == "" {
		wbCLI = "node src/mcp/server.ts"
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"version":   s.deps.AppVersion,
		"shellUrl":  s.url,
		"uptimeMs":  uptimeMs,
		"workbench": wb,
		"abpDaemon": abp,
		"doctor":    doc,
		"logs": map[string]any{
			"desktop":   s.deps.DesktopLog.Tail(40),
			"workbench": wb.LogTail,
			"abpDaemon": abp.LogTail,
		},
		"cliEquivalents": map[string]string{
			"doctor":    "abp doctor --json",
			"engines":   "abp engine list --json",
			"daemon":    "abp daemon",
			"workbench": wbCLI,
		},
	})
}

func (s *Server) handleWorkbenchEntry(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if s.deps.WorkbenchEntryFn != nil {
		entryURL, err := s.deps.WorkbenchEntryFn(r.Context())
		if err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{
				"ok":    false,
				"error": err.Error(),
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "url": entryURL})
		return
	}
	wb := s.currentWorkbenchStatus()
	if wb.State == "running" && wb.URL != "" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "url": wb.URL})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "url": "/?stay=1"})
}

func (s *Server) handleDoctorRefresh(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	doc := s.deps.RefreshFn(r.Context())
	writeJSON(w, http.StatusOK, doc)
}

func (s *Server) handleProbe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		Engine  string `json:"engine"`
		Probe   string `json:"probe"`
		Timeout int    `json:"timeout"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	res, err := s.deps.ProbeFn(r.Context(), req.Engine, req.Probe, req.Timeout)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleRestart(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		Target string `json:"target"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req)
	if req.Target == "" {
		req.Target = "all"
	}
	if err := s.deps.RestartFn(r.Context(), req.Target); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{
			"ok":    false,
			"error": err.Error(),
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "target": req.Target})
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(indexHTML))
}

func (s *Server) handleDiagnostics(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(diagnosticsHTML))
}

const commonCSS = `
:root {
  color-scheme: light;
  --bg: #f7f7f8;
  --card: #ffffff;
  --border: #e8e8ea;
  --text: #171717;
  --muted: #6f6f76;
  --ok-bg: #e7f7f1;
  --ok-fg: #0f7657;
  --warn-bg: #fef4e3;
  --warn-fg: #a15c07;
  --bad-bg: #fdecec;
  --bad-fg: #b42318;
  --accent: #1a73e8;
  --accent-hover: #1557b0;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding-top: var(--mygo-titlebar-height, 0px);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}
.titlebar-drag {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: var(--mygo-titlebar-height, 0px);
  background: var(--bg);
  --app-region: drag;
  -webkit-app-region: drag;
  z-index: 20;
}
.wrap { max-width: 1120px; margin: 0 auto; padding: 28px 24px 40px; }
header {
  display: flex; align-items: center; justify-content: space-between;
  gap: 16px; margin-bottom: 20px; flex-wrap: wrap;
}
.brand { display: flex; align-items: center; gap: 12px; }
.logo {
  width: 36px; height: 36px; border-radius: 10px;
  background: #eef1f5; color: #2d3748; font-weight: 700;
  border: 1px solid #d6dce5;
  display: grid; place-items: center; font-size: 16px;
}
h1 { margin: 0; font-size: 20px; font-weight: 650; }
.sub { color: var(--muted); font-size: 13px; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
button, a.btn {
  appearance: none; border: 0; background: #f1f3f4;
  color: #3c4043; border-radius: 999px; height: 42px; padding: 0 20px;
  font-size: 14px; font-weight: 500; cursor: pointer; text-decoration: none;
  display: inline-flex; align-items: center; gap: 6px;
}
button:hover, a.btn:hover { background: #e5e7eb; }
button.primary, a.btn.primary {
  background: var(--accent); color: #fff; font-weight: 600;
}
button.primary:hover, a.btn.primary:hover { background: var(--accent-hover); }
button:disabled { opacity: 0.55; cursor: wait; }
.grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
@media (max-width: 860px) { .grid, .grid-2 { grid-template-columns: 1fr; } }
.card {
  background: var(--card); border: 1px solid var(--border);
  border-radius: 12px; padding: 16px;
}
.card h2 { margin: 0 0 10px; font-size: 14px; font-weight: 650; }
.stat-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
.pill {
  font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
  white-space: nowrap;
}
.pill.ok { background: var(--ok-bg); color: var(--ok-fg); }
.pill.warn { background: var(--warn-bg); color: var(--warn-fg); }
.pill.bad { background: var(--bad-bg); color: var(--bad-fg); }
.mono {
  font-family: var(--mono); font-size: 12px; background: #f2f4f7;
  padding: 2px 6px; border-radius: 5px; word-break: break-all;
}
.kv { display: grid; grid-template-columns: 96px 1fr; gap: 4px 10px; font-size: 13px; }
.kv dt { color: var(--muted); }
.kv dd { margin: 0; word-break: break-all; }
pre.log {
  margin: 10px 0 0; padding: 10px 12px; border-radius: 8px;
  background: #11151d; color: #dbe2ee; font-family: var(--mono);
  font-size: 11.5px; max-height: 180px; overflow: auto; white-space: pre-wrap;
}
.section { margin-top: 18px; }
.probe-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.hint {
  margin-top: 8px; padding: 8px 10px; border-radius: 8px;
  background: var(--warn-bg); color: var(--warn-fg); font-size: 12px;
}
.empty { color: var(--muted); font-size: 13px; }
`

const indexHTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Guse</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 256 256'%3E%3Crect x='14.75' y='14.75' width='226.5' height='226.5' rx='51.25' fill='%23eef1f5' stroke='%23d6dce5' stroke-width='5.5'/%3E%3Cpath d='M178.43 88.60A64 64 0 1 0 191.50 120L129 120L129 142L166.54 142A41 41 0 1 1 160.31 102.76Z' fill='%232d3748'/%3E%3C/svg%3E" />
<style>` + commonCSS + `</style>
</head>
<body>
<div class="titlebar-drag" aria-hidden="true"></div>
<div class="wrap">
  <header>
    <div class="brand">
      <div class="logo">G</div>
      <div>
        <h1>Guse</h1>
        <div class="sub" id="subtitle">正在检测并启动本地工作台服务与 abp daemon…</div>
      </div>
    </div>
    <div class="actions">
      <a class="btn" href="/diagnostics">打开诊断页 (CLI)</a>
      <button class="primary" id="btnRetry">重试拉起服务</button>
    </div>
  </header>

  <div class="grid-2">
    <div class="card">
      <div class="stat-top"><h2>Guse 工作台服务</h2><span class="pill warn" id="wbPill">检测中</span></div>
      <dl class="kv" id="wbKv"></dl>
      <div id="wbFix"></div>
      <pre class="log" id="wbLog">等待日志…</pre>
    </div>
    <div class="card">
      <div class="stat-top"><h2>abp daemon 控制面</h2><span class="pill warn" id="abpPill">检测中</span></div>
      <dl class="kv" id="abpKv"></dl>
      <div id="abpFix"></div>
      <pre class="log" id="abpLog">等待日志…</pre>
    </div>
  </div>

  <div class="section card">
    <h2>核心环境状态（与 <span class="mono">abp doctor --json</span> 一致）</h2>
    <div class="grid" id="cards"><div class="empty">正在执行 abp doctor --json…</div></div>
  </div>
</div>
<script>
const stay = new URLSearchParams(location.search).get("stay") === "1";
function pillClass(state) {
  if (state === "running" || state === true) return "pill ok";
  if (state === "starting" || state === "idle") return "pill warn";
  return "pill bad";
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
}
function renderService(prefix, s) {
  const pill = document.getElementById(prefix + "Pill");
  pill.className = pillClass(s.state);
  pill.textContent = s.state + (s.mode && s.mode !== "none" ? " · " + s.mode : "");
  const rows = [
    ["地址/端口", s.url || (s.port ? "127.0.0.1:" + s.port : "-")],
    ["PID", s.pid || (s.mode === "reused" ? "外部复用" : "-")],
    ["重启次数", s.restarts ?? 0],
    ["等价 CLI", '<span class="mono">' + esc(s.cli) + "</span>"],
  ];
  if (s.lastError) rows.push(["最近错误", esc(s.lastError)]);
  document.getElementById(prefix + "Kv").innerHTML = rows.map(([k,v]) => "<dt>" + esc(k) + "</dt><dd>" + v + "</dd>").join("");
  document.getElementById(prefix + "Fix").innerHTML = s.fix ? '<div class="hint">修复命令：<span class="mono">' + esc(s.fix) + "</span></div>" : "";
  const tail = (s.logTail || []).join("\n");
  document.getElementById(prefix + "Log").textContent = tail || "暂无日志";
}
async function poll() {
  try {
    const resp = await fetch("/api/shell/status", { cache: "no-store" });
    const data = await resp.json();
    renderService("wb", data.workbench || {});
    renderService("abp", data.abpDaemon || {});
    const cards = (data.doctor && data.doctor.summaryCards) || [];
    document.getElementById("cards").innerHTML = cards.map(c =>
      '<div class="card"><div class="stat-top"><strong>' + esc(c.label) + '</strong><span class="' + pillClass(c.available) + '">' + (c.available ? "就绪" : (c.required ? "缺失" : "可选缺失")) + '</span></div>' +
      '<div class="sub">版本：' + esc(c.version || "-") + ' · PATH：' + (c.inPath ? "是" : "否") + '</div>' +
      (c.fix ? '<div class="hint"><span class="mono">' + esc(c.fix) + '</span></div>' : "") +
      '</div>'
    ).join("");
    if (data.workbench && data.workbench.state === "running") {
      document.getElementById("subtitle").textContent = "工作台已就绪：" + data.workbench.url;
      if (!stay) {
        location.replace(data.workbench.url);
        return;
      }
    } else if (data.workbench && (data.workbench.state === "failed" || data.workbench.state === "port_conflict" || data.workbench.state === "missing" || data.workbench.state === "crashed")) {
      document.getElementById("subtitle").textContent = "工作台服务未就绪，请查看下方状态与 CLI 修复命令。";
    }
  } catch (err) {
    document.getElementById("subtitle").textContent = "无法连接桌面壳本地状态服务：" + err;
  }
}
document.getElementById("btnRetry").onclick = async () => {
  document.getElementById("btnRetry").disabled = true;
  try {
    await fetch("/api/shell/restart", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: "all" }) });
  } finally {
    document.getElementById("btnRetry").disabled = false;
    poll();
  }
};
poll();
setInterval(poll, 1200);
</script>
</body>
</html>`

const diagnosticsHTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Guse · 诊断与 CLI 状态</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 256 256'%3E%3Crect x='14.75' y='14.75' width='226.5' height='226.5' rx='51.25' fill='%23eef1f5' stroke='%23d6dce5' stroke-width='5.5'/%3E%3Cpath d='M178.43 88.60A64 64 0 1 0 191.50 120L129 120L129 142L166.54 142A41 41 0 1 1 160.31 102.76Z' fill='%232d3748'/%3E%3C/svg%3E" />
<style>` + commonCSS + `</style>
</head>
<body>
<div class="titlebar-drag" aria-hidden="true"></div>
<div class="wrap">
  <header>
    <div class="brand">
      <div class="logo">G</div>
      <div>
        <h1>诊断与 CLI 控制面状态</h1>
        <div class="sub" id="sub">CLI-first：此页面每个操作均直接调用等价 abp 命令，无 UI 私有能力。</div>
      </div>
    </div>
    <div class="actions">
      <a class="btn primary" id="openWb" href="/">返回工作台</a>
      <button id="btnRefresh">刷新 Doctor (abp doctor --json)</button>
      <button id="btnRestart">重启托管服务</button>
    </div>
  </header>

  <section>
    <div class="grid" id="cards"><div class="empty">正在读取 abp doctor --json…</div></div>
  </section>

  <section class="section grid-2">
    <div class="card">
      <div class="stat-top"><h2>Guse 本地服务</h2><span class="pill warn" id="wbPill">检测中</span></div>
      <dl class="kv" id="wbKv"></dl>
      <div id="wbFix"></div>
      <pre class="log" id="wbLog">暂无日志</pre>
    </div>
    <div class="card">
      <div class="stat-top"><h2>abp daemon 进程</h2><span class="pill warn" id="abpPill">检测中</span></div>
      <dl class="kv" id="abpKv"></dl>
      <div id="abpFix"></div>
      <pre class="log" id="abpLog">暂无日志</pre>
    </div>
  </section>

  <section class="section card">
    <div class="stat-top"><h2>真实只读任务探针（<span class="mono">--mode readonly</span>）</h2><span class="pill ok">CLI-first</span></div>
    <div class="probe-row">
      <button data-engine="mock" data-probe="read">运行 mock / read</button>
      <button data-engine="agy-acp" data-probe="init">运行 agy-acp / init</button>
      <button data-engine="agy-acp" data-probe="read">运行 agy-acp / read（消耗额度）</button>
      <button data-engine="codex-acp" data-probe="init">运行 codex-acp / init</button>
      <button data-engine="codex-acp" data-probe="local-status">运行 codex-acp / local-status</button>
    </div>
    <div class="sub" id="probeCli">点击按钮执行对应 abp 只读探针，结果与 CLI JSON 完全一致。</div>
    <pre class="log" id="probeOut">尚未执行探针</pre>
  </section>

  <section class="section card">
    <div class="stat-top"><h2>桌面壳日志</h2><span class="sub" id="meta"></span></div>
    <pre class="log" id="desktopLog">暂无日志</pre>
  </section>
</div>
<script>
function pillClass(v) {
  if (v === "running" || v === true) return "pill ok";
  if (v === "starting" || v === "idle") return "pill warn";
  return "pill bad";
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
}
function renderService(prefix, s) {
  const pill = document.getElementById(prefix + "Pill");
  pill.className = pillClass(s.state);
  pill.textContent = s.state + (s.mode && s.mode !== "none" ? " · " + s.mode : "");
  const rows = [
    ["地址/端口", s.url || (s.port ? "127.0.0.1:" + s.port : "-")],
    ["PID", s.pid || (s.mode === "reused" ? "外部复用" : "-")],
    ["重启次数", s.restarts ?? 0],
    ["等价 CLI", '<span class="mono">' + esc(s.cli) + "</span>"],
  ];
  if (s.lastError) rows.push(["最近错误", esc(s.lastError)]);
  document.getElementById(prefix + "Kv").innerHTML = rows.map(([k,v]) => "<dt>" + esc(k) + "</dt><dd>" + v + "</dd>").join("");
  document.getElementById(prefix + "Fix").innerHTML = s.fix ? '<div class="hint">修复命令：<span class="mono">' + esc(s.fix) + "</span></div>" : "";
  document.getElementById(prefix + "Log").textContent = (s.logTail || []).join("\n") || "暂无日志";
}
function renderCards(doc) {
  const cards = (doc && doc.summaryCards) || [];
  document.getElementById("cards").innerHTML = cards.map(c =>
    '<div class="card">' +
      '<div class="stat-top"><strong>' + esc(c.label) + '</strong><span class="' + pillClass(c.available) + '">' + (c.available ? "已就绪" : (c.required ? "缺失" : "可选缺失")) + '</span></div>' +
      '<dl class="kv">' +
        '<dt>版本</dt><dd>' + esc(c.version || "-") + '</dd>' +
        '<dt>PATH</dt><dd>' + (c.inPath ? "已在 PATH" : "未在 PATH") + '</dd>' +
        '<dt>来源命令</dt><dd><span class="mono">' + esc(doc.cli || "abp doctor --json") + '</span></dd>' +
      '</dl>' +
      (c.fix ? '<div class="hint"><span class="mono">' + esc(c.fix) + '</span></div>' : "") +
    '</div>'
  ).join("");
}
async function load() {
  const resp = await fetch("/api/shell/status", { cache: "no-store" });
  const data = await resp.json();
  renderCards(data.doctor || {});
  renderService("wb", data.workbench || {});
  renderService("abp", data.abpDaemon || {});
  const openWb = document.getElementById("openWb");
  if (data.workbench && data.workbench.state === "running" && data.workbench.url) {
    openWb.href = data.workbench.url;
  } else {
    openWb.href = "/?stay=1";
  }
  document.getElementById("desktopLog").textContent = ((data.logs && data.logs.desktop) || []).join("\n") || "暂无日志";
  document.getElementById("meta").textContent = "版本 " + (data.version || "-") + " · 已运行 " + (data.uptimeMs || 0) + "ms · exitCode=" + ((data.doctor && data.doctor.exitCode) ?? "-");
}
document.getElementById("openWb").onclick = async (e) => {
  e.preventDefault();
  try {
    const resp = await fetch("/api/shell/workbench-entry", { method: "POST" });
    const out = await resp.json();
    if (resp.ok && out.url) {
      location.href = out.url;
      return;
    }
  } catch {}
  location.href = "/?stay=1";
};
document.getElementById("btnRefresh").onclick = async () => {
  const btn = document.getElementById("btnRefresh");
  btn.disabled = true;
  try {
    const resp = await fetch("/api/shell/doctor/refresh", { method: "POST" });
    renderCards(await resp.json());
  } finally {
    btn.disabled = false;
    load();
  }
};
document.getElementById("btnRestart").onclick = async () => {
  const btn = document.getElementById("btnRestart");
  btn.disabled = true;
  try {
    await fetch("/api/shell/restart", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: "all" }) });
  } finally {
    btn.disabled = false;
    load();
  }
};
for (const btn of document.querySelectorAll("[data-engine]")) {
  btn.onclick = async () => {
    btn.disabled = true;
    const engine = btn.getAttribute("data-engine");
    const probe = btn.getAttribute("data-probe");
    document.getElementById("probeCli").textContent = "正在执行 " + engine + " / " + probe + "（--mode readonly）…";
    try {
      const resp = await fetch("/api/shell/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ engine, probe, timeout: 35 }),
      });
      const out = await resp.json();
      document.getElementById("probeCli").textContent = "等价 CLI：" + (out.cli || "-") + " · exitCode=" + out.exitCode + " · " + (out.durationMs || 0) + "ms";
      document.getElementById("probeOut").textContent = JSON.stringify(out, null, 2);
    } finally {
      btn.disabled = false;
    }
  };
}
load();
setInterval(load, 2000);
</script>
</body>
</html>`
