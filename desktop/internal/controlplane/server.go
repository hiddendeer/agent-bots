package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"agent-bots-pi/desktop/internal/auth"
	"agent-bots-pi/desktop/internal/sidecar"
	"agent-bots-pi/desktop/internal/taskstore"
)

// BackendMode selects how the Go control plane handles unmigrated write/LLM/MCP routes.
type BackendMode string

const (
	BackendGoHybrid BackendMode = "go-hybrid"
	BackendGoOnly   BackendMode = "go-only"
	BackendNode     BackendMode = "node"
)

const (
	ServiceIDGoDaemon       = "agent-bots-pi-go-daemon"
	CodeNodeBackendDisabled = "NODE_BACKEND_DISABLED"
)

var projectOpenRe = regexp.MustCompile(`^/api/projects/([a-zA-Z0-9_-]+)/open-folder$`)

var distAssetRe = regexp.MustCompile(`^/(?:assets|avatars)/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?\.(js|css|webp|png|jpg|jpeg|svg|ico)$`)

func contentTypeForExt(ext string) string {
	switch ext {
	case "js":
		return "application/javascript; charset=utf-8"
	case "css":
		return "text/css; charset=utf-8"
	case "webp":
		return "image/webp"
	case "png":
		return "image/png"
	case "jpg", "jpeg":
		return "image/jpeg"
	case "svg":
		return "image/svg+xml"
	case "ico":
		return "image/x-icon"
	default:
		return ""
	}
}

// ParseBackendMode validates backend mode strings.
func ParseBackendMode(raw string) (BackendMode, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "go-hybrid":
		return BackendGoHybrid, nil
	case "go-only":
		return BackendGoOnly, nil
	case "node":
		return BackendNode, nil
	default:
		return "", fmt.Errorf("invalid backend mode %q (expected go-hybrid, go-only, or node)", raw)
	}
}

// Config configures the unified Go control plane server.
type Config struct {
	BindHost        string
	Port            int
	BackendMode     BackendMode
	ProjectRoot     string
	AbpOverride     string
	ShellURL        string
	NodeIdleTimeout time.Duration
	Auth            *auth.Manager
	TaskStore       *taskstore.Store
	AbpDaemon       *sidecar.AbpDaemonManager
	Logs            *sidecar.LogBuffer
	Recovery        taskstore.RecoveryReport
}

// Server serves the React workbench, unified auth, native /api/abp/*, durable task
// recovery queries, read-only .runtime/ snapshots, and optional lazy Node proxying.
type Server struct {
	cfg        Config
	reader     *RuntimeReader
	nodeProxy  *LazyNodeProxy
	ln         net.Listener
	httpSrv    *http.Server
	url        string
	mu         sync.Mutex
	closed     bool
	sseMu      sync.Mutex
	nodeWakeCh chan struct{}
}

// Start binds the control plane listener and starts serving immediately.
func Start(cfg Config) (*Server, error) {
	if cfg.BindHost == "" {
		cfg.BindHost = "127.0.0.1"
	}
	if cfg.BackendMode == "" {
		cfg.BackendMode = BackendGoHybrid
	}
	if cfg.Auth == nil {
		return nil, errors.New("auth manager is required")
	}
	if cfg.TaskStore == nil {
		return nil, errors.New("taskstore is required")
	}
	if cfg.Logs == nil {
		cfg.Logs = sidecar.NewLogBuffer("")
	}

	addr := net.JoinHostPort(cfg.BindHost, fmt.Sprintf("%d", cfg.Port))
	ln, err := net.Listen("tcp4", addr)
	if err != nil {
		return nil, fmt.Errorf("listen controlplane %s: %w", addr, err)
	}
	boundPort := ln.Addr().(*net.TCPAddr).Port
	cfg.Port = boundPort
	cfg.Auth.UpdatePort(boundPort)

	displayHost := cfg.BindHost
	if displayHost == "0.0.0.0" {
		displayHost = "127.0.0.1"
	}
	baseURL := fmt.Sprintf("http://%s:%d", displayHost, boundPort)

	s := &Server{
		cfg:        cfg,
		reader:     NewRuntimeReader(cfg.ProjectRoot),
		ln:         ln,
		url:        baseURL,
		nodeWakeCh: make(chan struct{}),
	}
	if cfg.BackendMode == BackendGoHybrid {
		s.nodeProxy = NewLazyNodeProxy(cfg.ProjectRoot, cfg.NodeIdleTimeout, func() map[string]string {
			env := map[string]string{
				"DESKTOP_SHELL_URL": cfg.ShellURL,
				"ABP_BIN":           cfg.AbpOverride,
			}
			if cfg.AbpDaemon != nil {
				env["ABP_HOME"] = cfg.AbpDaemon.ActiveHome()
			}
			return env
		}, cfg.Logs)
		// Notify any open read-only SSE streams to reconnect onto live Node SSE (BUG-S1-01).
		s.nodeProxy.SetOnStarted(s.notifyNodeStarted)
		s.nodeProxy.StartReaper()
	}

	s.httpSrv = &http.Server{
		Handler:           s.buildHandler(),
		ReadHeaderTimeout: 3 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      0, // Streaming SSE / AG-UI must not be cut at 120s (BUG-S1-01).
		IdleTimeout:       60 * time.Second,
	}
	go func() {
		_ = s.httpSrv.Serve(ln)
	}()
	return s, nil
}

// URL returns the base loopback URL (without trailing slash).
func (s *Server) URL() string { return s.url }

// Port returns the bound TCP port.
func (s *Server) Port() int { return s.cfg.Port }

// NodeProxy returns the lazy Node proxy (nil in go-only mode).
func (s *Server) NodeProxy() *LazyNodeProxy { return s.nodeProxy }

// Close gracefully shuts down HTTP serving and terminates any lazy Node upstream.
func (s *Server) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	s.mu.Unlock()
	if s.nodeProxy != nil {
		s.nodeProxy.Stop()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = s.httpSrv.Shutdown(ctx)
}

func (s *Server) buildHandler() http.Handler {
	protected := s.cfg.Auth.WrapProtected(http.HandlerFunc(s.handleProtected))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if path == "/health" && r.Method == http.MethodGet {
			s.handleHealth(w)
			return
		}
		if path == "/api/auth/bootstrap" {
			s.cfg.Auth.HandleBootstrap(w, r)
			return
		}
		if strings.HasPrefix(path, "/api/") || path == "/mcp" {
			protected.ServeHTTP(w, r)
			return
		}
		if s.serveStatic(w, r, path) {
			return
		}
		writeJSON(w, http.StatusNotFound, map[string]any{
			"error":     "Not Found",
			"endpoints": []string{"/", "/health", "/api/auth/status", "/api/abp/doctor", "/api/abp/tasks", "/api/overview"},
		})
	})
}

func (s *Server) handleHealth(w http.ResponseWriter) {
	var nodeStatus any
	if s.nodeProxy != nil {
		nodeStatus = s.nodeProxy.Status()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"service":       ServiceIDGoDaemon,
		"staticAvatars": true,
		"backendMode":   string(s.cfg.BackendMode),
		"authMode":      string(s.cfg.Auth.Mode()),
		"nodeUpstream":  nodeStatus,
		"recovery":      s.cfg.Recovery,
	})
}

func (s *Server) handleProtected(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	method := r.Method

	open := projectOpenRe.FindStringSubmatch(path)
	if method == http.MethodPost && (path == "/api/projects/pick-folder" || open != nil) {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil || !auth.IsLoopbackHost(host) || !auth.IsLoopbackHost(s.cfg.BindHost) ||
			s.cfg.Auth.Mode() != auth.ModeStrict || s.cfg.BackendMode != BackendGoHybrid ||
			r.Header.Get("X-Guse-Desktop") != "webview" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "仅限已鉴权的本地桌面端操作目录"})
			return
		}
		if open != nil {
			// Only accept an association ID. Never pass a client-supplied path to the shell.
			dir, err := s.reader.projectDirectory(open[1])
			if err != nil {
				writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			} else if err := openFolder(dir); err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "无法打开项目目录，请检查目录权限"})
			} else {
				writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
			}
			return
		}
		dir, err := pickFolder()
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		} else {
			writeJSON(w, http.StatusOK, map[string]string{"rootPath": dir})
		}
		return
	}
	if path == "/api/auth/status" && method == http.MethodGet {
		writeJSON(w, http.StatusOK, map[string]any{
			"auth":        s.cfg.Auth.Status(),
			"backendMode": string(s.cfg.BackendMode),
			"cli":         "abpd auth status --json",
		})
		return
	}
	if path == "/api/auth/ticket" && method == http.MethodPost {
		s.cfg.Auth.HandleIssueTicket(w, r)
		return
	}

	// Native Go CLI-first /api/abp/* endpoints (zero Node dependency).
	if path == "/api/abp/doctor" && method == http.MethodGet {
		writeJSON(w, http.StatusOK, sidecar.RunDoctor(r.Context(), s.cfg.AbpOverride))
		return
	}
	if path == "/api/abp/engines" && method == http.MethodGet {
		res := sidecar.RunEngineList(r.Context(), s.cfg.AbpOverride)
		status := http.StatusOK
		if res.Result == nil {
			status = http.StatusServiceUnavailable
		}
		writeJSON(w, status, res)
		return
	}
	if path == "/api/abp/runtime" && method == http.MethodGet {
		s.handleAbpRuntime(w)
		return
	}
	if path == "/api/abp/probe" && method == http.MethodPost {
		s.handleAbpProbe(w, r)
		return
	}
	if path == "/api/abp/tasks" && method == http.MethodGet {
		list, err := s.cfg.TaskStore.List(100)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"cli":      "abpd task list --json",
			"tasks":    list,
			"recovery": s.cfg.Recovery,
		})
		return
	}
	if strings.HasPrefix(path, "/api/abp/tasks/") && method == http.MethodGet {
		taskID := strings.TrimPrefix(path, "/api/abp/tasks/")
		s.handleAbpTaskGet(w, r, taskID)
		return
	}

	// Read-only workbench endpoints served natively by Go when Node is absent.
	if method == http.MethodGet && (s.cfg.BackendMode == BackendGoOnly || s.nodeProxy == nil || !s.nodeProxy.IsRunning()) {
		if s.handleReadOnlySnapshotRoute(w, r, path) {
			return
		}
	}
	if method == http.MethodGet && path == "/api/events" && s.cfg.BackendMode == BackendGoHybrid && s.nodeProxy != nil && s.nodeProxy.IsRunning() {
		s.nodeProxy.ServeHTTP(w, r)
		return
	}

	// All remaining routes (writes, LLM calls, /mcp, or active hybrid reads) delegate or degrade cleanly.
	if s.cfg.BackendMode == BackendGoOnly {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error":       "当前处于纯 Go 降级模式（go-only），该操作需要启用 Node 兼容后端。",
			"code":        CodeNodeBackendDisabled,
			"backendMode": string(s.cfg.BackendMode),
			"recoverable": true,
			"cli":         "abpd serve --backend go-hybrid",
		})
		return
	}
	s.nodeProxy.ServeHTTP(w, r)
}

func (s *Server) handleAbpRuntime(w http.ResponseWriter) {
	var abpStatus sidecar.AbpDaemonStatus
	if s.cfg.AbpDaemon != nil {
		abpStatus = s.cfg.AbpDaemon.Status()
	} else {
		abpStatus = sidecar.AbpDaemonStatus{State: "stopped", Mode: "none", CLI: "abp daemon"}
	}
	var nodeStatus any
	if s.nodeProxy != nil {
		nodeStatus = s.nodeProxy.Status()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"mode":        "go-controlplane",
		"backendMode": string(s.cfg.BackendMode),
		"authMode":    string(s.cfg.Auth.Mode()),
		"shellUrl":    s.cfg.ShellURL,
		"workbench": map[string]any{
			"state":       "running",
			"mode":        string(s.cfg.BackendMode),
			"port":        s.cfg.Port,
			"url":         s.url + "/",
			"pid":         os.Getpid(),
			"owned":       true,
			"cli":         "abpd serve --backend " + string(s.cfg.BackendMode),
			"nodeRunning": s.nodeProxy != nil && s.nodeProxy.IsRunning(),
		},
		"nodeUpstream": nodeStatus,
		"abpDaemon":    abpStatus,
		"recovery":     s.cfg.Recovery,
		"cliEquivalents": map[string]string{
			"doctor":     "abp doctor --json",
			"engines":    "abp engine list --json",
			"daemon":     "abp daemon",
			"authStatus": "abpd auth status --json",
			"taskList":   "abpd task list --json",
			"hybridMode": "abpd serve --backend go-hybrid",
		},
	})
}

func (s *Server) handleAbpProbe(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Engine  string `json:"engine"`
		Probe   string `json:"probe"`
		Timeout int    `json:"timeout"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	abpHome := ""
	if s.cfg.AbpDaemon != nil {
		abpHome = s.cfg.AbpDaemon.ActiveHome()
	}
	var currentRec taskstore.TaskRecord
	var hasStarted bool
	res, err := sidecar.RunReadonlyProbeStream(r.Context(), s.cfg.AbpOverride, abpHome, body.Engine, body.Probe, body.Timeout, func(evt sidecar.StreamEvent) {
		if evt.TaskID == "" {
			return
		}
		if !hasStarted {
			hasStarted = true
			currentRec = taskstore.TaskRecord{
				TaskID:   evt.TaskID,
				Engine:   evt.Engine,
				Probe:    body.Probe,
				Mode:     "readonly",
				State:    taskstore.StateRunning,
				ExitCode: -1,
				CLI:      fmt.Sprintf("abp run --engine %s --probe %s --mode readonly --json", evt.Engine, body.Probe),
			}
			_ = s.cfg.TaskStore.Upsert(currentRec)
		}
		if evt.Type == "approval.requested" {
			currentRec.State = taskstore.StateWaitingApproval
			_ = s.cfg.TaskStore.Upsert(currentRec)
		}
		_ = s.cfg.TaskStore.AppendEvent(evt.TaskID, taskstore.EventEntry{
			Seq:     evt.Seq,
			TS:      evt.TS,
			Type:    evt.Type,
			Payload: evt.Payload,
		})
	})
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if hasStarted {
		currentRec.DurationMs = res.DurationMs
		currentRec.ExitCode = res.ExitCode
		currentRec.CLI = res.CLI
		currentRec.FinishedAt = time.Now().UTC().Format(time.RFC3339Nano)
		currentRec.Result = res.Parsed
		if res.Parsed != nil {
			if st, ok := res.Parsed["state"].(string); ok && st != "" {
				currentRec.State = st
			}
			if reason, ok := res.Parsed["reason"].(string); ok {
				currentRec.Reason = reason
			}
			if usage, ok := res.Parsed["usage"].(map[string]any); ok {
				currentRec.Usage = usage
			}
		} else if res.OK {
			currentRec.State = taskstore.StateDone
		} else {
			currentRec.State = taskstore.StateFailed
		}
		if !res.OK && res.Stderr != "" {
			currentRec.Error = res.Stderr
		}
		_ = s.cfg.TaskStore.Upsert(currentRec)
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleAbpTaskGet(w http.ResponseWriter, r *http.Request, taskID string) {
	if !taskstore.IsValidTaskID(taskID) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid taskId format"})
		return
	}
	abpHome := ""
	if s.cfg.AbpDaemon != nil {
		abpHome = s.cfg.AbpDaemon.ActiveHome()
	}
	live, err := sidecar.GetAbpTaskStatus(r.Context(), s.cfg.AbpOverride, abpHome, taskID)
	if err == nil && live.OK && live.Result != nil {
		_, events, _ := s.cfg.TaskStore.Get(taskID)
		writeJSON(w, http.StatusOK, map[string]any{
			"cli":      live.CLI,
			"taskId":   taskID,
			"exitCode": live.ExitCode,
			"ok":       true,
			"source":   "live-daemon",
			"result":   live.Result,
			"events":   events,
		})
		return
	}
	rec, events, storeErr := s.cfg.TaskStore.Get(taskID)
	if storeErr == nil && rec != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"cli":      "abpd task get " + taskID + " --json",
			"taskId":   taskID,
			"exitCode": rec.ExitCode,
			"ok":       rec.ExitCode == 0 || rec.Recovered,
			"source":   "durable-store",
			"result":   rec,
			"events":   events,
		})
		return
	}
	writeJSON(w, http.StatusNotFound, map[string]any{
		"cli":      "abp status " + taskID + " --json",
		"taskId":   taskID,
		"exitCode": live.ExitCode,
		"ok":       false,
		"error":    "task not found in live daemon or durable store",
	})
}

func (s *Server) handleReadOnlySnapshotRoute(w http.ResponseWriter, r *http.Request, path string) bool {
	switch path {
	case "/api/overview":
		writeJSON(w, http.StatusOK, s.reader.Overview(string(s.cfg.BackendMode), string(s.cfg.Auth.Mode())))
		return true
	case "/api/projects":
		writeJSON(w, http.StatusOK, map[string]any{"projects": s.reader.Projects()})
		return true
	case "/api/tasks":
		writeJSON(w, http.StatusOK, map[string]any{"tasks": s.reader.Tasks(100)})
		return true
	case "/api/bots":
		// A fresh office may explicitly request initialization of the built-in roster.
		if s.cfg.BackendMode == BackendGoHybrid && r.URL.Query().Get("initialize") == "1" && len(s.reader.Bots()) == 0 {
			return false
		}
		writeJSON(w, http.StatusOK, map[string]any{"bots": s.reader.Bots()})
		return true
	case "/api/lobby/topics":
		writeJSON(w, http.StatusOK, s.reader.LobbySnapshot())
		return true
	case "/api/memories":
		writeJSON(w, http.StatusOK, map[string]any{"memories": s.reader.MemoriesSnapshot()})
		return true
	case "/api/marketplace":
		writeJSON(w, http.StatusOK, map[string]any{"marketplace": s.reader.MarketplaceSnapshot()})
		return true
	case "/api/telemetry":
		writeJSON(w, http.StatusOK, map[string]any{"telemetry": s.reader.Telemetry()})
		return true
	case "/api/health/channels":
		ov := s.reader.Overview(string(s.cfg.BackendMode), string(s.cfg.Auth.Mode()))
		writeJSON(w, http.StatusOK, map[string]any{"health": ov["health"]})
		return true
	case "/api/acp/presets":
		writeJSON(w, http.StatusOK, map[string]any{"presets": []any{}})
		return true
	case "/api/events":
		s.serveReadonlySSE(w, r)
		return true
	}
	if strings.HasPrefix(path, "/api/tasks/") && !strings.Contains(strings.TrimPrefix(path, "/api/tasks/"), "/") {
		id := strings.TrimPrefix(path, "/api/tasks/")
		if task, ok := s.reader.Task(id); ok {
			writeJSON(w, http.StatusOK, map[string]any{"task": task})
			return true
		}
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "未找到该任务"})
		return true
	}
	return false
}

func (s *Server) notifyNodeStarted() {
	s.sseMu.Lock()
	old := s.nodeWakeCh
	s.nodeWakeCh = make(chan struct{})
	s.sseMu.Unlock()
	close(old)
}

func (s *Server) currentWakeCh() <-chan struct{} {
	s.sseMu.Lock()
	ch := s.nodeWakeCh
	s.sseMu.Unlock()
	return ch
}

func (s *Server) serveReadonlySSE(w http.ResponseWriter, r *http.Request) {
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "streaming unsupported"})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	send := func(event string, data any) {
		raw, err := json.Marshal(data)
		if err != nil {
			return
		}
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, raw)
		flusher.Flush()
	}

	wakeCh := s.currentWakeCh()
	send("snapshot", s.reader.SnapshotPayload(string(s.cfg.BackendMode), string(s.cfg.Auth.Mode())))
	send("runtime_mode", map[string]any{
		"backendMode": string(s.cfg.BackendMode),
		"nodeRunning": s.nodeProxy != nil && s.nodeProxy.IsRunning(),
	})

	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-wakeCh:
			// Prompt EventSource to reconnect immediately onto live Node SSE (BUG-S1-01).
			_, _ = w.Write([]byte("retry: 300\n\n"))
			send("runtime_mode", map[string]any{
				"backendMode": string(s.cfg.BackendMode),
				"nodeRunning": true,
				"reconnect":   true,
			})
			return
		case <-ticker.C:
			_, _ = w.Write([]byte(": heartbeat\n\n"))
			flusher.Flush()
		}
	}
}

func (s *Server) serveStatic(w http.ResponseWriter, r *http.Request, path string) bool {
	if r.Method != http.MethodGet || s.cfg.ProjectRoot == "" {
		return false
	}
	webRoot := filepath.Join(s.cfg.ProjectRoot, "web")
	var rel, contentType string
	switch path {
	case "/", "/index.html":
		rel = filepath.Join("dist", "index.html")
		contentType = "text/html; charset=utf-8"
	case "/workbench.js":
		rel = filepath.Join("dist", "workbench.js")
		contentType = "application/javascript; charset=utf-8"
	case "/workbench.css":
		rel = filepath.Join("dist", "workbench.css")
		contentType = "text/css; charset=utf-8"
	case "/favicon.svg":
		rel = filepath.Join("dist", "favicon.svg")
		contentType = "image/svg+xml"
	case "/favicon.ico":
		rel = filepath.Join("dist", "favicon.ico")
		contentType = "image/x-icon"
	default:
		if m := distAssetRe.FindStringSubmatch(path); m != nil {
			contentType = contentTypeForExt(m[1])
			if contentType == "" {
				return false
			}
			rel = filepath.Join("dist", filepath.FromSlash(strings.TrimPrefix(path, "/")))
		} else {
			return false
		}
	}
	fullPath := filepath.Join(webRoot, rel)
	info, err := os.Stat(fullPath)
	if err != nil {
		if (path == "/" || path == "/index.html") && errors.Is(err, os.ErrNotExist) {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{
				"error": "工作台前端尚未构建（缺少 web/dist/index.html），请先执行 bun run build:web。",
				"code":  "WORKBENCH_DIST_MISSING",
				"cli":   "bun run build:web",
			})
			return true
		}
		return false
	}
	etag := fmt.Sprintf(`"%x-%x"`, info.ModTime().UnixNano(), info.Size())
	cacheControl := "no-cache"
	if strings.HasPrefix(path, "/avatars/") || strings.HasPrefix(path, "/assets/") || path == "/favicon.svg" || path == "/favicon.ico" {
		cacheControl = "public, max-age=3600"
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", cacheControl)
	if inm := strings.TrimSpace(r.Header.Get("If-None-Match")); inm == etag {
		w.WriteHeader(http.StatusNotModified)
		return true
	}
	content, err := os.ReadFile(fullPath)
	if err != nil {
		return false
	}
	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(content)
	return true
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
