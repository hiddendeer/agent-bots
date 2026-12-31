//go:build !windows

package proc

import (
	"os"
	"os/exec"
	"syscall"
)

// MemorySample holds per-process memory counters in bytes.
type MemorySample struct {
	PID             int    `json:"pid"`
	Name            string `json:"name,omitempty"`
	WorkingSetBytes uint64 `json:"workingSetBytes"`
	PrivateBytes    uint64 `json:"privateBytes"`
}

// TreeMemorySample aggregates a root process and its descendants.
type TreeMemorySample struct {
	RootPID              int            `json:"rootPid"`
	ProcessCount         int            `json:"processCount"`
	TotalWorkingSetBytes uint64         `json:"totalWorkingSetBytes"`
	TotalPrivateBytes    uint64         `json:"totalPrivateBytes"`
	Processes            []MemorySample `json:"processes"`
}

// HideConsole is a no-op outside Windows.
func HideConsole(*exec.Cmd) {}

// JobObject is a no-op placeholder outside Windows.
type JobObject struct{}

func NewJobObject() (*JobObject, error) { return &JobObject{}, nil }
func (j *JobObject) Assign(int) error   { return nil }
func (j *JobObject) Terminate()         {}
func (j *JobObject) Close()             {}

// IsProcessAlive checks whether pid exists on POSIX systems.
func IsProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	p, err := os.FindProcess(pid)
	if err != nil {
		return false
	}
	return p.Signal(syscall.Signal(0)) == nil
}

func SampleProcessMemory(pid int) (MemorySample, error) {
	return MemorySample{PID: pid}, nil
}

func SampleProcessTreeMemory(rootPID int) TreeMemorySample {
	return TreeMemorySample{RootPID: rootPID}
}
