package sidecar

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"agent-bots-pi/desktop/internal/proc"
)

// AbpDaemonStatus exposes the current abp daemon lifecycle state.
type AbpDaemonStatus struct {
	State      string   `json:"state"`
	Mode       string   `json:"mode"`
	PID        int      `json:"pid"`
	Port       int      `json:"port"`
	AbpHome    string   `json:"abpHome"`
	Binary     string   `json:"binary"`
	Owned      bool     `json:"owned"`
	Restarts   int      `json:"restarts"`
	LastError  string   `json:"lastError"`
	Fix        string   `json:"fix"`
	CLI        string   `json:"cli"`
	LogFile    string   `json:"logFile"`
	LogTail    []string `json:"logTail"`
}

// AbpDaemonManager reuses an existing healthy `abp daemon` or supervises an owned one.
type AbpDaemonManager struct {
	mu       sync.Mutex
	override string
	logs     *LogBuffer
	onChange func()

	status   AbpDaemonStatus
	cmd      *exec.Cmd
	job      *proc.JobObject
	stopping bool
	restarts int
}

// NewAbpDaemonManager constructs a daemon manager writing logs to logs.
func NewAbpDaemonManager(abpOverride string, logs *LogBuffer, onChange func()) *AbpDaemonManager {
	return &AbpDaemonManager{
		override: abpOverride,
		logs:     logs,
		onChange: onChange,
		status: AbpDaemonStatus{
			State:   "idle",
			Mode:    "none",
			CLI:     "abp daemon",
			LogFile: logs.Path(),
		},
	}
}

func (m *AbpDaemonManager) notify() {
	if m.onChange != nil {
		m.onChange()
	}
}

// Status returns a snapshot of the daemon state and recent log lines.
func (m *AbpDaemonManager) Status() AbpDaemonStatus {
	m.mu.Lock()
	s := m.status
	m.mu.Unlock()
	s.LogTail = m.logs.Tail(25)
	return s
}

// ActiveHome returns the ABP_HOME directory associated with the active daemon.
func (m *AbpDaemonManager) ActiveHome() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.status.AbpHome
}

// PID returns the owned daemon PID (0 if reused or stopped).
func (m *AbpDaemonManager) PID() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.status.Owned {
		return 0
	}
	return m.status.PID
}

func probeDaemonEndpoint(home string) (port int, ok bool) {
	if strings.TrimSpace(home) == "" {
		return 0, false
	}
	raw, err := os.ReadFile(filepath.Join(home, "endpoint.json"))
	if err != nil {
		return 0, false
	}
	var ep struct {
		Port int `json:"Port"`
	}
	if err := json.Unmarshal(raw, &ep); err != nil || ep.Port <= 0 || ep.Port > 65535 {
		return 0, false
	}
	conn, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", ep.Port), 500*time.Millisecond)
	if err != nil {
		return ep.Port, false
	}
	_ = conn.Close()
	return ep.Port, true
}

// Start detects an existing ABP_HOME daemon or spawns an owned instance.
func (m *AbpDaemonManager) Start(ctx context.Context) error {
	m.mu.Lock()
	m.stopping = false
	m.status.State = "starting"
	m.status.LastError = ""
	m.status.Fix = ""
	m.mu.Unlock()
	m.notify()

	if envHome := strings.TrimSpace(os.Getenv("ABP_HOME")); envHome != "" {
		if port, ok := probeDaemonEndpoint(envHome); ok {
			m.mu.Lock()
			m.status.State = "running"
			m.status.Mode = "reused"
			m.status.Owned = false
			m.status.Port = port
			m.status.AbpHome = envHome
			m.status.PID = 0
			m.mu.Unlock()
			m.logs.Append(fmt.Sprintf("reused existing abp daemon on 127.0.0.1:%d (ABP_HOME=%s)", port, envHome))
			m.notify()
			return nil
		}
	}

	bin, err := ResolveAbpBinary(m.override)
	if err != nil {
		m.mu.Lock()
		m.status.State = "missing"
		m.status.Mode = "none"
		m.status.LastError = err.Error()
		m.status.Fix = "Build abp from spikes/acp-cli and add its directory to User PATH (or set ABP_BIN), then run: abp daemon"
		m.mu.Unlock()
		m.logs.Append("abp missing: " + err.Error())
		m.notify()
		return err
	}
	m.mu.Lock()
	m.status.Binary = bin
	m.mu.Unlock()

	if err := m.spawnOnce(ctx, bin); err != nil {
		return err
	}
	return nil
}

func (m *AbpDaemonManager) spawnOnce(ctx context.Context, bin string) error {
	// Fresh directory per daemon preserves O_EXCL registration contract without deleting prior directories.
	home := filepath.Join(CacheDir(), "abp-home", fmt.Sprintf("run-%s-%d", time.Now().Format("20060102-150405.000"), os.Getpid()))
	if err := os.MkdirAll(home, 0o700); err != nil {
		m.setFailed("create abp home: "+err.Error(), "Check write permissions for user cache directory and retry: abp daemon")
		return err
	}

	cmd := exec.Command(bin, "daemon")
	cmd.Env = setEnv(os.Environ(), "ABP_HOME", home)
	proc.HideConsole(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		m.setFailed("stdout pipe: "+err.Error(), "Restart the desktop shell or run: abp daemon")
		return err
	}
	cmd.Stderr = m.logs

	if err := cmd.Start(); err != nil {
		m.setFailed("spawn abp daemon: "+err.Error(), "Ensure abp is executable and run: abp doctor --json")
		return err
	}

	job, jobErr := proc.NewJobObject()
	if jobErr == nil {
		if aerr := job.Assign(cmd.Process.Pid); aerr != nil {
			m.logs.Append("job assign warning: " + aerr.Error())
		}
	}

	readyCh := make(chan struct {
		port int
		pid  int
	}, 1)
	go func() {
		scanner := bufio.NewScanner(stdout)
		gotReady := false
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line != "" {
				m.logs.Append(line)
			}
			if !gotReady && strings.Contains(line, `"ready"`) {
				var msg struct {
					Ready bool `json:"ready"`
					PID   int  `json:"pid"`
					Port  int  `json:"port"`
				}
				if json.Unmarshal([]byte(line), &msg) == nil && msg.Ready {
					gotReady = true
					readyCh <- struct {
						port int
						pid  int
					}{port: msg.Port, pid: msg.PID}
				}
			}
		}
	}()

	doneCh := make(chan error, 1)
	go func() {
		doneCh <- cmd.Wait()
	}()

	m.mu.Lock()
	m.cmd = cmd
	m.job = job
	m.status.AbpHome = home
	m.status.PID = cmd.Process.Pid
	m.status.Owned = true
	m.status.Mode = "owned"
	m.mu.Unlock()

	select {
	case info := <-readyCh:
		m.mu.Lock()
		m.status.State = "running"
		m.status.Port = info.port
		if info.pid > 0 {
			m.status.PID = info.pid
		}
		m.status.LastError = ""
		m.status.Fix = ""
		m.mu.Unlock()
		m.logs.Append(fmt.Sprintf("abp daemon ready pid=%d port=%d", info.pid, info.port))
		m.notify()
		go m.supervise(bin, doneCh)
		return nil
	case waitErr := <-doneCh:
		if job != nil {
			job.Close()
		}
		msg := fmt.Sprintf("abp daemon exited during startup: %v", waitErr)
		m.setFailed(msg, "Check abp-daemon.log and test manually with: abp daemon")
		return fmt.Errorf("%s", msg)
	case <-time.After(10 * time.Second):
		m.terminateCurrent()
		msg := "abp daemon startup timeout after 10s"
		m.setFailed(msg, "Check abp-daemon.log and run: abp doctor --json")
		return fmt.Errorf("%s", msg)
	case <-ctx.Done():
		m.terminateCurrent()
		return ctx.Err()
	}
}

func (m *AbpDaemonManager) supervise(bin string, doneCh <-chan error) {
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
	m.status.State = "crashed"
	m.status.LastError = fmt.Sprintf("exited unexpectedly: %v", err)
	m.status.Fix = "Set ABP_HOME to a fresh directory and run: abp daemon"
	attempt := m.restarts
	m.mu.Unlock()
	m.logs.Append(fmt.Sprintf("abp daemon crashed: %v", err))
	m.notify()

	if attempt >= len(backoffs) {
		m.setFailed(fmt.Sprintf("abp daemon crashed %d times; auto-restart stopped", attempt+1), "Inspect abp-daemon.log and run: abp doctor --json")
		return
	}
	wait := backoffs[attempt]
	m.mu.Lock()
	m.restarts++
	m.status.Restarts = m.restarts
	m.mu.Unlock()
	m.logs.Append(fmt.Sprintf("restarting abp daemon in %v (attempt %d/%d)", wait, attempt+1, len(backoffs)))
	time.Sleep(wait)

	m.mu.Lock()
	if m.stopping {
		m.mu.Unlock()
		return
	}
	m.mu.Unlock()
	_ = m.spawnOnce(context.Background(), bin)
}

func (m *AbpDaemonManager) setFailed(errMsg, fix string) {
	m.mu.Lock()
	m.status.State = "failed"
	m.status.LastError = errMsg
	m.status.Fix = fix
	m.mu.Unlock()
	m.logs.Append("ERROR: " + errMsg)
	m.notify()
}

func (m *AbpDaemonManager) terminateCurrent() {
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

// Restart stops any owned daemon and performs a fresh start.
func (m *AbpDaemonManager) Restart(ctx context.Context) error {
	m.Stop()
	m.mu.Lock()
	m.restarts = 0
	m.status.Restarts = 0
	m.mu.Unlock()
	return m.Start(ctx)
}

// Stop stops only owned daemon instances; reused daemons are left untouched.
func (m *AbpDaemonManager) Stop() {
	m.mu.Lock()
	m.stopping = true
	owned := m.status.Owned
	m.mu.Unlock()
	if owned {
		m.terminateCurrent()
		m.logs.Append("stopped owned abp daemon")
	}
	m.mu.Lock()
	if owned {
		m.status.State = "stopped"
		m.status.PID = 0
		m.status.Port = 0
	}
	m.mu.Unlock()
	m.notify()
}
