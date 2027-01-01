package controlplane

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"agent-bots-pi/desktop/internal/auth"
	"agent-bots-pi/desktop/internal/taskstore"
)

func TestNodeStartupExit(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node unavailable")
	}
	root := t.TempDir()
	dir := filepath.Join(root, "src", "mcp")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "server.ts"), []byte("console.error('private-marker'); process.exit(7)"), 0600); err != nil {
		t.Fatal(err)
	}
	proxy := NewLazyNodeProxy(root, time.Minute, nil, nil)
	defer proxy.Stop()
	start := time.Now()
	err := proxy.EnsureRunning(context.Background())
	elapsed := time.Since(start)
	t.Logf("startup failure after %v", elapsed)
	if err == nil || !strings.Contains(err.Error(), "Node") || strings.Contains(err.Error(), "private-marker") || elapsed > 3*time.Second {
		t.Fatalf("unexpected startup error %v", err)
	}
}

func TestProjectSnapshotAndPickerAuth(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, ".runtime", "mcp-tasks")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(file string, data any) {
		raw, err := json.Marshal(data)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(file, raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(root, ".runtime", "projects.json"), []any{map[string]any{"id": "p", "rootPath": root}})
	write(filepath.Join(dir, "old.json"), map[string]any{"taskId": "old", "workspaceDir": filepath.ToSlash(root)})
	for _, mode := range []BackendMode{BackendGoOnly, BackendGoHybrid} {
		authMgr, err := auth.New(auth.Config{Mode: auth.ModeStrict, Token: "test", BindHost: "127.0.0.1"})
		if err != nil {
			t.Fatal(err)
		}
		store, err := taskstore.New(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		srv, err := Start(Config{BackendMode: mode, Auth: authMgr, ProjectRoot: root, TaskStore: store})
		if err != nil {
			t.Fatal(err)
		}
		defer srv.Close()
		req, _ := http.NewRequest(http.MethodGet, srv.URL()+"/api/projects", nil)
		req.Header.Set("Authorization", "Bearer test")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var payload struct{ Projects []map[string]any }
		err = json.NewDecoder(resp.Body).Decode(&payload)
		resp.Body.Close()
		if err != nil || len(payload.Projects) != 1 || payload.Projects[0]["id"] != "p" {
			t.Fatalf("unexpected project response %v %v", payload, err)
		}
		if dir, err := srv.reader.projectDirectory("p"); err != nil || dir != root {
			t.Fatalf("associated directory: %q, %v", dir, err)
		}
		for _, tc := range []struct {
			id      string
			desktop bool
			want    int
		}{{"p", false, 403}, {"missing", true, 404}} {
			req, _ := http.NewRequest(http.MethodPost, srv.URL()+"/api/projects/"+tc.id+"/open-folder", strings.NewReader(`{"rootPath":"ignored"}`))
			req.Header.Set("Authorization", "Bearer test")
			if tc.desktop {
				req.Header.Set("X-Guse-Desktop", "webview")
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if mode == BackendGoOnly {
				tc.want = 403
			}
			if resp.StatusCode != tc.want {
				t.Fatalf("open returned %d, want %d", resp.StatusCode, tc.want)
			}
		}
		snap := srv.reader.SnapshotPayload(string(mode), "strict")
		if len(snap["projects"].([]map[string]any)) != 1 || snap["tasks"].([]map[string]any)[0]["projectId"] != "p" {
			t.Fatal("missing projects or legacy binding in snapshot")
		}
		resp, err = http.Post(srv.URL()+"/api/projects/pick-folder", "application/json", nil)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized || (srv.NodeProxy() != nil && srv.NodeProxy().Status().Starts != 0) {
			t.Fatal("picker must require authentication and snapshot must not start Node")
		}
	}
}

func TestLegacyProjectsReadOnly(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, ".runtime")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "projects.json")
	raw, err := json.Marshal([]map[string]any{
		{"id": "previous", "cwd": root, "branch": "main", "owner": "manager", "members": []any{
			map[string]any{"botId": "b", "duty": "review"},
		}},
		{"id": "modern", "rootPath": dir, "cwd": root, "members": []any{
			map[string]any{"botId": "b", "permission": "read-write"},
		}},
		{"id": "missing"}, {"id": "relative", "cwd": "."}, {"id": "offline", "cwd": filepath.Join(root, "offline")},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	reader := NewRuntimeReader(root)
	projects := reader.Projects()
	if len(projects) != 5 || projects[0]["rootPath"] != root || projects[1]["rootPath"] != dir ||
		projects[0]["git"].(map[string]any)["branch"] != "main" || projects[0]["ownerName"] != "manager" {
		t.Fatalf("wrong project projection: %v", projects)
	}
	for i, permission := range []string{"read-only", "read-write"} {
		member := projects[i]["members"].([]any)[0].(map[string]any)
		if member["permission"] != permission {
			t.Fatal("unexpected permission", member)
		}
	}
	if got, err := reader.projectDirectory("previous"); err != nil || got != root {
		t.Fatalf("legacy path: %s %v", got, err)
	}
	for _, p := range projects[2:] {
		if _, err := reader.projectDirectory(p["id"].(string)); err == nil || p["directoryUnavailable"] != true {
			t.Fatal("unsafe path accepted", p)
		}
	}
	if after, err := os.ReadFile(path); err != nil || string(after) != string(raw) {
		t.Fatal("reading must not migrate projects.json")
	}
}

func TestOfficeRosterInitialization(t *testing.T) {
	root := t.TempDir()
	for _, mode := range []BackendMode{BackendGoHybrid, BackendGoOnly} {
		s := &Server{cfg: Config{BackendMode: mode}, reader: NewRuntimeReader(root)}
		for _, path := range []string{"/api/bots", "/api/bots?initialize=1"} {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			wantSnapshot := mode == BackendGoOnly || path == "/api/bots"
			if s.handleReadOnlySnapshotRoute(httptest.NewRecorder(), req, req.URL.Path) != wantSnapshot {
				t.Fatalf("unexpected roster routing for %s %s", mode, path)
			}
		}
	}
}

func TestGoOnlyAuthDegradeAndDurableTaskGet(t *testing.T) {
	stateDir := t.TempDir()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, ".runtime", "mcp-tasks"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(root, ".runtime", "bots.json"), []byte(`[{"id":"b1","name":"Bot","enabled":true}]`), 0o644)
	_ = os.WriteFile(filepath.Join(root, ".runtime", "lobby.json"), []byte(`[]`), 0o644)
	_ = os.WriteFile(filepath.Join(root, ".runtime", "memories.json"), []byte(`[]`), 0o644)
	_ = os.WriteFile(filepath.Join(root, ".runtime", "marketplace.json"), []byte(`{"packages":[],"experiencePrs":[]}`), 0o644)

	authMgr, err := auth.New(auth.Config{Mode: auth.ModeStrict, BindHost: "127.0.0.1", StateDir: stateDir})
	if err != nil {
		t.Fatal(err)
	}
	store, err := taskstore.New(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	_ = store.Upsert(taskstore.TaskRecord{
		TaskID:   "orphaned-1",
		Engine:   "mock",
		Probe:    "read",
		Mode:     "readonly",
		State:    taskstore.StateRunning,
		ExitCode: -1,
	})
	recRep, err := store.RecoverOnStartup()
	if err != nil || len(recRep.RecoveredIDs) != 1 {
		t.Fatalf("unexpected recovery: %+v err=%v", recRep, err)
	}

	srv, err := Start(Config{
		BindHost:    "127.0.0.1",
		Port:        0,
		BackendMode: BackendGoOnly,
		ProjectRoot: root,
		Auth:        authMgr,
		TaskStore:   store,
		Recovery:    recRep,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	tok, _, _, err := auth.ReadTokenFile(stateDir)
	if err != nil {
		t.Fatal(err)
	}

	// Unauthenticated /api/overview -> 401
	resp, err := http.Get(srv.URL() + "/api/overview")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", resp.StatusCode)
	}

	// Cross-site Origin -> 403
	req, _ := http.NewRequest(http.MethodGet, srv.URL()+"/api/overview", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Origin", "https://evil.example")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", resp.StatusCode)
	}

	// Authorized read -> 200
	req, _ = http.NewRequest(http.MethodGet, srv.URL()+"/api/overview", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for authorized overview, got %d", resp.StatusCode)
	}

	// Write route in go-only -> 503 NODE_BACKEND_DISABLED
	req, _ = http.NewRequest(http.MethodPost, srv.URL()+"/api/tasks", strings.NewReader(`{"requirement":"hi"}`))
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var errBody map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&errBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable || errBody["code"] != CodeNodeBackendDisabled {
		t.Fatalf("expected 503 NODE_BACKEND_DISABLED, got %d %+v", resp.StatusCode, errBody)
	}

	// Recovered durable task is queryable even without live daemon
	req, _ = http.NewRequest(http.MethodGet, srv.URL()+"/api/abp/tasks/orphaned-1", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var taskBody struct {
		Source string               `json:"source"`
		Result taskstore.TaskRecord `json:"result"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&taskBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || taskBody.Source != "durable-store" || taskBody.Result.State != taskstore.StateAborted || !taskBody.Result.Recovered {
		t.Fatalf("unexpected durable task response: code=%d %+v", resp.StatusCode, taskBody)
	}
}

func TestLazyNodeProxySingleflightAndIdleReap(t *testing.T) {
	var starts atomic.Int32
	var cleanups atomic.Int32
	var activeTasks atomic.Int32

	p := NewLazyNodeProxy("", 300*time.Millisecond, nil, nil)
	p.startFunc = func(ctx context.Context) (int, string, func(), error) {
		starts.Add(1)
		time.Sleep(80 * time.Millisecond) // widen window for concurrent callers
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api/overview" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"counts": map[string]any{"running": activeTasks.Load()},
				})
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("proxied:" + r.Header.Get("Authorization")))
		}))
		u, _ := url.Parse(upstream.URL)
		port, _ := strconv.Atoi(u.Port())
		return port, "tok-secret", func() {
			cleanups.Add(1)
			upstream.Close()
		}, nil
	}
	defer p.Stop()

	// Concurrent 3 calls -> exactly 1 upstream start.
	var wg sync.WaitGroup
	for i := 0; i < 3; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := httptest.NewRecorder()
			p.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/tasks", nil))
			if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Bearer tok-secret") {
				t.Errorf("unexpected proxy response: %d %s", rec.Code, rec.Body.String())
			}
		}()
	}
	wg.Wait()
	if got := starts.Load(); got != 1 {
		t.Fatalf("expected singleflight start count 1, got %d", got)
	}

	// While running task reported active, idle reaper must NOT reap.
	activeTasks.Store(1)
	time.Sleep(420 * time.Millisecond)
	p.maybeReapIdle()
	if !p.IsRunning() {
		t.Fatalf("expected upstream kept alive while activeTasks=1")
	}

	// Once tasks complete and idle timeout passes, reaper reaps cleanly.
	activeTasks.Store(0)
	time.Sleep(420 * time.Millisecond)
	p.maybeReapIdle()
	if p.IsRunning() || cleanups.Load() != 1 || p.Status().IdleReaps != 1 {
		t.Fatalf("expected upstream reaped cleanly, running=%v cleanups=%d status=%+v", p.IsRunning(), cleanups.Load(), p.Status())
	}
}

func TestGoHybridSSEHandoverOnLazyNodeStart(t *testing.T) {
	stateDir := t.TempDir()
	root := t.TempDir()
	_ = os.MkdirAll(filepath.Join(root, ".runtime", "mcp-tasks"), 0o755)
	_ = os.WriteFile(filepath.Join(root, ".runtime", "bots.json"), []byte(`[]`), 0o644)
	_ = os.WriteFile(filepath.Join(root, ".runtime", "lobby.json"), []byte(`[]`), 0o644)

	authMgr, err := auth.New(auth.Config{Mode: auth.ModeStrict, BindHost: "127.0.0.1", StateDir: stateDir})
	if err != nil {
		t.Fatal(err)
	}
	store, err := taskstore.New(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	srv, err := Start(Config{
		BindHost:        "127.0.0.1",
		Port:            0,
		BackendMode:     BackendGoHybrid,
		ProjectRoot:     root,
		NodeIdleTimeout: 5 * time.Second,
		Auth:            authMgr,
		TaskStore:       store,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/events" {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("event: live_node\ndata: {\"from\":\"node\"}\n\n"))
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()
	uu, _ := url.Parse(upstream.URL)
	uport, _ := strconv.Atoi(uu.Port())
	srv.NodeProxy().startFunc = func(ctx context.Context) (int, string, func(), error) {
		return uport, "tok-live", func() {}, nil
	}

	tok, _, _, _ := auth.ReadTokenFile(stateDir)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	sseReq, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL()+"/api/events", nil)
	sseReq.Header.Set("Authorization", "Bearer "+tok)
	sseResp, err := http.DefaultClient.Do(sseReq)
	if err != nil {
		t.Fatal(err)
	}
	defer sseResp.Body.Close()

	// Trigger lazy Node start from another request while readonly SSE is open.
	doneRead := make(chan string, 1)
	go func() {
		var buf strings.Builder
		sc := bufio.NewScanner(sseResp.Body)
		for sc.Scan() {
			buf.WriteString(sc.Text() + "\n")
		}
		doneRead <- buf.String()
	}()
	time.Sleep(80 * time.Millisecond)
	writeReq, _ := http.NewRequest(http.MethodPost, srv.URL()+"/api/tasks", strings.NewReader(`{}`))
	writeReq.Header.Set("Authorization", "Bearer "+tok)
	wResp, err := http.DefaultClient.Do(writeReq)
	if err != nil {
		t.Fatal(err)
	}
	wResp.Body.Close()

	select {
	case content := <-doneRead:
		if !strings.Contains(content, `"reconnect":true`) || !strings.Contains(content, "retry: 300") {
			t.Fatalf("expected reconnect handover event, got: %s", content)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("readonly SSE did not close on lazy Node startup")
	}

	// Reconnecting /api/events now hits live Node SSE directly.
	reReq, _ := http.NewRequest(http.MethodGet, srv.URL()+"/api/events", nil)
	reReq.Header.Set("Authorization", "Bearer "+tok)
	reResp, err := http.DefaultClient.Do(reReq)
	if err != nil {
		t.Fatal(err)
	}
	defer reResp.Body.Close()
	sc := bufio.NewScanner(reResp.Body)
	var live strings.Builder
	for sc.Scan() {
		live.WriteString(sc.Text() + "\n")
	}
	if !strings.Contains(live.String(), "event: live_node") {
		t.Fatalf("expected live Node SSE after reconnect, got: %s", live.String())
	}
}

func TestLazyNodeProxyFailClosedAndPausedInfraGuard(t *testing.T) {
	var overviewStatus atomic.Int32
	var pausedInfra atomic.Int32
	overviewStatus.Store(http.StatusInternalServerError)

	p := NewLazyNodeProxy("", 150*time.Millisecond, nil, nil)
	p.startFunc = func(ctx context.Context) (int, string, func(), error) {
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api/overview" {
				st := int(overviewStatus.Load())
				if st != http.StatusOK {
					w.WriteHeader(st)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"counts": map[string]any{"running": 0, "pausedInfra": pausedInfra.Load()},
				})
				return
			}
			w.WriteHeader(http.StatusOK)
		}))
		u, _ := url.Parse(upstream.URL)
		port, _ := strconv.Atoi(u.Port())
		return port, "tok", upstream.Close, nil
	}
	defer p.Stop()

	if err := p.EnsureRunning(context.Background()); err != nil {
		t.Fatal(err)
	}
	time.Sleep(220 * time.Millisecond)
	p.maybeReapIdle()
	if !p.IsRunning() {
		t.Fatal("expected fail-closed: upstream must NOT be reaped when /api/overview returns 500")
	}

	overviewStatus.Store(http.StatusOK)
	pausedInfra.Store(1)
	time.Sleep(220 * time.Millisecond)
	p.maybeReapIdle()
	if !p.IsRunning() {
		t.Fatal("expected upstream kept alive while pausedInfra=1")
	}

	pausedInfra.Store(0)
	time.Sleep(220 * time.Millisecond)
	p.maybeReapIdle()
	if p.IsRunning() {
		t.Fatal("expected upstream reaped once overview is 200 and active counts are 0")
	}
}

func TestAuthTicketEndpointForExternalReuse(t *testing.T) {
	stateDir := t.TempDir()
	authMgr, _ := auth.New(auth.Config{Mode: auth.ModeStrict, BindHost: "127.0.0.1", StateDir: stateDir})
	store, _ := taskstore.New(stateDir)
	srv, err := Start(Config{
		BindHost:    "127.0.0.1",
		Port:        0,
		BackendMode: BackendGoOnly,
		Auth:        authMgr,
		TaskStore:   store,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	tok, _, _, _ := auth.ReadTokenFile(stateDir)
	ticket, err := auth.RequestBootstrapTicket(context.Background(), srv.URL(), tok, "/")
	if err != nil || ticket == "" {
		t.Fatalf("RequestBootstrapTicket failed: %v", err)
	}
	noRedirect := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := noRedirect.Get(srv.URL() + "/api/auth/bootstrap?ticket=" + ticket)
	if err != nil {
		t.Fatal(err)
	}
	cookies := resp.Cookies()
	resp.Body.Close()
	if resp.StatusCode != http.StatusFound || len(cookies) == 0 {
		t.Fatalf("expected 302 with cookie, got %d cookies=%d", resp.StatusCode, len(cookies))
	}
	req, _ := http.NewRequest(http.MethodGet, srv.URL()+"/api/auth/status", nil)
	req.AddCookie(cookies[0])
	stResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	stResp.Body.Close()
	if stResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 using bootstrapped cookie, got %d", stResp.StatusCode)
	}
}

func TestStaticServingRemovesLegacyAndRequiresDist(t *testing.T) {
	stateDir := t.TempDir()
	root := t.TempDir()
	webDir := filepath.Join(root, "web")
	if err := os.MkdirAll(webDir, 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<html>legacy</html>"), 0o644)
	_ = os.WriteFile(filepath.Join(webDir, "app.js"), []byte("console.log('legacy');"), 0o644)
	_ = os.WriteFile(filepath.Join(webDir, "app.css"), []byte("body{}"), 0o644)

	authMgr, err := auth.New(auth.Config{Mode: auth.ModeStrict, BindHost: "127.0.0.1", StateDir: stateDir})
	if err != nil {
		t.Fatal(err)
	}
	store, err := taskstore.New(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	srv, err := Start(Config{
		BindHost:    "127.0.0.1",
		Port:        0,
		BackendMode: BackendGoOnly,
		ProjectRoot: root,
		Auth:        authMgr,
		TaskStore:   store,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	// Without web/dist/index.html, "/" and "/index.html" must return 503 WORKBENCH_DIST_MISSING (no fallback to legacy).
	for _, p := range []string{"/", "/index.html"} {
		resp, err := http.Get(srv.URL() + p)
		if err != nil {
			t.Fatal(err)
		}
		var body map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusServiceUnavailable || body["code"] != "WORKBENCH_DIST_MISSING" || body["cli"] != "bun run build:web" {
			t.Fatalf("GET %s without dist: expected 503 WORKBENCH_DIST_MISSING, got %d %+v", p, resp.StatusCode, body)
		}
	}
	for _, p := range []string{"/legacy", "/app.js", "/app.css"} {
		resp, err := http.Get(srv.URL() + p)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("GET %s without dist: expected 404, got %d", p, resp.StatusCode)
		}
	}

	// Once web/dist assets exist, "/" and "/workbench.js" return 200 with dist contents, while legacy routes remain 404.
	distDir := filepath.Join(webDir, "dist")
	if err := os.MkdirAll(distDir, 0o755); err != nil {
		t.Fatal(err)
	}
	wantHTML := "<html>dist-workbench</html>"
	wantJS := "console.log('dist');"
	_ = os.WriteFile(filepath.Join(distDir, "index.html"), []byte(wantHTML), 0o644)
	_ = os.WriteFile(filepath.Join(distDir, "workbench.js"), []byte(wantJS), 0o644)

	resp, err := http.Get(srv.URL() + "/")
	if err != nil {
		t.Fatal(err)
	}
	var gotHTML strings.Builder
	buf := make([]byte, 256)
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			gotHTML.Write(buf[:n])
		}
		if rerr != nil {
			break
		}
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || gotHTML.String() != wantHTML {
		t.Fatalf("GET / with dist: expected 200 %q, got %d %q", wantHTML, resp.StatusCode, gotHTML.String())
	}

	jsResp, err := http.Get(srv.URL() + "/workbench.js")
	if err != nil {
		t.Fatal(err)
	}
	jsResp.Body.Close()
	if jsResp.StatusCode != http.StatusOK {
		t.Fatalf("GET /workbench.js with dist: expected 200, got %d", jsResp.StatusCode)
	}

	for _, p := range []string{"/legacy", "/app.js", "/app.css"} {
		resp, err := http.Get(srv.URL() + p)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("GET %s with dist: expected 404, got %d", p, resp.StatusCode)
		}
	}

	// Verify /avatars/* and /assets/* image static serving and traversal guards.
	if err := os.MkdirAll(filepath.Join(distDir, "avatars"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(distDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(distDir, "avatars", "avatar-01.webp"), []byte("RIFFmockwebp"), 0o644)
	_ = os.WriteFile(filepath.Join(distDir, "assets", "avatar-02.png"), []byte("\x89PNGmock"), 0o644)
	_ = os.WriteFile(filepath.Join(distDir, "avatars", "secret.json"), []byte("{}"), 0o644)

	for _, tc := range []struct {
		path string
		ct   string
	}{
		{"/avatars/avatar-01.webp", "image/webp"},
		{"/assets/avatar-02.png", "image/png"},
	} {
		r, err := http.Get(srv.URL() + tc.path)
		if err != nil {
			t.Fatal(err)
		}
		etag := r.Header.Get("ETag")
		cc := r.Header.Get("Cache-Control")
		r.Body.Close()
		if r.StatusCode != http.StatusOK || r.Header.Get("Content-Type") != tc.ct || etag == "" || cc != "public, max-age=3600" {
			t.Fatalf("GET %s: expected 200 %q with ETag and max-age=3600, got %d %q etag=%q cc=%q", tc.path, tc.ct, r.StatusCode, r.Header.Get("Content-Type"), etag, cc)
		}
		reReq, _ := http.NewRequest(http.MethodGet, srv.URL()+tc.path, nil)
		reReq.Header.Set("If-None-Match", etag)
		r2, err := http.DefaultClient.Do(reReq)
		if err != nil {
			t.Fatal(err)
		}
		r2.Body.Close()
		if r2.StatusCode != http.StatusNotModified {
			t.Fatalf("GET %s with If-None-Match: expected 304, got %d", tc.path, r2.StatusCode)
		}
	}
	for _, p := range []string{"/avatars/avatar-99.webp", "/avatars/../index.html", "/avatars/secret.json"} {
		r, err := http.Get(srv.URL() + p)
		if err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		if r.StatusCode != http.StatusNotFound {
			t.Fatalf("GET %s: expected 404, got %d", p, r.StatusCode)
		}
	}

	hr, err := http.Get(srv.URL() + "/health")
	if err != nil {
		t.Fatal(err)
	}
	var hBody map[string]any
	_ = json.NewDecoder(hr.Body).Decode(&hBody)
	hr.Body.Close()
	if hr.StatusCode != http.StatusOK || hBody["staticAvatars"] != true {
		t.Fatalf("GET /health: expected staticAvatars=true, got %d %+v", hr.StatusCode, hBody)
	}
}
