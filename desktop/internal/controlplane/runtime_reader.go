package controlplane

import (
	"bufio"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// RuntimeReader reads existing `.runtime/` JSON files strictly read-only without
// mutating formats or reading/exposing secrets from `.env`.
type RuntimeReader struct {
	projectRoot string
}

// NewRuntimeReader creates a read-only reader rooted at projectRoot.
func NewRuntimeReader(projectRoot string) *RuntimeReader {
	return &RuntimeReader{projectRoot: projectRoot}
}

func (r *RuntimeReader) readPublicEnv() map[string]string {
	out := map[string]string{
		"LLM_PROVIDER":       "local",
		"LLM_MODEL":          "configured",
		"LLM_THINKING_LEVEL": "medium",
		"WORKER_EXECUTOR":    "process",
	}
	if r.projectRoot == "" {
		return out
	}
	f, err := os.Open(filepath.Join(r.projectRoot, ".env"))
	if err != nil {
		return out
	}
	defer f.Close()
	allowed := map[string]bool{
		"LLM_PROVIDER":       true,
		"LLM_MODEL":          true,
		"LLM_THINKING_LEVEL": true,
		"WORKER_EXECUTOR":    true,
	}
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		if !allowed[k] {
			continue
		}
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		if v != "" {
			out[k] = v
		}
	}
	return out
}

func (r *RuntimeReader) readJSONFile(rel string, dst any) bool {
	if r.projectRoot == "" {
		return false
	}
	raw, err := os.ReadFile(filepath.Join(r.projectRoot, ".runtime", rel))
	if err != nil {
		return false
	}
	return json.Unmarshal(raw, dst) == nil
}

func localProjectPath(root string) bool {
	return filepath.IsAbs(root) && len(filepath.VolumeName(root)) <= 2 && !strings.ContainsRune(root, 0)
}

func projectPath(project map[string]any) string {
	root, _ := project["rootPath"].(string)
	if strings.TrimSpace(root) == "" {
		root, _ = project["cwd"].(string)
	}
	return root
}

func validProjectDirectory(root string) bool {
	if !localProjectPath(root) {
		return false
	}
	dir, err := filepath.EvalSymlinks(root)
	if err != nil || !strings.EqualFold(dir, filepath.Clean(root)) {
		return false
	}
	info, err := os.Stat(dir)
	return err == nil && info.IsDir()
}

func (r *RuntimeReader) projectDirectory(id string) (string, error) {
	var records []map[string]any
	if r.readJSONFile("projects.json", &records) {
		for _, p := range records {
			if p["id"] == id && validProjectDirectory(projectPath(p)) {
				return filepath.Clean(projectPath(p)), nil
			}
		}
	}
	return "", errors.New("项目未关联或目录已变化，请重新选择项目")
}

// Mirror project-store.ts on the cold path. The maps belong to this read only.
func (r *RuntimeReader) Projects() []map[string]any {
	var records []map[string]any
	if !r.readJSONFile("projects.json", &records) || records == nil {
		return []map[string]any{}
	}
	for _, project := range records {
		root := projectPath(project)
		project["rootPath"] = root
		if name, _ := project["name"].(string); name == "" {
			project["name"] = "未命名项目"
			if root != "" {
				project["name"] = filepath.Base(root)
			}
		}
		if project["git"] == nil {
			branch, _ := project["branch"].(string)
			repo, _ := project["repo"].(string)
			project["git"] = map[string]any{"isGitRepo": branch != "" || repo != "", "branch": branch}
		}
		if project["ownerName"] == nil {
			project["ownerName"] = project["owner"]
		}
		if project["leadBotId"] == nil {
			project["leadBotId"] = project["lead"]
		}
		members, ok := project["members"].([]any)
		if !ok {
			project["members"] = []any{}
		}
		for _, item := range members {
			if m, ok := item.(map[string]any); ok {
				if m["permission"] != "read-write" {
					m["permission"] = "read-only"
				}
				if m["roleInProject"] == nil {
					m["roleInProject"] = m["duty"]
				}
			}
		}
		if validProjectDirectory(root) {
			if entries, err := os.ReadDir(root); err == nil {
				project["isEmpty"] = len(entries) == 0 || (len(entries) == 1 && entries[0].Name() == ".git")
				continue
			}
		}
		project["isEmpty"], project["directoryUnavailable"] = true, true
	}
	return records
}

func attachProject(task map[string]any, records []map[string]any) {
	if id, _ := task["projectId"].(string); id != "" {
		return
	}
	dir, _ := task["workspaceDir"].(string)
	if dir == "" {
		return
	}
	for _, p := range records {
		root, _ := p["rootPath"].(string)
		if localProjectPath(root) && strings.EqualFold(filepath.Clean(dir), filepath.Clean(root)) {
			task["projectId"] = p["id"]
			return
		}
	}
}

// Tasks reads up to limit tasks from `.runtime/mcp-tasks/*.json` sorted by createdAt desc.
func (r *RuntimeReader) Tasks(limit int) []map[string]any {
	if limit <= 0 {
		limit = 100
	}
	if r.projectRoot == "" {
		return []map[string]any{}
	}
	dir := filepath.Join(r.projectRoot, ".runtime", "mcp-tasks")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []map[string]any{}
	}
	projects := r.Projects()
	items := make([]map[string]any, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil {
			continue
		}
		var rec map[string]any
		if json.Unmarshal(raw, &rec) == nil && rec["taskId"] != nil {
			attachProject(rec, projects)
			items = append(items, rec)
		}
	}
	sort.Slice(items, func(i, j int) bool {
		a, _ := items[i]["createdAt"].(string)
		b, _ := items[j]["createdAt"].(string)
		return a > b
	})
	if len(items) > limit {
		items = items[:limit]
	}
	return items
}

// Task returns one task from `.runtime/mcp-tasks/<id>.json`.
func (r *RuntimeReader) Task(id string) (map[string]any, bool) {
	if r.projectRoot == "" || strings.ContainsAny(id, `/\`) {
		return nil, false
	}
	raw, err := os.ReadFile(filepath.Join(r.projectRoot, ".runtime", "mcp-tasks", id+".json"))
	if err != nil {
		return nil, false
	}
	var rec map[string]any
	if json.Unmarshal(raw, &rec) != nil {
		return nil, false
	}
	attachProject(rec, r.Projects())
	return rec, true
}

// Bots returns bot views matching the frontend contract.
func (r *RuntimeReader) Bots() []map[string]any {
	var rawBots []map[string]any
	if !r.readJSONFile("bots.json", &rawBots) || rawBots == nil {
		return []map[string]any{}
	}
	out := make([]map[string]any, 0, len(rawBots))
	for _, b := range rawBots {
		enabled, _ := b["enabled"].(bool)
		status := "DISABLED"
		if enabled {
			status = "IDLE"
		}
		if _, ok := b["status"]; !ok {
			b["status"] = status
		}
		if _, ok := b["creditTier"]; !ok {
			b["creditTier"] = "standard"
		}
		if _, ok := b["creditTierLabel"]; !ok {
			b["creditTierLabel"] = "正常"
		}
		if _, ok := b["backend"]; !ok || b["backend"] == nil {
			b["backend"] = map[string]any{"type": "pi-sdk"}
		}
		if _, ok := b["creditLedger"]; !ok || b["creditLedger"] == nil {
			b["creditLedger"] = []any{}
		}
		out = append(out, b)
	}
	return out
}

// LobbySnapshot returns `{ topics: [...] }` read-only.
func (r *RuntimeReader) LobbySnapshot() map[string]any {
	var topics []map[string]any
	if !r.readJSONFile("lobby.json", &topics) || topics == nil {
		topics = []map[string]any{}
	}
	return map[string]any{"topics": topics}
}

// MemoriesSnapshot returns a MemorySnapshot-compatible object read-only.
func (r *RuntimeReader) MemoriesSnapshot() map[string]any {
	var records []map[string]any
	_ = r.readJSONFile("memories.json", &records)
	if records == nil {
		records = []map[string]any{}
	}
	active := make([]map[string]any, 0, len(records))
	byScope := map[string]int{"team": 0, "project": 0, "bot": 0}
	projCounts := map[string]int{}
	projLabels := map[string]string{}
	history := 0
	for _, rec := range records {
		isLatest, hasLatest := rec["isLatest"].(bool)
		forgotten, _ := rec["forgotten"].(bool)
		if (hasLatest && !isLatest) || forgotten {
			history++
			continue
		}
		if _, ok := rec["expired"]; !ok {
			rec["expired"] = false
		}
		active = append(active, rec)
		scope, _ := rec["scope"].(string)
		if _, ok := byScope[scope]; ok {
			byScope[scope]++
		}
		if scope == "project" {
			ns, _ := rec["namespace"].(string)
			lbl, _ := rec["projectLabel"].(string)
			if lbl == "" {
				lbl = ns
			}
			if ns != "" {
				projCounts[ns]++
				projLabels[ns] = lbl
			}
		}
	}
	projects := make([]map[string]any, 0, len(projCounts))
	for ns, cnt := range projCounts {
		projects = append(projects, map[string]any{
			"namespace": ns,
			"label":     projLabels[ns],
			"count":     cnt,
		})
	}
	return map[string]any{
		"provider":         "go-readonly",
		"embeddingEnabled": false,
		"totalActive":      len(active),
		"totalHistory":     history,
		"byScope":          byScope,
		"projects":         projects,
		"memories":         active,
	}
}

// MarketplaceSnapshot returns a MarketplaceSnapshot-compatible object read-only.
func (r *RuntimeReader) MarketplaceSnapshot() map[string]any {
	var market struct {
		Packages      []map[string]any `json:"packages"`
		ExperiencePrs []map[string]any `json:"experiencePrs"`
	}
	_ = r.readJSONFile("marketplace.json", &market)
	if market.Packages == nil {
		market.Packages = []map[string]any{}
	}
	if market.ExperiencePrs == nil {
		market.ExperiencePrs = []map[string]any{}
	}
	var locks []map[string]any
	_ = r.readJSONFile("marketplace-lock.json", &locks)
	if locks == nil {
		locks = []map[string]any{}
	}
	lockByPkg := map[string]map[string]any{}
	for _, lk := range locks {
		if pkgID, ok := lk["packageId"].(string); ok {
			lockByPkg[pkgID] = lk
		}
	}
	deptSet := map[string]bool{}
	pkgs := make([]map[string]any, 0, len(market.Packages))
	for _, pkg := range market.Packages {
		pkgID, _ := pkg["packageId"].(string)
		dept, _ := pkg["department"].(string)
		if dept != "" {
			deptSet[dept] = true
		}
		versions, _ := pkg["versions"].([]any)
		var latestSpec any = map[string]any{}
		if len(versions) > 0 {
			latestSpec = versions[len(versions)-1]
		}
		view := map[string]any{}
		for k, v := range pkg {
			view[k] = v
		}
		view["hasUpdate"] = false
		view["pendingPrCount"] = 0
		view["latestSpec"] = latestSpec
		if lk, ok := lockByPkg[pkgID]; ok {
			view["installedBotId"] = lk["botId"]
			view["installedVersion"] = lk["installedVersion"]
		}
		pkgs = append(pkgs, view)
	}
	depts := make([]string, 0, len(deptSet))
	for d := range deptSet {
		depts = append(depts, d)
	}
	sort.Strings(depts)
	pendingPrs := 0
	for _, pr := range market.ExperiencePrs {
		if st, _ := pr["status"].(string); st == "pending" {
			pendingPrs++
		}
	}
	return map[string]any{
		"registryMode":   "local-hub",
		"registryUrl":    "",
		"totalPackages":  len(pkgs),
		"installedCount": len(locks),
		"updatableCount": 0,
		"pendingPrCount": pendingPrs,
		"departments":    depts,
		"packages":       pkgs,
		"experiencePrs":  market.ExperiencePrs,
		"locks":          locks,
	}
}

// Telemetry returns a read-only telemetry summary.
func (r *RuntimeReader) Telemetry() map[string]any {
	var raw map[string]any
	if !r.readJSONFile("telemetry.json", &raw) || raw == nil {
		return map[string]any{"events": []any{}, "heartbeats": []any{}}
	}
	return raw
}

// Overview builds a `/api/overview`-compatible payload strictly from read-only files.
func (r *RuntimeReader) Overview(backendMode, authMode string) map[string]any {
	env := r.readPublicEnv()
	tasks := r.Tasks(200)
	bots := r.Bots()
	var running, pausedInfra, inReview, done, failed int
	for _, t := range tasks {
		switch st, _ := t["status"].(string); st {
		case "RUNNING", "QUEUED":
			running++
		case "PAUSED_INFRA":
			pausedInfra++
		case "IN_REVIEW":
			inReview++
		case "DONE":
			done++
		case "FAILED", "ABORTED":
			failed++
		}
	}
	enabledBots := 0
	for _, b := range bots {
		if ok, _ := b["enabled"].(bool); ok {
			enabledBots++
		}
	}
	modelLabel := env["LLM_PROVIDER"] + "/" + env["LLM_MODEL"]
	return map[string]any{
		"service": map[string]any{
			"name":             "Guse",
			"version":          "1.3.0-go-s1",
			"model":            modelLabel,
			"primaryModel":     modelLabel,
			"fallbackModel":    nil,
			"thinkingLevel":    env["LLM_THINKING_LEVEL"],
			"dispatcherModel":  env["LLM_MODEL"] + " (low)",
			"executor":         env["WORKER_EXECUTOR"],
			"projectRoot":      r.projectRoot,
			"mcpEnabled":       backendMode != string(BackendGoOnly),
			"feishuConfigured": false,
			"authEnabled":      authMode == "strict",
			"backendMode":      backendMode,
			"authMode":         authMode,
			"readonlySnapshot": true,
		},
		"health": map[string]any{
			"status":           "healthy",
			"activeModelLabel": modelLabel,
			"bannerText":       "",
		},
		"counts": map[string]any{
			"total":       len(tasks),
			"running":     running,
			"pausedInfra": pausedInfra,
			"inReview":    inReview,
			"done":        done,
			"failed":      failed,
			"busyBots":    0,
			"totalBots":   len(bots),
			"enabledBots": enabledBots,
		},
		"bots": bots,
	}
}

// SnapshotPayload builds the SSE `snapshot` event payload matching `useStore()`.
func (r *RuntimeReader) SnapshotPayload(backendMode, authMode string) map[string]any {
	return map[string]any{
		"projects":    r.Projects(),
		"overview":    r.Overview(backendMode, authMode),
		"tasks":       r.Tasks(100),
		"lobby":       r.LobbySnapshot(),
		"acpPresets":  []any{},
		"memories":    r.MemoriesSnapshot(),
		"marketplace": r.MarketplaceSnapshot(),
		"telemetry":   r.Telemetry(),
		"backendMode": backendMode,
	}
}
