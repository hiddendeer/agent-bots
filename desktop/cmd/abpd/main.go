package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"strings"
	"syscall"
	"time"

	"agent-bots-pi/desktop/internal/auth"
	"agent-bots-pi/desktop/internal/controlplane"
	"agent-bots-pi/desktop/internal/sidecar"
	"agent-bots-pi/desktop/internal/taskstore"
)

func printJSON(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

func cmdServe(args []string) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	host := fs.String("host", "127.0.0.1", "bind host (compat requires loopback)")
	port := fs.Int("port", 8787, "HTTP listen port")
	backendRaw := fs.String("backend", "go-hybrid", "backend mode: go-hybrid or go-only")
	authModeRaw := fs.String("auth-mode", "strict", "auth mode: strict or compat")
	projectRoot := fs.String("project-root", "", "agent-bots-pi repository root")
	stateDir := fs.String("state-dir", sidecar.DefaultStateDir(), "durable state directory")
	abpBin := fs.String("abp-bin", "", "optional path to abp executable")
	idleTimeout := fs.Duration("node-idle-timeout", 5*time.Minute, "idle timeout before reaping lazy Node upstream")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	backendMode, err := controlplane.ParseBackendMode(*backendRaw)
	if err != nil || backendMode == controlplane.BackendNode {
		printJSON(map[string]any{"error": "abpd serve supports go-hybrid or go-only", "code": 2})
		return 2
	}
	authMode, err := auth.ParseMode(*authModeRaw)
	if err != nil {
		printJSON(map[string]any{"error": err.Error(), "code": 2})
		return 2
	}

	token := strings.TrimSpace(os.Getenv("ABP_AUTH_TOKEN"))
	if token == "" {
		token = strings.TrimSpace(os.Getenv("MCP_AUTH_TOKEN"))
	}
	authMgr, err := auth.New(auth.Config{
		Mode:     authMode,
		BindHost: *host,
		Port:     *port,
		Token:    token,
		StateDir: *stateDir,
	})
	if err != nil {
		printJSON(map[string]any{"error": err.Error(), "code": "AUTH_CONFIG_INVALID"})
		return 10
	}

	store, err := taskstore.New(*stateDir)
	if err != nil {
		printJSON(map[string]any{"error": err.Error(), "code": 1})
		return 1
	}
	recovery, err := store.RecoverOnStartup()
	if err != nil {
		printJSON(map[string]any{"error": "task recovery failed: " + err.Error(), "code": 1})
		return 1
	}

	logs := sidecar.NewLogBuffer("")
	abpMgr := sidecar.NewAbpDaemonManager(*abpBin, logs, nil)
	ctx := context.Background()
	_ = abpMgr.Start(ctx)
	defer abpMgr.Stop()

	srv, err := controlplane.Start(controlplane.Config{
		BindHost:        *host,
		Port:            *port,
		BackendMode:     backendMode,
		ProjectRoot:     sidecar.DiscoverProjectRoot(*projectRoot),
		AbpOverride:     *abpBin,
		NodeIdleTimeout: *idleTimeout,
		Auth:            authMgr,
		TaskStore:       store,
		AbpDaemon:       abpMgr,
		Logs:            logs,
		Recovery:        recovery,
	})
	if err != nil {
		printJSON(map[string]any{"error": err.Error(), "code": 1})
		return 1
	}
	defer srv.Close()

	printJSON(map[string]any{
		"ready":       true,
		"pid":         os.Getpid(),
		"url":         srv.URL(),
		"backendMode": string(backendMode),
		"auth":        authMgr.Status(),
		"recovery":    recovery,
	})

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	<-sigCh
	return 0
}

func cmdAuthStatus(args []string) int {
	fs := flag.NewFlagSet("auth status", flag.ContinueOnError)
	stateDir := fs.String("state-dir", sidecar.DefaultStateDir(), "durable state directory")
	_ = fs.Parse(cleanJSONFlags(args))

	tok, host, port, err := auth.ReadTokenFile(*stateDir)
	if err != nil {
		printJSON(map[string]any{"ok": false, "error": err.Error(), "stateDir": *stateDir})
		return 10
	}
	client := &http.Client{Timeout: 5 * time.Second}
	url := fmt.Sprintf("http://%s:%d/api/auth/status", normalizeHost(host), port)
	req, _ := http.NewRequest(http.MethodGet, url, nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := client.Do(req)
	if err != nil {
		printJSON(map[string]any{"ok": false, "error": err.Error(), "host": host, "port": port})
		return 10
	}
	defer resp.Body.Close()
	_, _ = io.Copy(os.Stdout, resp.Body)
	if resp.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func cmdTask(args []string) int {
	if len(args) == 0 {
		printJSON(map[string]any{"error": "expected task subcommand: list, get, or recover"})
		return 2
	}
	sub := args[0]
	rest := cleanJSONFlags(args[1:])
	// Allow positional taskId before or after flags for `abpd task get` (P3 fix).
	var positionalID string
	if sub == "get" {
		flagArgs := make([]string, 0, len(rest))
		for i := 0; i < len(rest); i++ {
			a := rest[i]
			if strings.HasPrefix(a, "-") {
				flagArgs = append(flagArgs, a)
				if !strings.Contains(a, "=") && i+1 < len(rest) && (a == "--state-dir" || a == "-state-dir" || a == "--limit" || a == "-limit") {
					flagArgs = append(flagArgs, rest[i+1])
					i++
				}
				continue
			}
			if positionalID == "" {
				positionalID = a
			}
		}
		rest = flagArgs
	}
	fs := flag.NewFlagSet("task "+sub, flag.ContinueOnError)
	stateDir := fs.String("state-dir", sidecar.DefaultStateDir(), "durable state directory")
	limit := fs.Int("limit", 50, "max tasks for list")
	_ = fs.Parse(rest)

	store, err := taskstore.New(*stateDir)
	if err != nil {
		printJSON(map[string]any{"error": err.Error()})
		return 1
	}
	switch sub {
	case "list":
		tasks, err := store.List(*limit)
		if err != nil {
			printJSON(map[string]any{"error": err.Error()})
			return 1
		}
		printJSON(map[string]any{"tasks": tasks, "dir": store.Dir()})
		return 0
	case "get":
		taskID := positionalID
		if taskID == "" && fs.NArg() > 0 {
			taskID = fs.Arg(0)
		}
		if taskID == "" {
			printJSON(map[string]any{"error": "missing taskId"})
			return 2
		}
		rec, events, err := store.Get(taskID)
		if err != nil {
			printJSON(map[string]any{"error": err.Error()})
			return 1
		}
		printJSON(map[string]any{"task": rec, "events": events})
		return 0
	case "recover":
		rep, err := store.RecoverOnStartup()
		if err != nil {
			printJSON(map[string]any{"error": err.Error()})
			return 1
		}
		printJSON(rep)
		return 0
	default:
		printJSON(map[string]any{"error": "unknown task subcommand: " + sub})
		return 2
	}
}

func cmdProbe(args []string) int {
	fs := flag.NewFlagSet("probe", flag.ContinueOnError)
	stateDir := fs.String("state-dir", sidecar.DefaultStateDir(), "durable state directory")
	engine := fs.String("engine", "mock", "engine: mock, agy-acp, codex-acp")
	probe := fs.String("probe", "read", "probe: read, init, local-status")
	timeout := fs.Int("timeout", 30, "timeout seconds")
	_ = fs.Parse(cleanJSONFlags(args))

	tok, host, port, err := auth.ReadTokenFile(*stateDir)
	if err != nil {
		printJSON(map[string]any{"ok": false, "error": err.Error(), "fix": "Start daemon first: abpd serve --backend go-hybrid"})
		return 10
	}
	payload, _ := json.Marshal(map[string]any{
		"engine":  *engine,
		"probe":   *probe,
		"timeout": *timeout,
	})
	url := fmt.Sprintf("http://%s:%d/api/abp/probe", normalizeHost(host), port)
	req, _ := http.NewRequest(http.MethodPost, url, bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+tok)
	client := &http.Client{Timeout: time.Duration(*timeout+15) * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		printJSON(map[string]any{"ok": false, "error": err.Error(), "fix": "Ensure abpd serve is running"})
		return 10
	}
	defer resp.Body.Close()
	_, _ = io.Copy(os.Stdout, resp.Body)
	if resp.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func cleanJSONFlags(args []string) []string {
	out := make([]string, 0, len(args))
	for _, a := range args {
		if a == "--json" {
			continue
		}
		out = append(out, a)
	}
	return out
}

func normalizeHost(h string) string {
	if h == "" || h == "0.0.0.0" {
		return "127.0.0.1"
	}
	return h
}

func main() {
	debug.SetGCPercent(50)
	debug.SetMemoryLimit(48 << 20)
	if len(os.Args) < 2 {
		printJSON(map[string]any{
			"error":    "expected command: serve, doctor, engine list, auth status, task list|get|recover, probe",
			"commands": []string{"serve", "doctor", "engine list", "auth status", "task list", "task get", "task recover", "probe"},
		})
		os.Exit(2)
	}
	switch os.Args[1] {
	case "serve":
		os.Exit(cmdServe(os.Args[2:]))
	case "doctor":
		res := sidecar.RunDoctor(context.Background(), "")
		printJSON(res)
		os.Exit(res.ExitCode)
	case "engine":
		if len(os.Args) >= 3 && os.Args[2] == "list" {
			res := sidecar.RunEngineList(context.Background(), "")
			printJSON(res)
			os.Exit(res.ExitCode)
		}
		printJSON(map[string]any{"error": "expected: engine list"})
		os.Exit(2)
	case "auth":
		if len(os.Args) >= 3 && os.Args[2] == "status" {
			os.Exit(cmdAuthStatus(os.Args[3:]))
		}
		printJSON(map[string]any{"error": "expected: auth status"})
		os.Exit(2)
	case "task":
		os.Exit(cmdTask(os.Args[2:]))
	case "probe":
		os.Exit(cmdProbe(os.Args[2:]))
	default:
		printJSON(map[string]any{"error": "unknown command: " + os.Args[1]})
		os.Exit(2)
	}
}
