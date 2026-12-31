package taskstore

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestRecoverOnStartupConvergesNonTerminalAndPreservesDone(t *testing.T) {
	dir := t.TempDir()
	s, err := New(dir)
	if err != nil {
		t.Fatalf("New store failed: %v", err)
	}

	seeds := []TaskRecord{
		{TaskID: "t-done", Engine: "mock", Probe: "read", Mode: "readonly", State: StateDone, ExitCode: 0},
		{TaskID: "t-running", Engine: "mock", Probe: "read", Mode: "readonly", State: StateRunning, ExitCode: -1},
		{TaskID: "t-queued", Engine: "mock", Probe: "read", Mode: "readonly", State: StateQueued, ExitCode: -1},
		{TaskID: "t-waiting", Engine: "mock", Probe: "read", Mode: "readonly", State: StateWaitingApproval, ExitCode: -1},
	}
	for _, rec := range seeds {
		if err := s.Upsert(rec); err != nil {
			t.Fatalf("Upsert %s: %v", rec.TaskID, err)
		}
	}
	// Plant a corrupted JSON file to verify recovery does not abort.
	if err := os.WriteFile(filepath.Join(s.Dir(), "corrupt.json"), []byte("{not-json"), 0o600); err != nil {
		t.Fatal(err)
	}

	rep, err := s.RecoverOnStartup()
	if err != nil {
		t.Fatalf("RecoverOnStartup failed: %v", err)
	}
	if len(rep.RecoveredIDs) != 3 {
		t.Fatalf("expected 3 recovered IDs, got %v", rep.RecoveredIDs)
	}
	if len(rep.CorruptedFiles) != 1 || rep.CorruptedFiles[0] != "corrupt.json" {
		t.Fatalf("expected corrupt.json reported, got %v", rep.CorruptedFiles)
	}

	// Re-open store and assert persisted state stayed converged.
	s2, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	doneRec, _, err := s2.Get("t-done")
	if err != nil || doneRec.State != StateDone || doneRec.Recovered {
		t.Fatalf("t-done should stay DONE untouched, got %+v err=%v", doneRec, err)
	}
	for _, id := range []string{"t-running", "t-queued", "t-waiting"} {
		rec, events, err := s2.Get(id)
		if err != nil {
			t.Fatalf("Get %s failed: %v", id, err)
		}
		if rec.State != StateAborted || !rec.Recovered || rec.Reason != "daemon_restarted" || rec.ExitCode != 50 {
			t.Fatalf("expected %s converged ABORTED, got %+v", id, rec)
		}
		if len(events) == 0 || events[len(events)-1].Type != "task.recovered" {
			t.Fatalf("expected task.recovered event for %s, got %+v", id, events)
		}
	}
}

func TestConcurrentUpsertAndEvents(t *testing.T) {
	dir := t.TempDir()
	s, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	errs := make(chan error, 64)
	for g := 0; g < 8; g++ {
		g := g
		wg.Add(1)
		go func() {
			defer wg.Done()
			id := fmt.Sprintf("conc-%d", g)
			if err := s.Upsert(TaskRecord{TaskID: id, Engine: "mock", Probe: "read", Mode: "readonly", State: StateRunning, ExitCode: -1}); err != nil {
				errs <- err
				return
			}
			for seq := 1; seq <= 5; seq++ {
				if err := s.AppendEvent(id, EventEntry{Seq: seq, Type: "text.delta", Payload: map[string]any{"n": seq}}); err != nil {
					errs <- err
					return
				}
			}
			if err := s.Upsert(TaskRecord{TaskID: id, Engine: "mock", Probe: "read", Mode: "readonly", State: StateDone, ExitCode: 0}); err != nil {
				errs <- err
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent store error: %v", err)
	}

	list, err := s.List(20)
	if err != nil || len(list) != 8 {
		t.Fatalf("expected 8 tasks listed, got %d err=%v", len(list), err)
	}
	for _, rec := range list {
		if rec.State != StateDone {
			t.Fatalf("expected DONE for %s, got %s", rec.TaskID, rec.State)
		}
		_, evts, err := s.Get(rec.TaskID)
		if err != nil || len(evts) != 5 {
			t.Fatalf("expected 5 events for %s, got %d err=%v", rec.TaskID, len(evts), err)
		}
	}
}
