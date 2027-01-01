package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"

	"agent-bots-pi/desktop/internal/auth"
	"agent-bots-pi/desktop/internal/controlplane"
	"agent-bots-pi/desktop/internal/proc"
	"agent-bots-pi/desktop/internal/shellserver"
	"agent-bots-pi/desktop/internal/sidecar"
	"agent-bots-pi/desktop/internal/taskstore"
)

const (
	appName            = "Guse"
	appDisplayTitle    = "Guse"
	appVersion         = "0.2.0"
	mainTitleBarHeight = 40
)

type cliOptions struct {
	bindHost        string
	port            int
	backend         string
	authMode        string
	stateDir        string
	nodeIdleTimeout time.Duration
	projectRoot     string
	abpBin          string
	mode            string
	screenshot      string
	screenshotDelay int
	metricsOut      string
	autoExit        bool
}

type metricsReport struct {
	CapturedAt         string                `json:"capturedAt"`
	Mode               string                `json:"mode"`
	BackendMode        string                `json:"backendMode"`
	AuthMode           string                `json:"authMode"`
	CurrentURL         string                `json:"currentUrl"`
	StartupToReadyMs   int64                 `json:"startupToReadyMs"`
	StartupToNavMs     int64                 `json:"startupToNavMs"`
	StartupToLoadedMs  int64                 `json:"startupToLoadedMs"`
	StartupToCaptureMs int64                 `json:"startupToCaptureMs"`
	WorkbenchMode      string                `json:"workbenchMode"`
	WorkbenchPort      int                   `json:"workbenchPort"`
	AbpDaemonMode      string                `json:"abpDaemonMode"`
	AbpDaemonPort      int                   `json:"abpDaemonPort"`
	NodeProcessCount   int                   `json:"nodeProcessCount"`
	RecoveredTaskCount int                   `json:"recoveredTaskCount"`
	DoctorOK           bool                  `json:"doctorOk"`
	DoctorExitCode     int                   `json:"doctorExitCode"`
	ScreenshotPath     string                `json:"screenshotPath,omitempty"`
	ShellProcess       proc.MemorySample     `json:"shellProcess"`
	WebView2Tree       proc.TreeMemorySample `json:"webView2Tree"`
	AbpDaemonProcess   *proc.MemorySample    `json:"abpDaemonProcess,omitempty"`
	WorkbenchProcess   *proc.MemorySample    `json:"workbenchProcess,omitempty"`
	TotalWorkingSetMB  float64               `json:"totalWorkingSetMB"`
	TotalPrivateMB     float64               `json:"totalPrivateMB"`
}

func parseFlags(args []string) cliOptions {
	defaultBackend := strings.TrimSpace(os.Getenv("ABP_WORKBENCH_BACKEND"))
	if defaultBackend == "" {
		defaultBackend = string(controlplane.BackendGoHybrid)
	}
	defaultAuth := strings.TrimSpace(os.Getenv("ABP_AUTH_MODE"))
	if defaultAuth == "" {
		defaultAuth = string(auth.ModeStrict)
	}
	fs := flag.NewFlagSet(appName, flag.ContinueOnError)
	opts := cliOptions{}
	fs.StringVar(&opts.bindHost, "bind-host", "127.0.0.1", "HTTP bind host (compat requires loopback)")
	fs.IntVar(&opts.port, "port", sidecar.DefaultWorkbenchPort, "agent-bots-pi workbench loopback port")
	fs.StringVar(&opts.backend, "backend", defaultBackend, "backend mode: go-hybrid, go-only, or node")
	fs.StringVar(&opts.authMode, "auth-mode", defaultAuth, "auth mode: strict or compat")
	fs.StringVar(&opts.stateDir, "state-dir", sidecar.DefaultStateDir(), "durable state directory")
	fs.DurationVar(&opts.nodeIdleTimeout, "node-idle-timeout", 5*time.Minute, "idle timeout before reaping lazy Node upstream")
	fs.StringVar(&opts.projectRoot, "project-root", "", "path to agent-bots-pi repository root")
	fs.StringVar(&opts.abpBin, "abp-bin", "", "optional path to abp executable")
	fs.StringVar(&opts.mode, "mode", "workbench", "initial view: workbench or diagnostics")
	fs.StringVar(&opts.screenshot, "screenshot", "", "optional PNG output path for window capture")
	fs.IntVar(&opts.screenshotDelay, "screenshot-delay", 2500, "delay in ms after target load before capture")
	fs.StringVar(&opts.metricsOut, "metrics-out", "", "optional JSON output path for startup/memory metrics")
	fs.BoolVar(&opts.autoExit, "auto-exit", false, "quit automatically after optional capture/metrics")
	_ = fs.Parse(args)
	if opts.mode != "diagnostics" {
		opts.mode = "workbench"
	}
	if opts.screenshotDelay < 0 {
		opts.screenshotDelay = 0
	}
	return opts
}

func toMB(b uint64) float64 {
	return float64(int(float64(b)/(1024*1024)*100)) / 100
}

func probeExternalGoDaemon(port int) (found bool, authMode string, backendMode string, stale bool) {
	client := &http.Client{Timeout: 600 * time.Millisecond}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/health", port))
	if err != nil {
		return false, "", "", false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false, "", "", false
	}
	var body struct {
		OK            bool   `json:"ok"`
		Service       string `json:"service"`
		AuthMode      string `json:"authMode"`
		BackendMode   string `json:"backendMode"`
		StaticAvatars bool   `json:"staticAvatars"`
	}
	if json.NewDecoder(resp.Body).Decode(&body) != nil {
		return false, "", "", false
	}
	if !body.OK || body.Service != controlplane.ServiceIDGoDaemon {
		return false, "", "", false
	}
	if !body.StaticAvatars {
		avResp, avErr := client.Get(fmt.Sprintf("http://127.0.0.1:%d/avatars/avatar-01.webp", port))
		if avErr != nil {
			return false, body.AuthMode, body.BackendMode, true
		}
		ct := avResp.Header.Get("Content-Type")
		avResp.Body.Close()
		if avResp.StatusCode != http.StatusOK || !strings.Contains(strings.ToLower(ct), "image/webp") {
			return false, body.AuthMode, body.BackendMode, true
		}
	}
	return true, body.AuthMode, body.BackendMode, false
}

func bootstrapURL(baseURL string, authMgr *auth.Manager, targetPath string) string {
	base := strings.TrimRight(baseURL, "/")
	if authMgr == nil || authMgr.Mode() != auth.ModeStrict {
		return base + targetPath
	}
	ticket := authMgr.IssueTicket(targetPath)
	return fmt.Sprintf("%s/api/auth/bootstrap?ticket=%s", base, ticket)
}

func shouldAcceptPageTitle(title string) bool {
	return strings.HasPrefix(strings.TrimSpace(title), appDisplayTitle)
}

func exeDisplayName() string {
	if p, err := os.Executable(); err == nil {
		if base := filepath.Base(p); base != "" && base != "." {
			return base
		}
	}
	return appDisplayTitle + ".exe"
}

func mainWindowOptions(initialURL string) mygo.WindowOptions {
	return mygo.WindowOptions{
		Title:           appDisplayTitle,
		URL:             initialURL,
		Width:           1360,
		Height:          860,
		MinWidth:        960,
		MinHeight:       640,
		StateKey:        "main",
		TitleBarStyle:   mygo.TitleBarHidden,
		TitleBarHeight:  mainTitleBarHeight,
		AutoHideMenuBar: true,
		BackgroundColor: "#ffffff",
	}
}

func main() {
	debug.SetGCPercent(50)
	debug.SetMemoryLimit(48 << 20)
	startTime := time.Now()
	opts := parseFlags(os.Args[1:])

	backendMode, err := controlplane.ParseBackendMode(opts.backend)
	if err != nil {
		log.Fatalf("backend mode: %v", err)
	}
	authMode, err := auth.ParseMode(opts.authMode)
	if err != nil {
		log.Fatalf("auth mode: %v", err)
	}

	mygo.App.SetName(appName)
	mygo.App.SetVersion(appVersion)
	mygo.Theme.SetSource(mygo.ThemeLight)

	logDir := filepath.Join(sidecar.CacheDir(), "logs")
	desktopLog := sidecar.NewLogBuffer(filepath.Join(logDir, "desktop.log"))
	wbLog := sidecar.NewLogBuffer(filepath.Join(logDir, "workbench-sidecar.log"))
	abpLog := sidecar.NewLogBuffer(filepath.Join(logDir, "abp-daemon.log"))

	if !mygo.App.RequestSingleInstanceLock() {
		desktopLog.Append("second instance launched; handed focus to existing instance and exiting")
		desktopLog.Close()
		wbLog.Close()
		abpLog.Close()
		return
	}

	// Probe external Go daemon BEFORE calling auth.New so we never overwrite its auth.json (BUG-S1-02).
	reuseExternalGo := false
	extAuthMode := ""
	extBackendMode := ""
	extStale := false
	if backendMode != controlplane.BackendNode {
		reuseExternalGo, extAuthMode, extBackendMode, extStale = probeExternalGoDaemon(opts.port)
		if extStale {
			desktopLog.Append(fmt.Sprintf("WARNING: refusing to reuse stale external go daemon on port %d without /avatars/* static support", opts.port))
		}
	}

	explicitToken := strings.TrimSpace(os.Getenv("ABP_AUTH_TOKEN"))
	if explicitToken == "" {
		explicitToken = strings.TrimSpace(os.Getenv("MCP_AUTH_TOKEN"))
	}

	var (
		authMgr      *auth.Manager
		shellAuthMgr *auth.Manager
		extToken     string
	)
	if reuseExternalGo {
		// Keep external daemon's auth.json untouched; read its Bearer token read-only for ticket exchange.
		if tok, _, _, readErr := auth.ReadTokenFile(opts.stateDir); readErr == nil {
			extToken = tok
		} else if explicitToken != "" {
			extToken = explicitToken
		} else {
			desktopLog.Append("WARNING: reusing external go daemon but could not read auth.json: " + readErr.Error())
		}
		shellAuthMgr, err = auth.New(auth.Config{
			Mode:     auth.ModeStrict,
			BindHost: "127.0.0.1",
			Port:     0,
			StateDir: "", // pure in-memory: never touch external auth.json
		})
		if err != nil {
			desktopLog.Append("ERROR: shell auth init failed: " + err.Error())
			desktopLog.Close()
			wbLog.Close()
			abpLog.Close()
			log.Fatalf("shell auth init: %v", err)
		}
	} else {
		authMgr, err = auth.New(auth.Config{
			Mode:     authMode,
			BindHost: opts.bindHost,
			Port:     opts.port,
			Token:    explicitToken,
			StateDir: opts.stateDir,
		})
		if err != nil {
			desktopLog.Append("ERROR: auth init failed: " + err.Error())
			desktopLog.Close()
			wbLog.Close()
			abpLog.Close()
			log.Fatalf("auth init: %v", err)
		}
		shellAuthMgr = authMgr
	}

	store, err := taskstore.New(opts.stateDir)
	if err != nil {
		desktopLog.Append("ERROR: taskstore init failed: " + err.Error())
		desktopLog.Close()
		wbLog.Close()
		abpLog.Close()
		log.Fatalf("taskstore init: %v", err)
	}
	var recovery taskstore.RecoveryReport
	if !reuseExternalGo {
		var recErr error
		recovery, recErr = store.RecoverOnStartup()
		if recErr != nil {
			desktopLog.Append("ERROR: task recovery failed: " + recErr.Error())
		} else if len(recovery.RecoveredIDs) > 0 {
			desktopLog.Append(fmt.Sprintf("recovered %d orphaned tasks to ABORTED", len(recovery.RecoveredIDs)))
		}
	}

	desktopLog.Append(fmt.Sprintf("starting %s v%s mode=%s backend=%s auth=%s port=%d pid=%d reuseExtGo=%v",
		appName, appVersion, opts.mode, backendMode, authMode, opts.port, os.Getpid(), reuseExternalGo))

	var (
		doctorMu     sync.RWMutex
		latestDoctor = sidecar.DoctorResult{CLI: "abp doctor --json", SummaryCards: sidecar.BuildSummaryCards(nil)}
		doctorDone   = make(chan struct{})
		doctorOnce   sync.Once
		shellURLRef  atomic.Value
		abpMgr       *sidecar.AbpDaemonManager
		wbMgr        *sidecar.WorkbenchManager
		cpSrv        *controlplane.Server
		cpMu         sync.Mutex
		mainWin      atomic.Pointer[mygo.Window]
	)
	shellURLRef.Store("")
	wbBaseURLRef := &atomic.Value{}
	wbBaseURLRef.Store(fmt.Sprintf("http://127.0.0.1:%d", opts.port))

	resolveWorkbenchEntry := func(ctx context.Context) (string, error) {
		if backendMode == controlplane.BackendNode {
			s := wbMgr.Status()
			if s.State == "running" {
				return s.URL, nil
			}
			su, _ := shellURLRef.Load().(string)
			return bootstrapURL(su, shellAuthMgr, "/"), nil
		}
		base, _ := wbBaseURLRef.Load().(string)
		if reuseExternalGo {
			if strings.EqualFold(extAuthMode, string(auth.ModeCompat)) {
				return base + "/", nil
			}
			if extToken == "" {
				if tok, _, _, rerr := auth.ReadTokenFile(opts.stateDir); rerr == nil {
					extToken = tok
				}
			}
			ticket, terr := auth.RequestBootstrapTicket(ctx, base, extToken, "/")
			if terr != nil {
				return "", fmt.Errorf("request bootstrap ticket from external daemon: %w", terr)
			}
			return fmt.Sprintf("%s/api/auth/bootstrap?ticket=%s", strings.TrimRight(base, "/"), ticket), nil
		}
		return bootstrapURL(base, authMgr, "/"), nil
	}

	resolveWorkbenchStatus := func() sidecar.WorkbenchStatus {
		if backendMode == controlplane.BackendNode {
			return wbMgr.Status()
		}
		base, _ := wbBaseURLRef.Load().(string)
		if reuseExternalGo {
			mode := "reused"
			if extBackendMode != "" {
				mode = "reused · " + extBackendMode
			}
			return sidecar.WorkbenchStatus{
				State:   "running",
				Mode:    mode,
				Port:    opts.port,
				URL:     base + "/",
				CLI:     "abpd serve --backend " + extBackendMode,
				LogFile: wbLog.Path(),
				LogTail: wbLog.Tail(25),
			}
		}
		cpMu.Lock()
		srv := cpSrv
		cpMu.Unlock()
		state := "starting"
		pid := 0
		if srv != nil {
			state = "running"
			pid = os.Getpid()
		}
		return sidecar.WorkbenchStatus{
			State:   state,
			Mode:    string(backendMode),
			Port:    opts.port,
			URL:     base + "/",
			PID:     pid,
			Owned:   true,
			CLI:     "abpd serve --backend " + string(backendMode),
			LogFile: wbLog.Path(),
			LogTail: wbLog.Tail(25),
		}
	}

	writeState := func() {
		shellURL, _ := shellURLRef.Load().(string)
		if shellURL == "" {
			return
		}
		var abpHome, abpMode, wbMode string
		wbPort := opts.port
		if abpMgr != nil {
			s := abpMgr.Status()
			abpHome = s.AbpHome
			abpMode = s.Mode
		}
		if backendMode == controlplane.BackendNode && wbMgr != nil {
			s := wbMgr.Status()
			wbPort = s.Port
			wbMode = s.Mode
		} else {
			wbMode = string(backendMode)
		}
		_ = sidecar.WriteRuntimeState(sidecar.RuntimeStateFile{
			ShellURL:      shellURL,
			ShellPID:      os.Getpid(),
			AbpHome:       abpHome,
			WorkbenchPort: wbPort,
			WorkbenchMode: wbMode,
			AbpDaemonMode: abpMode,
		})
	}

	getDoctor := func() sidecar.DoctorResult {
		doctorMu.RLock()
		defer doctorMu.RUnlock()
		return latestDoctor
	}
	refreshDoctor := func(ctx context.Context) sidecar.DoctorResult {
		res := sidecar.RunDoctor(ctx, opts.abpBin)
		doctorMu.Lock()
		latestDoctor = res
		doctorMu.Unlock()
		doctorOnce.Do(func() { close(doctorDone) })
		desktopLog.Append(fmt.Sprintf("doctor refreshed ok=%v exitCode=%d", res.OK, res.ExitCode))
		return res
	}

	abpMgr = sidecar.NewAbpDaemonManager(opts.abpBin, abpLog, writeState)
	wbMgr = sidecar.NewWorkbenchManager(
		opts.port,
		opts.projectRoot,
		wbLog,
		func() map[string]string {
			shellURL, _ := shellURLRef.Load().(string)
			return map[string]string{
				"ABP_HOME":          abpMgr.ActiveHome(),
				"DESKTOP_SHELL_URL": shellURL,
				"ABP_BIN":           opts.abpBin,
			}
		},
		writeState,
	)

	shellSrv, err := shellserver.Start(shellserver.Dependencies{
		Auth:              shellAuthMgr,
		DoctorFn:          getDoctor,
		RefreshFn:         refreshDoctor,
		Workbench:         wbMgr,
		WorkbenchStatusFn: resolveWorkbenchStatus,
		WorkbenchEntryFn:  resolveWorkbenchEntry,
		AbpDaemon:         abpMgr,
		DesktopLog:        desktopLog,
		AppVersion:        appVersion,
		StartTime:         startTime,
		ProbeFn: func(ctx context.Context, engine, probe string, timeout int) (sidecar.ProbeResult, error) {
			return sidecar.RunReadonlyProbeStream(ctx, opts.abpBin, abpMgr.ActiveHome(), engine, probe, timeout, nil)
		},
		RestartFn: func(ctx context.Context, target string) error {
			switch target {
			case "abp":
				return abpMgr.Restart(ctx)
			case "workbench":
				if backendMode == controlplane.BackendNode {
					return wbMgr.Restart(ctx)
				}
				return nil
			default:
				_ = abpMgr.Restart(ctx)
				if backendMode == controlplane.BackendNode {
					return wbMgr.Restart(ctx)
				}
				return nil
			}
		},
	})
	if err != nil {
		desktopLog.Append("ERROR: start shell server: " + err.Error())
		log.Fatalf("shell server: %v", err)
	}
	shellURLRef.Store(shellSrv.URL())
	writeState()
	desktopLog.Append("shell server listening at " + shellSrv.URL())

	mygo.App.OnSecondInstance(func(args []string, workingDir string) {
		desktopLog.Append(fmt.Sprintf("second instance activated args=%v cwd=%s", args, workingDir))
		if w := mainWin.Load(); w != nil {
			w.Restore()
			w.Show()
			w.Focus()
		}
	})

	mygo.App.OnWindowAllClosed(func() {
		desktopLog.Append("all windows closed; quitting")
		mygo.App.Quit()
	})

	var (
		readyMs      atomic.Int64
		navMs        atomic.Int64
		loadedMs     atomic.Int64
		targetPrefix atomic.Value
		captureOnce  sync.Once
	)
	targetPrefix.Store("")

	initialURL := bootstrapURL(shellSrv.URL(), shellAuthMgr, "/")
	if opts.mode == "diagnostics" {
		initialURL = bootstrapURL(shellSrv.URL(), shellAuthMgr, "/diagnostics")
	}

	mygo.App.WhenReady(func() {
		if err := mygo.App.Dock.SetIcon(appIconPNG); err != nil {
			desktopLog.Append("WARNING: set dock icon: " + err.Error())
		}
		win := mygo.NewWindow(mainWindowOptions(initialURL))
		if err := win.SetIcon(appIconPNG); err != nil {
			desktopLog.Append("WARNING: set window icon: " + err.Error())
		}
		win.SetWindowButtonsTheme(mygo.ThemeLight)
		mainWin.Store(win)

		win.OnReadyToShow(func() {
			ms := time.Since(startTime).Milliseconds()
			if readyMs.Load() == 0 {
				readyMs.Store(ms)
			}
			desktopLog.Append(fmt.Sprintf("window ready-to-show in %dms", ms))
		})

		page := win.Page()
		page.OnPageTitleUpdated(func(e *mygo.TitleEvent) {
			if !shouldAcceptPageTitle(e.Title) {
				e.PreventDefault()
			}
		})
		page.OnDidFailLoad(func(err *mygo.LoadError) {
			desktopLog.Append(fmt.Sprintf("page load failed code=%d desc=%s url=%s", err.Code, err.Description, err.URL))
		})
		page.OnRenderProcessGone(func(reason string) {
			desktopLog.Append("ERROR: WebView2 render process gone: " + reason)
			_ = page.LoadURL(bootstrapURL(shellSrv.URL(), shellAuthMgr, "/diagnostics"))
		})
		page.OnDidFinishLoad(func() {
			cur := page.URL()
			want, _ := targetPrefix.Load().(string)
			if want == "" || !strings.HasPrefix(cur, want) {
				return
			}
			ms := time.Since(startTime).Milliseconds()
			if loadedMs.Load() == 0 {
				loadedMs.Store(ms)
			}
			desktopLog.Append(fmt.Sprintf("target page loaded in %dms: %s", ms, cur))

			if opts.screenshot == "" && opts.metricsOut == "" {
				return
			}
			captureOnce.Do(func() {
				go func() {
					if opts.mode == "diagnostics" {
						select {
						case <-doctorDone:
						case <-time.After(10 * time.Second):
						}
					}
					if opts.screenshotDelay > 0 {
						time.Sleep(time.Duration(opts.screenshotDelay) * time.Millisecond)
					}
					var shotPath string
					if opts.screenshot != "" {
						if err := os.MkdirAll(filepath.Dir(opts.screenshot), 0o755); err != nil {
							desktopLog.Append("ERROR: mkdir screenshot dir: " + err.Error())
						} else if png, err := win.CapturePage(); err != nil {
							desktopLog.Append("ERROR: CapturePage: " + err.Error())
						} else if err := os.WriteFile(opts.screenshot, png, 0o644); err != nil {
							desktopLog.Append("ERROR: write screenshot: " + err.Error())
						} else {
							shotPath = opts.screenshot
							desktopLog.Append(fmt.Sprintf("saved screenshot (%d bytes) to %s", len(png), shotPath))
						}
					}
					if opts.metricsOut != "" {
						captureMs := time.Since(startTime).Milliseconds()
						shellMem, _ := proc.SampleProcessMemory(os.Getpid())
						shellMem.Name = exeDisplayName()
						wvTree := proc.SampleProcessTreeMemory(page.ProcessID())
						totalWS := shellMem.WorkingSetBytes + wvTree.TotalWorkingSetBytes
						totalPriv := shellMem.PrivateBytes + wvTree.TotalPrivateBytes

						var abpMem, wbMem *proc.MemorySample
						nodeCount := 0
						wbModeLabel := string(backendMode)
						if pid := abpMgr.PID(); pid > 0 {
							if s, err := proc.SampleProcessMemory(pid); err == nil {
								s.Name = "abp.exe"
								abpMem = &s
								totalWS += s.WorkingSetBytes
								totalPriv += s.PrivateBytes
							}
						}
						if backendMode == controlplane.BackendNode {
							wbStatus := wbMgr.Status()
							wbModeLabel = wbStatus.Mode
							if pid := wbMgr.PID(); pid > 0 {
								nodeCount = 1
								if s, err := proc.SampleProcessMemory(pid); err == nil {
									s.Name = "node.exe"
									wbMem = &s
									totalWS += s.WorkingSetBytes
									totalPriv += s.PrivateBytes
								}
							}
						} else {
							cpMu.Lock()
							srv := cpSrv
							cpMu.Unlock()
							if srv != nil && srv.NodeProxy() != nil {
								st := srv.NodeProxy().Status()
								if st.PID > 0 {
									nodeCount = 1
									if s, err := proc.SampleProcessMemory(st.PID); err == nil {
										s.Name = "node.exe"
										wbMem = &s
										totalWS += s.WorkingSetBytes
										totalPriv += s.PrivateBytes
									}
								}
							}
						}
						abpStatus := abpMgr.Status()
						doc := getDoctor()
						rep := metricsReport{
							CapturedAt:         time.Now().UTC().Format(time.RFC3339),
							Mode:               opts.mode,
							BackendMode:        string(backendMode),
							AuthMode:           string(authMode),
							CurrentURL:         page.URL(),
							StartupToReadyMs:   readyMs.Load(),
							StartupToNavMs:     navMs.Load(),
							StartupToLoadedMs:  loadedMs.Load(),
							StartupToCaptureMs: captureMs,
							WorkbenchMode:      wbModeLabel,
							WorkbenchPort:      opts.port,
							AbpDaemonMode:      abpStatus.Mode,
							AbpDaemonPort:      abpStatus.Port,
							NodeProcessCount:   nodeCount,
							RecoveredTaskCount: len(recovery.RecoveredIDs),
							DoctorOK:           doc.OK,
							DoctorExitCode:     doc.ExitCode,
							ScreenshotPath:     shotPath,
							ShellProcess:       shellMem,
							WebView2Tree:       wvTree,
							AbpDaemonProcess:   abpMem,
							WorkbenchProcess:   wbMem,
							TotalWorkingSetMB:  toMB(totalWS),
							TotalPrivateMB:     toMB(totalPriv),
						}
						if err := os.MkdirAll(filepath.Dir(opts.metricsOut), 0o755); err == nil {
							if raw, err := json.MarshalIndent(rep, "", "  "); err == nil {
								_ = os.WriteFile(opts.metricsOut, raw, 0o644)
								desktopLog.Append("wrote metrics report to " + opts.metricsOut)
							}
						}
					}
					if opts.autoExit {
						desktopLog.Append("auto-exit triggered after capture")
						mygo.App.Quit()
					}
				}()
			})
		})

		go func() {
			ctx := context.Background()
			var wg sync.WaitGroup
			// Full diagnostics invokes node --version and ACP adapters. Keep the
			// Go workbench cold path free of Node, including short-lived probes.
			if opts.mode == "diagnostics" || backendMode == controlplane.BackendNode {
				wg.Add(1)
				go func() {
					defer wg.Done()
					refreshDoctor(ctx)
				}()
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				if err := abpMgr.Start(ctx); err != nil {
					desktopLog.Append("abp daemon start warning: " + err.Error())
				}
				writeState()
			}()

			if backendMode == controlplane.BackendNode {
				if err := wbMgr.Start(ctx); err != nil {
					desktopLog.Append("workbench start warning: " + err.Error())
				}
				writeState()
				if opts.mode == "diagnostics" {
					targetPrefix.Store(shellSrv.URL() + "/diagnostics")
					navMs.Store(time.Since(startTime).Milliseconds())
					wg.Wait()
					return
				}
				wg.Wait()
				wbStatus := wbMgr.Status()
				if wbStatus.State == "running" {
					targetPrefix.Store(wbStatus.URL)
					navMs.Store(time.Since(startTime).Milliseconds())
					desktopLog.Append("navigating to node workbench: " + wbStatus.URL)
					_ = page.LoadURL(wbStatus.URL)
				}
				return
			}

			// S1 Go controlplane (go-hybrid or go-only): zero Node startup at launch!
			if reuseExternalGo {
				desktopLog.Append(fmt.Sprintf("reused external go daemon on port %d auth=%s backend=%s", opts.port, extAuthMode, extBackendMode))
			} else {
				srv, startErr := controlplane.Start(controlplane.Config{
					BindHost:        opts.bindHost,
					Port:            opts.port,
					BackendMode:     backendMode,
					ProjectRoot:     sidecar.DiscoverProjectRoot(opts.projectRoot),
					AbpOverride:     opts.abpBin,
					ShellURL:        shellSrv.URL(),
					NodeIdleTimeout: opts.nodeIdleTimeout,
					Auth:            authMgr,
					TaskStore:       store,
					AbpDaemon:       abpMgr,
					Logs:            wbLog,
					Recovery:        recovery,
				})
				if startErr != nil {
					desktopLog.Append("ERROR: start go controlplane: " + startErr.Error())
					wg.Wait()
					return
				}
				cpMu.Lock()
				cpSrv = srv
				cpMu.Unlock()
				wbBaseURLRef.Store(srv.URL())
				desktopLog.Append(fmt.Sprintf("go controlplane started at %s mode=%s auth=%s", srv.URL(), backendMode, authMode))
			}
			writeState()

			if opts.mode == "diagnostics" {
				targetPrefix.Store(shellSrv.URL() + "/diagnostics")
				navMs.Store(time.Since(startTime).Milliseconds())
				wg.Wait()
				return
			}

			base, _ := wbBaseURLRef.Load().(string)
			entryURL, entryErr := resolveWorkbenchEntry(ctx)
			if entryErr != nil {
				desktopLog.Append("ERROR: resolve workbench entry: " + entryErr.Error())
				wg.Wait()
				return
			}
			targetPrefix.Store(base + "/")
			navMs.Store(time.Since(startTime).Milliseconds())
			desktopLog.Append("navigating to go controlplane workbench: " + base + "/")
			_ = page.LoadURL(entryURL)
			wg.Wait()
			debug.FreeOSMemory()
		}()
	})

	mygo.App.OnQuit(func() {
		desktopLog.Append("shutting down desktop shell")
		cpMu.Lock()
		srv := cpSrv
		cpSrv = nil
		cpMu.Unlock()
		if srv != nil {
			srv.Close()
		}
		wbMgr.Stop()
		abpMgr.Stop()
		shellSrv.Close()
		desktopLog.Close()
		wbLog.Close()
		abpLog.Close()
	})

	if err := mygo.App.Run(); err != nil {
		desktopLog.Append("ERROR: mygo run: " + err.Error())
		desktopLog.Close()
		wbLog.Close()
		abpLog.Close()
		log.Fatal(err)
	}
}
