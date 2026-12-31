//go:build windows

package proc

import (
	"fmt"
	"os/exec"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const stillActive = 259

var (
	psapi                  = syscall.NewLazyDLL("psapi.dll")
	procGetProcessMemInfo  = psapi.NewProc("GetProcessMemoryInfo")
)

type processMemoryCountersEx struct {
	cb                         uint32
	pageFaultCount             uint32
	peakWorkingSetSize         uintptr
	workingSetSize             uintptr
	quotaPeakPagedPoolUsage    uintptr
	quotaPagedPoolUsage        uintptr
	quotaPeakNonPagedPoolUsage uintptr
	quotaNonPagedPoolUsage     uintptr
	pagefileUsage              uintptr
	peakPagefileUsage          uintptr
	privateUsage               uintptr
}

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

// HideConsole spawns console tools without flashing a visible console window.
func HideConsole(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_NO_WINDOW
	cmd.SysProcAttr.HideWindow = true
}

// JobObject binds a supervised child process to the desktop shell lifetime.
type JobObject struct {
	handle windows.Handle
}

// NewJobObject creates a Windows Job Object configured to kill assigned
// processes when the handle closes, while allowing user-launched breakaway tools.
func NewJobObject() (*JobObject, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, fmt.Errorf("create job object: %w", err)
	}
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | windows.JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK
	if _, err := windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	); err != nil {
		_ = windows.CloseHandle(job)
		return nil, fmt.Errorf("configure job object: %w", err)
	}
	return &JobObject{handle: job}, nil
}

// Assign attaches pid to the job object.
func (j *JobObject) Assign(pid int) error {
	if j == nil || j.handle == 0 || pid <= 0 {
		return nil
	}
	p, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(pid))
	if err != nil {
		return fmt.Errorf("open process %d: %w", pid, err)
	}
	defer windows.CloseHandle(p)
	if err := windows.AssignProcessToJobObject(j.handle, p); err != nil {
		return fmt.Errorf("assign process %d to job: %w", pid, err)
	}
	return nil
}

// Terminate forcefully ends all processes in the job object.
func (j *JobObject) Terminate() {
	if j == nil || j.handle == 0 {
		return
	}
	_ = windows.TerminateJobObject(j.handle, 0)
}

// Close releases the job object handle.
func (j *JobObject) Close() {
	if j == nil || j.handle == 0 {
		return
	}
	_ = windows.CloseHandle(j.handle)
	j.handle = 0
}

// IsProcessAlive reports whether pid currently exists and has not exited.
func IsProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return false
	}
	return code == stillActive
}

// SampleProcessMemory reads working set and private commit bytes for pid.
func SampleProcessMemory(pid int) (MemorySample, error) {
	if pid <= 0 {
		return MemorySample{}, fmt.Errorf("invalid pid: %d", pid)
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.PROCESS_VM_READ, false, uint32(pid))
	if err != nil {
		// Retry with limited info only (sufficient on modern Windows).
		h, err = windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
		if err != nil {
			return MemorySample{}, err
		}
	}
	defer windows.CloseHandle(h)
	var mem processMemoryCountersEx
	mem.cb = uint32(unsafe.Sizeof(mem))
	r, _, callErr := procGetProcessMemInfo.Call(uintptr(h), uintptr(unsafe.Pointer(&mem)), uintptr(mem.cb))
	if r == 0 {
		return MemorySample{}, callErr
	}
	return MemorySample{
		PID:             pid,
		WorkingSetBytes: uint64(mem.workingSetSize),
		PrivateBytes:    uint64(mem.privateUsage),
	}, nil
}

type procNode struct {
	pid  int
	ppid int
	name string
}

// SampleProcessTreeMemory collects memory counters for rootPID and all descendants.
func SampleProcessTreeMemory(rootPID int) TreeMemorySample {
	out := TreeMemorySample{RootPID: rootPID}
	if rootPID <= 0 {
		return out
	}
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		if s, serr := SampleProcessMemory(rootPID); serr == nil {
			out.ProcessCount = 1
			out.TotalWorkingSetBytes = s.WorkingSetBytes
			out.TotalPrivateBytes = s.PrivateBytes
			out.Processes = []MemorySample{s}
		}
		return out
	}
	defer windows.CloseHandle(snap)

	nodes := make(map[int]procNode)
	children := make(map[int][]int)
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = windows.Process32First(snap, &entry); err == nil; err = windows.Process32Next(snap, &entry) {
		pid := int(entry.ProcessID)
		ppid := int(entry.ParentProcessID)
		name := windows.UTF16ToString(entry.ExeFile[:])
		nodes[pid] = procNode{pid: pid, ppid: ppid, name: name}
		children[ppid] = append(children[ppid], pid)
	}

	visited := make(map[int]bool)
	queue := []int{rootPID}
	visited[rootPID] = true
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		s, serr := SampleProcessMemory(cur)
		if serr == nil {
			if n, ok := nodes[cur]; ok {
				s.Name = n.name
			}
			out.Processes = append(out.Processes, s)
			out.TotalWorkingSetBytes += s.WorkingSetBytes
			out.TotalPrivateBytes += s.PrivateBytes
		}
		for _, ch := range children[cur] {
			if !visited[ch] {
				visited[ch] = true
				queue = append(queue, ch)
			}
		}
	}
	out.ProcessCount = len(out.Processes)
	return out
}
