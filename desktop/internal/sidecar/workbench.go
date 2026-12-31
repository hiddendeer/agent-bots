package sidecar

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"agent-bots-pi/desktop/internal/proc"
)

const DefaultWorkbenchPort = 8787
const workbenchServiceID = "agent-bots-pi-workbench"

// WorkbenchStatus exposes the current agent-bots-pi backend lifecycle state.
type WorkbenchStatus struct {
	State       string   `json:"state"`
	Mode        string   `json:"mode"`
	Port        int      `json:"port"`
	URL         string   `json:"url"`
	PID         int      `json:"pid"`
	ProjectRoot string   `json:"projectRoot"`
	Owned       bool     `json:"owned"`
	Restarts    int      `json:"restarts"`
	LastError   string   `json:"lastError"`
	Fix         string   `json:"fix"`
	CLI         string   `json:"cli"`
	LogFile     string   `json:"logFile"`
	LogTail     []string `json:"logTail"`
}

// WorkbenchManager attaches to a running agent-bots-pi server or supervises one.
type WorkbenchManager struct {
	mu          sync.Mutex
	port        int
	projectRoot string
	logs        *LogBuffer
	onChange    func()
	extraEnv    func() map[string]string

	status   WorkbenchStatus
	cmd      *exec.Cmd
	job      *proc.JobObject
	stopping bool
	restarts int
}

// NewWorkbenchManager constructs a workbench server manager.
func NewWorkbenchManager(port int, explicitRoot string, logs *LogBuffer, extraEnv func() map[string]string, onChange func()) *WorkbenchManager {
	if port <= 0 || port > 65535 {
		port = DefaultWorkbenchPort
	}
	root := DiscoverProjectRoot(explicitRoot)
	url := fmt.Sprintf("http://127.0.0.1:%d/", port)
	return &WorkbenchManager{
		port:        port,
		projectRoot: root,
		logs:        logs,
		extraEnv:    extraEnv,
		onChange:    onChange,
		status: WorkbenchStatus{
			State:       "idle",
			Mode:        "none",
			Port:        port,
			URL:         url,
			ProjectRoot: root,
			CLI:         "node src/mcp/server.ts",
			LogFile:     logs.Path(),
		},
	}
}

func isProjectRoot(dir string) bool {
	if dir == "" {
		return false
	}
	pkg := filepath.Join(dir, "package.json")
	srv := filepath.Join(dir, "src", "mcp", "server.ts")
	if _, err := os.Stat(pkg); err != nil {
		return false
	}
	if _, err := os.Stat(srv); err != nil {
		return false
	}
	return true
}

func walkUpForRoot(start string) string {
	dir := filepath.Clean(start)
	for {
		if isProjectRoot(dir) {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return ""
		}
		dir = parent
	}
}

// DiscoverProjectRoot resolves the agent-bots-pi repository root without hardcoded paths.
func DiscoverProjectRoot(explicit string) string {
	candidates := []string{
		strings.TrimSpace(explicit),
		strings.TrimSpace(os.Getenv("ABP_PROJECT_ROOT")),
	}
	for _, c := range candidates {
		if c != "" && isProjectRoot(c) {
			abs, err := filepath.Abs(c)
			if err == nil {
				return abs
			}
			return c
		}
	}
	if wd, err := os.Getwd(); err == nil {
		if found := walkUpForRoot(wd); found != "" {
			return found
		}
	}
	if exe, err := os.Executable(); err == nil {
		if found := walkUpForRoot(filepath.Dir(exe)); found != "" {
			return found
		}
	}
	return ""
}

func (m *WorkbenchManager) notify() {
	if m.onChange != nil {
		m.onChange()
	}
}

// Status returns a snapshot of the workbench state and recent log tail.
func (m *WorkbenchManager) Status() WorkbenchStatus {
	m.mu.Lock()
	s := m.status
	m.mu.Unlock()
	s.LogTail = m.logs.Tail(25)
	return s
}

// PID returns the owned node process PID (0 when reused or stopped).
func (m *WorkbenchManager) PID() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.status.Owned {
		return 0
	}
	return m.status.PID
}

// Port returns the configured loopback port.
func (m *WorkbenchManager) Port() int {
	return m.port
}

func probeWorkbenchHealth(ctx context.Context, port int) (healthy bool, isWorkbench bool) {
	cctx, cancel := context.WithTimeout(ctx, 800*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/health", port), nil)
	if err != nil {
		return false, false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false, false
	}
	var body struct {
		OK      bool   `json:"ok"`
		Service string `json:"service"`
	}
	if json.NewDecoder(resp.Body).Decode(&body) != nil {
		return false, false
	}
	if body.OK && body.Service == workbenchServiceID {
		return true, true
	}
	return true, false
}

func isPortListening(port int) bool {
	conn, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", port), 350*time.Millisecond)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

// Start reuses an existing healthy agent-bots-pi server or launches a supervised child.
func (m *WorkbenchManager) Start(ctx context.Context) error {
	m.mu.Lock()
	m.stopping = false
	m.status.State = "starting"
	m.status.LastError = ""
	m.status.Fix = ""
	m.mu.Unlock()
	m.notify()

	if ok, isWB := probeWorkbenchHealth(ctx, m.port); ok {
		if isWB {
			m.mu.Lock()
			m.status.State = "running"
			m.status.Mode = "reused"
			m.status.Owned = false
			m.status.PID = 0
			m.mu.Unlock()
			m.logs.Append(fmt.Sprintf("reused healthy %s on %s", workbenchServiceID, m.status.URL))
			m.notify()
			return nil
		}
		errMsg := fmt.Sprintf("port %d is occupied by another HTTP service", m.port)
		m.setState("port_conflict", errMsg, fmt.Sprintf("Run on another port: MCP_PORT=%d node src/mcp/server.ts (or launch desktop with --port %d)", m.port+1, m.port+1))
		return errors.New(errMsg)
	}

	if isPortListening(m.port) {
		errMsg := fmt.Sprintf("port %d is already in use by a non-workbench process", m.port)
		m.setState("port_conflict", errMsg, fmt.Sprintf("Free port %d or launch desktop with --port %d", m.port, m.port+1))
		return errors.New(errMsg)
	}

	if m.projectRoot == "" {
		errMsg := "agent-bots-pi project root not found"
		m.setState("failed", errMsg, "Pass --project-root <REPO_DIR> or run node src/mcp/server.ts from the repository root")
		return errors.New(errMsg)
	}

	nodePath, err := exec.LookPath("node")
	if err != nil {
		errMsg := "node executable not found in PATH"
		m.setState("missing", errMsg, "Install Node.js >= 22.19 and ensure node is on User PATH, then run: node src/mcp/server.ts")
		return errors.New(errMsg)
	}

	return m.spawnOnce(ctx, nodePath)
}

func (m *WorkbenchManager) spawnOnce(ctx context.Context, nodePath string) error {
	cmd := exec.Command(nodePath, filepath.Join("src", "mcp", "server.ts"))
	cmd.Dir = m.projectRoot
	env := setEnv(os.Environ(), "MCP_PORT", fmt.Sprintf("%d", m.port))
	env = setEnv(env, "MCP_HOST", "127.0.0.1")
	if m.extraEnv != nil {
		for k, v := range m.extraEnv() {
			if strings.TrimSpace(v) != "" {
				env = setEnv(env, k, v)
			}
		}
	}
	cmd.Env = env
	cmd.Stdout = m.logs
	cmd.Stderr = m.logs
	proc.HideConsole(cmd)

	if err := cmd.Start(); err != nil {
		msg := "failed to start node workbench: " + err.Error()
		m.setState("failed", msg, "Run manually from repo root: node src/mcp/server.ts")
		return errors.New(msg)
	}

	job, jobErr := proc.NewJobObject()
	if jobErr == nil {
		if aerr := job.Assign(cmd.Process.Pid); aerr != nil {
			m.logs.Append("job assign warning: " + aerr.Error())
		}
	}

	doneCh := make(chan error, 1)
	go func() {
		doneCh <- cmd.Wait()
	}()

	m.mu.Lock()
	m.cmd = cmd
	m.job = job
	m.status.PID = cmd.Process.Pid
	m.status.Owned = true
	m.status.Mode = "owned"
	m.mu.Unlock()
	m.logs.Append(fmt.Sprintf("spawned workbench server pid=%d port=%d", cmd.Process.Pid, m.port))

	deadline := time.Now().Add(25 * time.Second)
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case waitErr := <-doneCh:
			if job != nil {
				job.Close()
			}
			msg := fmt.Sprintf("workbench exited during startup: %v", waitErr)
			m.setState("failed", msg, "Check workbench-sidecar.log and run manually: node src/mcp/server.ts")
			return errors.New(msg)
		case <-ctx.Done():
			m.terminateCurrent()
			return ctx.Err()
		case <-ticker.C:
			if ok, isWB := probeWorkbenchHealth(ctx, m.port); ok && isWB {
				m.mu.Lock()
				m.status.State = "running"
				m.status.LastError = ""
				m.status.Fix = ""
				m.mu.Unlock()
				m.logs.Append(fmt.Sprintf("workbench healthy at %s", m.status.URL))
				m.notify()
				go m.supervise(nodePath, doneCh)
				return nil
			}
			if time.Now().After(deadline) {
				m.terminateCurrent()
				msg := fmt.Sprintf("workbench health check timed out after 25s on %s", m.status.URL)
				m.setState("failed", msg, "Check workbench-sidecar.log and run manually: node src/mcp/server.ts")
				return errors.New(msg)
			}
		}
	}
}

func (m *WorkbenchManager) supervise(nodePath string, doneCh <-chan error) {
	backoffs := []time.Duration{time.Second, 2 * time.Second, 5 * time.Second}
	err := <-doneCh
	m.mu.Lock()
	if m.stopping {
		m.mu.Unlock()
		return
	}
	if m.job != nil {
		m.job.Close()
		m.job = nil
	}
	m.cmd = nil
	attempt := m.restarts
	m.status.State = "crashed"
	m.status.LastError = fmt.Sprintf("exited unexpectedly: %v", err)
	m.status.Fix = "Run manually from repo root: node src/mcp/server.ts"
	m.mu.Unlock()
	m.logs.Append(fmt.Sprintf("workbench crashed: %v", err))
	m.notify()

	if attempt >= len(backoffs) {
		m.setState("failed", fmt.Sprintf("workbench crashed %d times; auto-restart stopped", attempt+1), "Inspect workbench-sidecar.log and run: node src/mcp/server.ts")
		return
	}
	wait := backoffs[attempt]
	m.mu.Lock()
	m.restarts++
	m.status.Restarts = m.restarts
	m.mu.Unlock()
	m.logs.Append(fmt.Sprintf("restarting workbench in %v (attempt %d/%d)", wait, attempt+1, len(backoffs)))
	time.Sleep(wait)

	m.mu.Lock()
	if m.stopping {
		m.mu.Unlock()
		return
	}
	m.mu.Unlock()
	_ = m.spawnOnce(context.Background(), nodePath)
}

func (m *WorkbenchManager) setState(state, errMsg, fix string) {
	m.mu.Lock()
	m.status.State = state
	m.status.LastError = errMsg
	m.status.Fix = fix
	m.mu.Unlock()
	if errMsg != "" {
		m.logs.Append("ERROR: " + errMsg)
	}
	m.notify()
}

func (m *WorkbenchManager) terminateCurrent() {
	m.mu.Lock()
	cmd := m.cmd
	job := m.job
	m.cmd = nil
	m.job = nil
	m.mu.Unlock()

	if job != nil {
		job.Terminate()
		job.Close()
	}
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
}

// Restart stops any owned backend and starts fresh.
func (m *WorkbenchManager) Restart(ctx context.Context) error {
	m.Stop()
	m.mu.Lock()
	m.restarts = 0
	m.status.Restarts = 0
	m.mu.Unlock()
	return m.Start(ctx)
}

// Stop terminates only owned workbench processes; reused services remain running.
func (m *WorkbenchManager) Stop() {
	m.mu.Lock()
	m.stopping = true
	owned := m.status.Owned
	m.mu.Unlock()
	if owned {
		m.terminateCurrent()
		m.logs.Append("stopped owned workbench server")
	}
	m.mu.Lock()
	if owned {
		m.status.State = "stopped"
		m.status.PID = 0
	}
	m.mu.Unlock()
	m.notify()
}
