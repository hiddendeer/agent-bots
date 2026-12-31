package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"

	"agent-bots-pi/desktop/internal/proc"
	"agent-bots-pi/desktop/internal/shellserver"
	"agent-bots-pi/desktop/internal/sidecar"
)

const (
	appName    = "PiWorkbenchDesktop"
	appVersion = "0.1.0-mvp"
)

type cliOptions struct {
	port            int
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
	CurrentURL         string                `json:"currentUrl"`
	StartupToReadyMs   int64                 `json:"startupToReadyMs"`
	StartupToNavMs     int64                 `json:"startupToNavMs"`
	StartupToLoadedMs  int64                 `json:"startupToLoadedMs"`
	StartupToCaptureMs int64                 `json:"startupToCaptureMs"`
	WorkbenchMode      string                `json:"workbenchMode"`
	WorkbenchPort      int                   `json:"workbenchPort"`
	AbpDaemonMode      string                `json:"abpDaemonMode"`
	AbpDaemonPort      int                   `json:"abpDaemonPort"`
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
	fs := flag.NewFlagSet(appName, flag.ContinueOnError)
	opts := cliOptions{}
	fs.IntVar(&opts.port, "port", sidecar.DefaultWorkbenchPort, "agent-bots-pi workbench loopback port")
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

func main() {
	startTime := time.Now()
	opts := parseFlags(os.Args[1:])

	mygo.App.SetName(appName)
	mygo.App.SetVersion(appVersion)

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

	desktopLog.Append(fmt.Sprintf("starting %s v%s mode=%s port=%d pid=%d", appName, appVersion, opts.mode, opts.port, os.Getpid()))

	var (
		doctorMu     sync.RWMutex
		latestDoctor = sidecar.DoctorResult{CLI: "abp doctor --json", SummaryCards: sidecar.BuildSummaryCards(nil)}
		doctorDone   = make(chan struct{})
		doctorOnce   sync.Once
		shellURLRef  atomic.Value
		abpMgr       *sidecar.AbpDaemonManager
		wbMgr        *sidecar.WorkbenchManager
		mainWin      atomic.Pointer[mygo.Window]
	)
	shellURLRef.Store("")

	writeState := func() {
		shellURL, _ := shellURLRef.Load().(string)
		if shellURL == "" {
			return
		}
		var abpHome, abpMode, wbMode string
		var wbPort int
		if abpMgr != nil {
			s := abpMgr.Status()
			abpHome = s.AbpHome
			abpMode = s.Mode
		}
		if wbMgr != nil {
			s := wbMgr.Status()
			wbPort = s.Port
			wbMode = s.Mode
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
		DoctorFn:   getDoctor,
		RefreshFn:  refreshDoctor,
		Workbench:  wbMgr,
		AbpDaemon:  abpMgr,
		DesktopLog: desktopLog,
		AppVersion: appVersion,
		StartTime:  startTime,
		ProbeFn: func(ctx context.Context, engine, probe string, timeout int) (sidecar.ProbeResult, error) {
			return sidecar.RunReadonlyProbe(ctx, opts.abpBin, abpMgr.ActiveHome(), engine, probe, timeout)
		},
		RestartFn: func(ctx context.Context, target string) error {
			switch target {
			case "abp":
				return abpMgr.Restart(ctx)
			case "workbench":
				return wbMgr.Restart(ctx)
			default:
				_ = abpMgr.Restart(ctx)
				return wbMgr.Restart(ctx)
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

	initialURL := shellSrv.URL() + "/"
	if opts.mode == "diagnostics" {
		initialURL = shellSrv.URL() + "/diagnostics"
	}

	mygo.App.WhenReady(func() {
		win := mygo.NewWindow(mygo.WindowOptions{
			Title:           "Pi 协作工作台",
			URL:             initialURL,
			Width:           1360,
			Height:          860,
			MinWidth:        960,
			MinHeight:       640,
			StateKey:        "main",
			BackgroundColor: "#f6f7f9",
		})
		mainWin.Store(win)

		menu := mygo.NewMenu([]*mygo.MenuItem{
			{
				Label: "工作台",
				Submenu: []*mygo.MenuItem{
					{
						Label:       "打开工作台首页",
						Accelerator: "CmdOrCtrl+1",
						Click: func(*mygo.MenuItem, *mygo.Window) {
							s := wbMgr.Status()
							if s.State == "running" {
								_ = win.Page().LoadURL(s.URL)
							} else {
								_ = win.Page().LoadURL(shellSrv.URL() + "/")
							}
						},
					},
					{
						Label:       "诊断与 CLI 状态",
						Accelerator: "CmdOrCtrl+2",
						Click: func(*mygo.MenuItem, *mygo.Window) {
							_ = win.Page().LoadURL(shellSrv.URL() + "/diagnostics")
						},
					},
					{Type: mygo.MenuItemSeparator},
					{Label: "退出", Role: mygo.RoleQuit},
				},
			},
			{
				Label: "视图",
				Submenu: []*mygo.MenuItem{
					{Label: "刷新", Role: mygo.RoleReload},
					{Label: "强制刷新", Role: mygo.RoleForceReload},
					{Label: "开发者工具", Role: mygo.RoleToggleDevTools},
				},
			},
		})
		win.SetMenu(menu)

		win.OnReadyToShow(func() {
			ms := time.Since(startTime).Milliseconds()
			if readyMs.Load() == 0 {
				readyMs.Store(ms)
			}
			desktopLog.Append(fmt.Sprintf("window ready-to-show in %dms", ms))
		})

		page := win.Page()
		page.OnDidFailLoad(func(err *mygo.LoadError) {
			desktopLog.Append(fmt.Sprintf("page load failed code=%d desc=%s url=%s", err.Code, err.Description, err.URL))
		})
		page.OnRenderProcessGone(func(reason string) {
			desktopLog.Append("ERROR: WebView2 render process gone: " + reason)
			_ = page.LoadURL(shellSrv.URL() + "/diagnostics")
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
						shellMem.Name = "pi-workbench-desktop.exe"
						wvTree := proc.SampleProcessTreeMemory(page.ProcessID())
						totalWS := shellMem.WorkingSetBytes + wvTree.TotalWorkingSetBytes
						totalPriv := shellMem.PrivateBytes + wvTree.TotalPrivateBytes

						var abpMem, wbMem *proc.MemorySample
						if pid := abpMgr.PID(); pid > 0 {
							if s, err := proc.SampleProcessMemory(pid); err == nil {
								s.Name = "abp.exe"
								abpMem = &s
								totalWS += s.WorkingSetBytes
								totalPriv += s.PrivateBytes
							}
						}
						if pid := wbMgr.PID(); pid > 0 {
							if s, err := proc.SampleProcessMemory(pid); err == nil {
								s.Name = "node.exe"
								wbMem = &s
								totalWS += s.WorkingSetBytes
								totalPriv += s.PrivateBytes
							}
						}
						abpStatus := abpMgr.Status()
						wbStatus := wbMgr.Status()
						doc := getDoctor()
						rep := metricsReport{
							CapturedAt:         time.Now().UTC().Format(time.RFC3339),
							Mode:               opts.mode,
							CurrentURL:         page.URL(),
							StartupToReadyMs:   readyMs.Load(),
							StartupToNavMs:     navMs.Load(),
							StartupToLoadedMs:  loadedMs.Load(),
							StartupToCaptureMs: captureMs,
							WorkbenchMode:      wbStatus.Mode,
							WorkbenchPort:      wbStatus.Port,
							AbpDaemonMode:      abpStatus.Mode,
							AbpDaemonPort:      abpStatus.Port,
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
			wg.Add(2)
			go func() {
				defer wg.Done()
				refreshDoctor(ctx)
			}()
			go func() {
				defer wg.Done()
				if err := abpMgr.Start(ctx); err != nil {
					desktopLog.Append("abp daemon start warning: " + err.Error())
				}
				writeState()
				if err := wbMgr.Start(ctx); err != nil {
					desktopLog.Append("workbench start warning: " + err.Error())
				}
				writeState()
			}()

			if opts.mode == "diagnostics" {
				target := shellSrv.URL() + "/diagnostics"
				targetPrefix.Store(target)
				navMs.Store(time.Since(startTime).Milliseconds())
				_ = page.LoadURL(target)
				wg.Wait()
				return
			}

			wg.Wait()
			wbStatus := wbMgr.Status()
			if wbStatus.State == "running" {
				targetPrefix.Store(wbStatus.URL)
				navMs.Store(time.Since(startTime).Milliseconds())
				desktopLog.Append("navigating to workbench: " + wbStatus.URL)
				_ = page.LoadURL(wbStatus.URL)
			} else {
				desktopLog.Append("workbench not ready; staying on recovery page state=" + wbStatus.State)
			}
		}()
	})

	mygo.App.OnQuit(func() {
		desktopLog.Append("shutting down desktop shell")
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
