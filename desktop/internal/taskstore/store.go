package taskstore

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	StateQueued          = "QUEUED"
	StateRunning         = "RUNNING"
	StateWaitingApproval = "WAITING_APPROVAL"
	StateDone            = "DONE"
	StateFailed          = "FAILED"
	StateAborted         = "ABORTED"
)

var validTaskIDRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

// TaskRecord is the durable Go-side task snapshot stored outside ephemeral abp daemon dirs.
type TaskRecord struct {
	TaskID     string         `json:"taskId"`
	Engine     string         `json:"engine"`
	Probe      string         `json:"probe"`
	Mode       string         `json:"mode"`
	State      string         `json:"state"`
	Reason     string         `json:"reason,omitempty"`
	ExitCode   int            `json:"exitCode"`
	CLI        string         `json:"cli,omitempty"`
	CreatedAt  string         `json:"createdAt"`
	UpdatedAt  string         `json:"updatedAt"`
	FinishedAt string         `json:"finishedAt,omitempty"`
	DurationMs int64          `json:"durationMs,omitempty"`
	Usage      map[string]any `json:"usage,omitempty"`
	Error      string         `json:"error,omitempty"`
	Recovered  bool           `json:"recovered,omitempty"`
	Result     map[string]any `json:"result,omitempty"`
}

// EventEntry represents a single append-only JSONL task event.
type EventEntry struct {
	Seq     int            `json:"seq"`
	TS      string         `json:"ts"`
	Type    string         `json:"type"`
	Payload map[string]any `json:"payload,omitempty"`
}

// RecoveryReport summarizes startup crash convergence.
type RecoveryReport struct {
	RecoveredAt    string   `json:"recoveredAt"`
	TotalScanned   int      `json:"totalScanned"`
	RecoveredIDs   []string `json:"recoveredIds"`
	CorruptedFiles []string `json:"corruptedFiles"`
}

// Store persists task snapshots (atomic temp+rename) and append-only JSONL event logs.
type Store struct {
	mu       sync.Mutex
	tasksDir string
	seq      atomic.Uint64
}

// New initializes a durable task store under <stateDir>/tasks.
func New(stateDir string) (*Store, error) {
	if strings.TrimSpace(stateDir) == "" {
		return nil, errors.New("stateDir is required")
	}
	tasksDir := filepath.Join(stateDir, "tasks")
	if err := os.MkdirAll(tasksDir, 0o700); err != nil {
		return nil, fmt.Errorf("create tasks dir: %w", err)
	}
	return &Store{tasksDir: tasksDir}, nil
}

// Dir returns the durable tasks directory path.
func (s *Store) Dir() string {
	return s.tasksDir
}

func IsValidTaskID(id string) bool {
	return validTaskIDRe.MatchString(id)
}

func (s *Store) recordPath(taskID string) string {
	return filepath.Join(s.tasksDir, taskID+".json")
}

func (s *Store) eventsPath(taskID string) string {
	return filepath.Join(s.tasksDir, taskID+".events.jsonl")
}

func isNonTerminal(state string) bool {
	switch state {
	case StateQueued, StateRunning, StateWaitingApproval:
		return true
	default:
		return false
	}
}

func (s *Store) atomicWriteJSON(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.tmp-%d-%d", path, os.Getpid(), s.seq.Add(1))
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	var renameErr error
	for i := 0; i < 6; i++ {
		if renameErr = os.Rename(tmp, path); renameErr == nil {
			return nil
		}
		time.Sleep(time.Duration(i+1) * 10 * time.Millisecond)
	}
	return renameErr
}

// RecoverOnStartup scans all persisted tasks and converges orphaned QUEUED,
// RUNNING, and WAITING_APPROVAL records to ABORTED, persisting them atomically.
func (s *Store) RecoverOnStartup() (RecoveryReport, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	report := RecoveryReport{
		RecoveredAt:    time.Now().UTC().Format(time.RFC3339),
		RecoveredIDs:   []string{},
		CorruptedFiles: []string{},
	}
	entries, err := os.ReadDir(s.tasksDir)
	if err != nil {
		return report, err
	}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".json") || strings.Contains(name, ".tmp-") {
			continue
		}
		report.TotalScanned++
		fullPath := filepath.Join(s.tasksDir, name)
		raw, err := os.ReadFile(fullPath)
		if err != nil {
			report.CorruptedFiles = append(report.CorruptedFiles, name)
			continue
		}
		var rec TaskRecord
		if err := json.Unmarshal(raw, &rec); err != nil || !IsValidTaskID(rec.TaskID) {
			report.CorruptedFiles = append(report.CorruptedFiles, name)
			continue
		}
		if isNonTerminal(rec.State) {
			prevState := rec.State
			now := report.RecoveredAt
			rec.State = StateAborted
			rec.Reason = "daemon_restarted"
			rec.ExitCode = 50
			rec.Recovered = true
			rec.UpdatedAt = now
			rec.FinishedAt = now
			if rec.Error == "" {
				rec.Error = fmt.Sprintf("daemon restarted while task was %s; converged to ABORTED", prevState)
			}
			if err := s.atomicWriteJSON(s.recordPath(rec.TaskID), rec); err != nil {
				return report, err
			}
			_ = s.appendEventLocked(rec.TaskID, EventEntry{
				Seq:  0,
				TS:   now,
				Type: "task.recovered",
				Payload: map[string]any{
					"previousState": prevState,
					"newState":      StateAborted,
					"reason":        "daemon_restarted",
				},
			})
			report.RecoveredIDs = append(report.RecoveredIDs, rec.TaskID)
		}
	}
	sort.Strings(report.RecoveredIDs)
	sort.Strings(report.CorruptedFiles)
	return report, nil
}

// Upsert atomically persists rec.
func (s *Store) Upsert(rec TaskRecord) error {
	if !IsValidTaskID(rec.TaskID) {
		return fmt.Errorf("invalid taskId: %q", rec.TaskID)
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if rec.CreatedAt == "" {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.atomicWriteJSON(s.recordPath(rec.TaskID), rec)
}

// AppendEvent appends a JSONL event entry durably for taskID.
func (s *Store) AppendEvent(taskID string, evt EventEntry) error {
	if !IsValidTaskID(taskID) {
		return fmt.Errorf("invalid taskId: %q", taskID)
	}
	if evt.TS == "" {
		evt.TS = time.Now().UTC().Format(time.RFC3339Nano)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.appendEventLocked(taskID, evt)
}

func (s *Store) appendEventLocked(taskID string, evt EventEntry) error {
	line, err := json.Marshal(evt)
	if err != nil {
		return err
	}
	line = append(line, '\n')
	f, err := os.OpenFile(s.eventsPath(taskID), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(line); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}

// Get loads a task snapshot and its append-only event log.
func (s *Store) Get(taskID string) (*TaskRecord, []EventEntry, error) {
	if !IsValidTaskID(taskID) {
		return nil, nil, fmt.Errorf("invalid taskId: %q", taskID)
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	raw, err := os.ReadFile(s.recordPath(taskID))
	if err != nil {
		return nil, nil, err
	}
	var rec TaskRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return nil, nil, err
	}
	events := []EventEntry{}
	if f, err := os.Open(s.eventsPath(taskID)); err == nil {
		defer f.Close()
		scanner := bufio.NewScanner(f)
		scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		for scanner.Scan() {
			var e EventEntry
			if json.Unmarshal(scanner.Bytes(), &e) == nil {
				events = append(events, e)
			}
		}
	}
	return &rec, events, nil
}

// List returns persisted task records ordered by UpdatedAt descending.
func (s *Store) List(limit int) ([]TaskRecord, error) {
	if limit <= 0 {
		limit = 50
	}
	if limit > 500 {
		limit = 500
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	entries, err := os.ReadDir(s.tasksDir)
	if err != nil {
		return nil, err
	}
	out := make([]TaskRecord, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".json") || strings.Contains(name, ".tmp-") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(s.tasksDir, name))
		if err != nil {
			continue
		}
		var rec TaskRecord
		if json.Unmarshal(raw, &rec) == nil && IsValidTaskID(rec.TaskID) {
			out = append(out, rec)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].UpdatedAt > out[j].UpdatedAt
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}
