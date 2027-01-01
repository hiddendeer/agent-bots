package controlplane

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"agent-bots-pi/desktop/internal/proc"
	"agent-bots-pi/desktop/internal/sidecar"
)

// NodeUpstreamStatus reports lazy Node backend status without exposing its internal token.
type NodeUpstreamStatus struct {
	State       string `json:"state"`
	PID         int    `json:"pid"`
	Port        int    `json:"port"`
	Starts      int64  `json:"starts"`
	IdleReaps   int64  `json:"idleReaps"`
	InFlight    int64  `json:"inFlight"`
	IdleTimeout string `json:"idleTimeout"`
	LastError   string `json:"lastError,omitempty"`
}

// LazyNodeProxy supervises an on-demand loopback Node server in go-hybrid mode.
// Idle periods keep 0 node.exe processes running; concurrent first requests share
// a single startup flight, and idle reaping skips while requests or tasks are active.
type LazyNodeProxy struct {
	projectRoot string
	idleTimeout time.Duration
	extraEnv    func() map[string]string
	logs        *sidecar.LogBuffer

	mu            sync.Mutex
	cmd           *exec.Cmd
	job           *proc.JobObject
	port          int
	internalToken string
	proxy         *httputil.ReverseProxy
	startCh       chan error
	starting      bool
	running       bool
	stopping      bool
	lastError     string
	starts        int64
	idleReaps     int64
	inFlight      atomic.Int64
	lastActivity  atomic.Int64
	reaperStop    chan struct{}
	reaperOnce    sync.Once

	// Optional hook for unit tests to substitute an in-process httptest server or fake launcher.
	startFunc func(ctx context.Context) (port int, token string, cleanup func(), err error)
	cleanupFn func()
	onStarted func()
}

// SetOnStarted registers a callback invoked after the lazy Node upstream transitions to running.
func (p *LazyNodeProxy) SetOnStarted(fn func()) {
	p.mu.Lock()
	p.onStarted = fn
	p.mu.Unlock()
}

// NewLazyNodeProxy constructs a lazy proxy that spawns `node src/mcp/server.ts` on demand.
func NewLazyNodeProxy(projectRoot string, idleTimeout time.Duration, extraEnv func() map[string]string, logs *sidecar.LogBuffer) *LazyNodeProxy {
	if idleTimeout <= 0 {
		idleTimeout = 5 * time.Minute
	}
	p := &LazyNodeProxy{
		projectRoot: projectRoot,
		idleTimeout: idleTimeout,
		extraEnv:    extraEnv,
		logs:        logs,
		reaperStop:  make(chan struct{}),
	}
	p.lastActivity.Store(time.Now().UnixNano())
	return p
}

// StartReaper begins background idle monitoring.
func (p *LazyNodeProxy) StartReaper() {
	interval := p.idleTimeout / 4
	if interval < 200*time.Millisecond {
		interval = 200 * time.Millisecond
	}
	if interval > 10*time.Second {
		interval = 10 * time.Second
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-p.reaperStop:
				return
			case <-ticker.C:
				p.maybeReapIdle()
			}
		}
	}()
}

// IsRunning reports whether the lazy Node upstream is currently active.
func (p *LazyNodeProxy) IsRunning() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.running
}

// Status returns non-sensitive status metadata for diagnostics and /health.
func (p *LazyNodeProxy) Status() NodeUpstreamStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	state := "idle"
	pid := 0
	if p.stopping {
		state = "stopped"
	} else if p.starting {
		state = "starting"
	} else if p.running {
		state = "running"
		if p.cmd != nil && p.cmd.Process != nil {
			pid = p.cmd.Process.Pid
		}
	}
	return NodeUpstreamStatus{
		State:       state,
		PID:         pid,
		Port:        p.port,
		Starts:      p.starts,
		IdleReaps:   p.idleReaps,
		InFlight:    p.inFlight.Load(),
		IdleTimeout: p.idleTimeout.String(),
		LastError:   p.lastError,
	}
}

func randomHexToken() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}

func reserveFreeLoopbackPort() (int, error) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port, nil
}

func (p *LazyNodeProxy) logf(format string, args ...any) {
	if p.logs != nil {
		p.logs.Append(fmt.Sprintf(format, args...))
	}
}

// EnsureRunning guarantees a single active Node upstream using singleflight coordination.
func (p *LazyNodeProxy) EnsureRunning(ctx context.Context) error {
	p.mu.Lock()
	if p.stopping {
		p.mu.Unlock()
		return fmt.Errorf("node upstream is stopping")
	}
	if p.running {
		p.lastActivity.Store(time.Now().UnixNano())
		p.mu.Unlock()
		return nil
	}
	if p.starting {
		ch := p.startCh
		p.mu.Unlock()
		select {
		case err := <-ch:
			return err
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	ch := make(chan error, 1)
	p.starting = true
	p.startCh = ch
	p.lastError = ""
	p.mu.Unlock()

	err := p.doStart(ctx)

	p.mu.Lock()
	p.starting = false
	p.startCh = nil
	var startedCb func()
	if err != nil {
		p.lastError = err.Error()
	} else {
		p.running = true
		p.starts++
		p.lastActivity.Store(time.Now().UnixNano())
		startedCb = p.onStarted
	}
	p.mu.Unlock()

	if err == nil && startedCb != nil {
		startedCb()
	}

	// Broadcast result to all waiters queued behind this singleflight launch.
	ch <- err
	close(ch)
	return err
}

func (p *LazyNodeProxy) doStart(ctx context.Context) error {
	if p.startFunc != nil {
		port, tok, cleanup, err := p.startFunc(ctx)
		if err != nil {
			return err
		}
		target, err := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", port))
		if err != nil {
			if cleanup != nil {
				cleanup()
			}
			return err
		}
		rp := p.buildReverseProxy(target, tok)
		p.mu.Lock()
		p.port = port
		p.internalToken = tok
		p.proxy = rp
		p.cleanupFn = cleanup
		p.mu.Unlock()
		return nil
	}

	if p.projectRoot == "" {
		return fmt.Errorf("project root not found for node upstream")
	}
	nodePath, err := exec.LookPath("node")
	if err != nil {
		return fmt.Errorf("node not found in PATH")
	}
	port, err := reserveFreeLoopbackPort()
	if err != nil {
		return fmt.Errorf("allocate port for node upstream: %w", err)
	}
	tok, err := randomHexToken()
	if err != nil {
		return fmt.Errorf("generate internal token: %w", err)
	}

	cmd := exec.Command(nodePath, filepath.Join("src", "mcp", "server.ts"))
	cmd.Dir = p.projectRoot
	env := os.Environ()
	env = setEnvKV(env, "MCP_HOST", "127.0.0.1")
	env = setEnvKV(env, "MCP_PORT", fmt.Sprintf("%d", port))
	env = setEnvKV(env, "MCP_AUTH_TOKEN", tok)
	if p.extraEnv != nil {
		for k, v := range p.extraEnv() {
			if strings.TrimSpace(v) != "" {
				env = setEnvKV(env, k, v)
			}
		}
	}
	// Descendants can inherit the output pipes and delay Wait after Node exits.
	cmd.WaitDelay = 500 * time.Millisecond
	cmd.Env = env
	if p.logs != nil {
		cmd.Stdout = p.logs
		cmd.Stderr = p.logs
	}
	proc.HideConsole(cmd)
	started := time.Now()
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("spawn lazy node upstream: %w", err)
	}
	job, jobErr := proc.NewJobObject()
	if jobErr == nil {
		if aerr := job.Assign(cmd.Process.Pid); aerr != nil {
			p.logf("lazy node job assign warning: %v", aerr)
		}
	}
	doneCh := make(chan error, 1)
	go func() {
		doneCh <- cmd.Wait()
	}()

	deadline := time.Now().Add(25 * time.Second)
	ticker := time.NewTicker(120 * time.Millisecond)
	defer ticker.Stop()

	healthURL := fmt.Sprintf("http://127.0.0.1:%d/health", port)
	healthy := false
	for !healthy {
		select {
		case <-doneCh:
			if job != nil {
				job.Close()
			}
			return fmt.Errorf("Node 服务启动时异常退出（退出码 %d，耗时 %d ms），请检查 Node 版本和项目依赖", cmd.ProcessState.ExitCode(), time.Since(started).Milliseconds())
		case <-ctx.Done():
			if job != nil {
				job.Terminate()
				job.Close()
			}
			_ = cmd.Process.Kill()
			return ctx.Err()
		case <-ticker.C:
			if checkNodeHealth(ctx, healthURL) {
				healthy = true
				break
			}
			if time.Now().After(deadline) {
				if job != nil {
					job.Terminate()
					job.Close()
				}
				_ = cmd.Process.Kill()
				return fmt.Errorf("lazy node health check timed out after 25s")
			}
		}
	}

	target, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", port))
	rp := p.buildReverseProxy(target, tok)

	p.mu.Lock()
	p.cmd = cmd
	p.job = job
	p.port = port
	p.internalToken = tok
	p.proxy = rp
	p.mu.Unlock()
	p.logf("lazy node upstream started pid=%d port=%d", cmd.Process.Pid, port)

	go func() {
		werr := <-doneCh
		p.mu.Lock()
		if p.cmd == cmd {
			if p.job != nil {
				p.job.Close()
				p.job = nil
			}
			p.cmd = nil
			p.running = false
			p.port = 0
			p.proxy = nil
			if !p.stopping && werr != nil {
				p.lastError = werr.Error()
			}
		}
		p.mu.Unlock()
	}()
	return nil
}

func (p *LazyNodeProxy) buildReverseProxy(target *url.URL, internalToken string) *httputil.ReverseProxy {
	rp := httputil.NewSingleHostReverseProxy(target)
	rp.FlushInterval = -1 // Never buffer SSE / AG-UI streams.
	baseDirector := rp.Director
	rp.Director = func(req *http.Request) {
		baseDirector(req)
		req.Host = target.Host
		if internalToken != "" {
			req.Header.Set("Authorization", "Bearer "+internalToken)
		}
	}
	rp.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"error": "node upstream unavailable: " + err.Error(),
			"code":  "NODE_UPSTREAM_ERROR",
			"cli":   "abpd serve --backend go-hybrid",
		})
	}
	return rp
}

// ServeHTTP lazily launches Node if needed and proxies the request while tracking active traffic.
func (p *LazyNodeProxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Disable write deadline for proxied SSE / AG-UI / long-running streams (BUG-S1-01).
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})

	p.inFlight.Add(1)
	p.lastActivity.Store(time.Now().UnixNano())
	defer func() {
		p.lastActivity.Store(time.Now().UnixNano())
		p.inFlight.Add(-1)
	}()

	if err := p.EnsureRunning(r.Context()); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": err.Error(),
			"code":  "NODE_BACKEND_START_FAILED",
			"cli":   "node src/mcp/server.ts",
		})
		return
	}

	p.mu.Lock()
	rp := p.proxy
	p.mu.Unlock()
	if rp == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": "node upstream not ready",
			"code":  "NODE_BACKEND_START_FAILED",
		})
		return
	}
	rp.ServeHTTP(w, r)
}

func (p *LazyNodeProxy) maybeReapIdle() {
	if p.inFlight.Load() > 0 {
		return
	}
	last := time.Unix(0, p.lastActivity.Load())
	if time.Since(last) < p.idleTimeout {
		return
	}
	p.mu.Lock()
	if !p.running || p.stopping || p.starting {
		p.mu.Unlock()
		return
	}
	port := p.port
	tok := p.internalToken
	p.mu.Unlock()

	if p.hasActiveTasks(port, tok) {
		p.lastActivity.Store(time.Now().UnixNano())
		return
	}

	// Double-check under lock to avoid racing with an incoming ServeHTTP.
	if p.inFlight.Load() > 0 {
		return
	}
	p.reapLocked(true)
}

func (p *LazyNodeProxy) hasActiveTasks(port int, tok string) bool {
	if port <= 0 {
		return true // fail-closed: avoid killing upstream when port state is uncertain
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/api/overview", port), nil)
	if err != nil {
		return true // fail-closed
	}
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return true // fail-closed on probe failure / high load timeout (BUG-S1-03)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return true // fail-closed on non-200
	}
	var body struct {
		Counts struct {
			Running     int `json:"running"`
			PausedInfra int `json:"pausedInfra"`
		} `json:"counts"`
	}
	if json.NewDecoder(resp.Body).Decode(&body) != nil {
		return true // fail-closed on malformed payload
	}
	return body.Counts.Running > 0 || body.Counts.PausedInfra > 0
}

func (p *LazyNodeProxy) reapLocked(isIdleReap bool) {
	p.mu.Lock()
	// Re-verify idle conditions atomically under p.mu to prevent TOCTOU kills (BUG-S1-03).
	if isIdleReap {
		if !p.running || p.stopping || p.starting || p.inFlight.Load() > 0 ||
			time.Since(time.Unix(0, p.lastActivity.Load())) < p.idleTimeout {
			p.mu.Unlock()
			return
		}
	}
	cmd := p.cmd
	job := p.job
	cleanup := p.cleanupFn
	wasRunning := p.running
	p.cmd = nil
	p.job = nil
	p.cleanupFn = nil
	p.running = false
	p.port = 0
	p.proxy = nil
	if wasRunning && isIdleReap {
		p.idleReaps++
	}
	p.mu.Unlock()

	if cleanup != nil {
		cleanup()
	}
	if job != nil {
		job.Terminate()
		job.Close()
	}
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	if wasRunning {
		if isIdleReap {
			p.logf("reaped idle lazy node upstream")
		} else {
			p.logf("stopped lazy node upstream")
		}
	}
}

// Stop terminates the lazy Node upstream and stops the idle reaper.
func (p *LazyNodeProxy) Stop() {
	p.reaperOnce.Do(func() { close(p.reaperStop) })
	p.mu.Lock()
	p.stopping = true
	p.mu.Unlock()
	p.reapLocked(false)
}

func checkNodeHealth(ctx context.Context, healthURL string) bool {
	cctx, cancel := context.WithTimeout(ctx, 600*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodGet, healthURL, nil)
	if err != nil {
		return false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func setEnvKV(env []string, key, value string) []string {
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
