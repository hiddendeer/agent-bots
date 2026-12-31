package sidecar

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const maxRingLines = 200

// LogBuffer writes timestamped lines both to an in-memory ring buffer and to a
// persistent append-only file under the desktop shell cache directory.
type LogBuffer struct {
	mu    sync.Mutex
	lines []string
	file  *os.File
	path  string
}

// NewLogBuffer opens path for append (creating parent directories if needed).
func NewLogBuffer(path string) *LogBuffer {
	lb := &LogBuffer{
		lines: make([]string, 0, maxRingLines),
		path:  path,
	}
	if path != "" {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err == nil {
			if f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
				lb.file = f
			}
		}
	}
	return lb
}

// Path returns the backing log file path, if any.
func (l *LogBuffer) Path() string {
	return l.path
}

// Write implements io.Writer, splitting chunks into trimmed lines.
func (l *LogBuffer) Write(p []byte) (int, error) {
	text := strings.ReplaceAll(string(p), "\r\n", "\n")
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(raw)
		if line != "" {
			l.Append(line)
		}
	}
	return len(p), nil
}

// Append adds a single timestamped line to the ring buffer and file.
func (l *LogBuffer) Append(line string) {
	ts := time.Now().Format("15:04:05.000")
	entry := fmt.Sprintf("[%s] %s", ts, strings.TrimSpace(line))
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.lines) >= maxRingLines {
		copy(l.lines, l.lines[1:])
		l.lines[len(l.lines)-1] = entry
	} else {
		l.lines = append(l.lines, entry)
	}
	if l.file != nil {
		_, _ = l.file.WriteString(entry + "\n")
	}
}

// Tail returns up to n most recent lines.
func (l *LogBuffer) Tail(n int) []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if n <= 0 || n >= len(l.lines) {
		out := make([]string, len(l.lines))
		copy(out, l.lines)
		return out
	}
	out := make([]string, n)
	copy(out, l.lines[len(l.lines)-n:])
	return out
}

// Close flushes and closes the backing log file.
func (l *LogBuffer) Close() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.file != nil {
		_ = l.file.Sync()
		_ = l.file.Close()
		l.file = nil
	}
}
