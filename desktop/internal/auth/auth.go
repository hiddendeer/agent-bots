package auth

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Mode controls whether API requests require credentials.
type Mode string

const (
	ModeStrict Mode = "strict"
	ModeCompat Mode = "compat"

	SessionCookieName = "abp_session"
	TicketTTL         = 30 * time.Second
)

// Config configures unified authentication and CSRF/Origin protection.
type Config struct {
	Mode     Mode
	BindHost string
	Port     int
	Token    string
	StateDir string
}

// Status exposes non-sensitive auth metadata safe for API/CLI/logs.
type Status struct {
	Mode             string `json:"mode"`
	Host             string `json:"host"`
	Port             int    `json:"port"`
	TokenFile        string `json:"tokenFile"`
	TokenFingerprint string `json:"tokenFingerprint"`
	LoopbackOnly     bool   `json:"loopbackOnly"`
	SessionCount     int    `json:"sessionCount"`
}

type tokenFilePayload struct {
	Token            string `json:"token"`
	TokenFingerprint string `json:"tokenFingerprint"`
	Mode             string `json:"mode"`
	Host             string `json:"host"`
	Port             int    `json:"port"`
	UpdatedAt        string `json:"updatedAt"`
}

type ticketEntry struct {
	redirectTo string
	expiresAt  time.Time
}

// Manager enforces unified bearer/API-key/cookie authentication and Origin guards.
type Manager struct {
	mode        Mode
	bindHost    string
	port        int
	token       []byte
	fingerprint string
	tokenFile   string

	mu       sync.Mutex
	tickets  map[string]ticketEntry
	sessions map[string][]byte
	nowFn    func() time.Time
	seq      atomic.Uint64
}

// IsLoopbackHost reports whether host refers solely to the local loopback interface.
func IsLoopbackHost(host string) bool {
	h := strings.TrimSpace(strings.Trim(host, "[]"))
	if h == "" {
		return false
	}
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// ParseMode validates auth mode strings.
func ParseMode(raw string) (Mode, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "strict":
		return ModeStrict, nil
	case "compat":
		return ModeCompat, nil
	default:
		return "", fmt.Errorf("invalid auth mode %q (expected strict or compat)", raw)
	}
}

// New initializes a Manager, validating loopback restrictions and persisting auth.json.
func New(cfg Config) (*Manager, error) {
	mode := cfg.Mode
	if mode == "" {
		mode = ModeStrict
	}
	if mode != ModeStrict && mode != ModeCompat {
		return nil, fmt.Errorf("unsupported auth mode: %s", mode)
	}
	host := strings.TrimSpace(cfg.BindHost)
	if host == "" {
		host = "127.0.0.1"
	}
	if mode == ModeCompat && !IsLoopbackHost(host) {
		return nil, fmt.Errorf("AUTH_COMPAT_NON_LOOPBACK: auth mode compat is forbidden on non-loopback host %q", host)
	}

	rawToken := strings.TrimSpace(cfg.Token)
	if rawToken == "" {
		var b [32]byte
		if _, err := rand.Read(b[:]); err != nil {
			return nil, fmt.Errorf("generate auth token: %w", err)
		}
		rawToken = hex.EncodeToString(b[:])
	}
	sum := sha256.Sum256([]byte(rawToken))
	fp := hex.EncodeToString(sum[:])[:12]

	m := &Manager{
		mode:        mode,
		bindHost:    host,
		port:        cfg.Port,
		token:       []byte(rawToken),
		fingerprint: fp,
		tickets:     make(map[string]ticketEntry),
		sessions:    make(map[string][]byte),
		nowFn:       time.Now,
	}

	if strings.TrimSpace(cfg.StateDir) != "" {
		tokenPath := filepath.Join(cfg.StateDir, "auth.json")
		if err := m.writeTokenFile(tokenPath, rawToken); err != nil {
			return nil, err
		}
		m.tokenFile = tokenPath
	}
	return m, nil
}

func (m *Manager) writeTokenFile(path, rawToken string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("mkdir auth state dir: %w", err)
	}
	payload := tokenFilePayload{
		Token:            rawToken,
		TokenFingerprint: m.fingerprint,
		Mode:             string(m.mode),
		Host:             m.bindHost,
		Port:             m.port,
		UpdatedAt:        m.nowFn().UTC().Format(time.RFC3339),
	}
	data, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.tmp-%d-%d", path, os.Getpid(), m.seq.Add(1))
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
	return renameWithRetry(tmp, path)
}

func renameWithRetry(src, dst string) error {
	var err error
	for i := 0; i < 5; i++ {
		if err = os.Rename(src, dst); err == nil {
			return nil
		}
		time.Sleep(time.Duration(i+1) * 10 * time.Millisecond)
	}
	return err
}

// ReadTokenFile reads the persisted bearer token and metadata for CLI commands.
func ReadTokenFile(stateDir string) (token string, host string, port int, err error) {
	if strings.TrimSpace(stateDir) == "" {
		return "", "", 0, errors.New("state dir is empty")
	}
	path := filepath.Join(stateDir, "auth.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", "", 0, err
	}
	var payload tokenFilePayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		return "", "", 0, err
	}
	if strings.TrimSpace(payload.Token) == "" {
		return "", "", 0, errors.New("auth.json contains empty token")
	}
	return payload.Token, payload.Host, payload.Port, nil
}

// Mode returns the configured auth mode.
func (m *Manager) Mode() Mode {
	return m.mode
}

// Status returns non-sensitive auth metadata (never exposes the raw token).
func (m *Manager) Status() Status {
	m.mu.Lock()
	sessCount := len(m.sessions)
	m.mu.Unlock()
	return Status{
		Mode:             string(m.mode),
		Host:             m.bindHost,
		Port:             m.port,
		TokenFile:        m.tokenFile,
		TokenFingerprint: m.fingerprint,
		LoopbackOnly:     IsLoopbackHost(m.bindHost),
		SessionCount:     sessCount,
	}
}

// UpdatePort updates the port metadata persisted in auth.json once a listener binds.
func (m *Manager) UpdatePort(port int) {
	m.mu.Lock()
	m.port = port
	tokenFile := m.tokenFile
	m.mu.Unlock()
	if tokenFile != "" {
		_ = m.writeTokenFile(tokenFile, string(m.token))
	}
}

func safeRedirectPath(redirectTo string) string {
	for _, ch := range redirectTo {
		if ch < 0x20 || ch == 0x7f || ch == '\\' {
			return "/"
		}
	}
	r := strings.TrimSpace(redirectTo)
	if r == "" || !strings.HasPrefix(r, "/") || strings.HasPrefix(r, "//") {
		return "/"
	}
	return r
}

// HandleIssueTicket mints a single-use bootstrap ticket for an already-authenticated caller
// (e.g. desktop shell reusing an external abpd daemon via Bearer token).
func (m *Manager) HandleIssueTicket(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if r.Method != http.MethodPost {
		writeAuthError(w, http.StatusMethodNotAllowed, "method not allowed", "METHOD_NOT_ALLOWED", m.mode)
		return
	}
	var body struct {
		RedirectTo string `json:"redirectTo"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body)
	target := safeRedirectPath(body.RedirectTo)
	ticket := m.IssueTicket(target)
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ticket":        ticket,
		"redirectTo":    target,
		"bootstrapPath": "/api/auth/bootstrap?ticket=" + ticket,
		"expiresInSec":  int(TicketTTL.Seconds()),
	})
}

// RequestBootstrapTicket exchanges an external daemon's Bearer token for a fresh single-use ticket.
func RequestBootstrapTicket(ctx context.Context, baseURL, bearerToken, redirectTo string) (string, error) {
	if strings.TrimSpace(bearerToken) == "" {
		return "", errors.New("bearer token is empty")
	}
	payload, _ := json.Marshal(map[string]string{
		"redirectTo": safeRedirectPath(redirectTo),
	})
	endpoint := strings.TrimRight(baseURL, "/") + "/api/auth/ticket"
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(bearerToken))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("ticket endpoint returned HTTP %d", resp.StatusCode)
	}
	var out struct {
		Ticket string `json:"ticket"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return "", err
	}
	if strings.TrimSpace(out.Ticket) == "" {
		return "", errors.New("ticket endpoint returned empty ticket")
	}
	return out.Ticket, nil
}

// IssueTicket mints a single-use, short-lived bootstrap ticket for WebView2 cookie exchange.
func (m *Manager) IssueTicket(redirectTo string) string {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	ticket := base64.RawURLEncoding.EncodeToString(b[:])
	target := safeRedirectPath(redirectTo)
	now := m.nowFn()
	m.mu.Lock()
	// Prune expired tickets opportunistically.
	for k, v := range m.tickets {
		if now.After(v.expiresAt) {
			delete(m.tickets, k)
		}
	}
	m.tickets[ticket] = ticketEntry{
		redirectTo: target,
		expiresAt:  now.Add(TicketTTL),
	}
	m.mu.Unlock()
	return ticket
}

// ValidateBearer performs a constant-time check against the configured token.
func (m *Manager) ValidateBearer(candidate string) bool {
	if candidate == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(candidate), m.token) == 1
}

// CheckOrigin blocks cross-site browser requests and non-loopback Origin headers.
func (m *Manager) CheckOrigin(r *http.Request) bool {
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site") {
		return false
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	if strings.EqualFold(origin, "null") {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || !strings.EqualFold(u.Scheme, "http") {
		return false
	}
	return IsLoopbackHost(u.Hostname())
}

func (m *Manager) isAuthorizedRequest(r *http.Request) bool {
	if authz := r.Header.Get("Authorization"); strings.HasPrefix(authz, "Bearer ") {
		if m.ValidateBearer(strings.TrimSpace(strings.TrimPrefix(authz, "Bearer "))) {
			return true
		}
	}
	if apiKey := strings.TrimSpace(r.Header.Get("X-API-Key")); apiKey != "" {
		if m.ValidateBearer(apiKey) {
			return true
		}
	}
	if c, err := r.Cookie(SessionCookieName); err == nil && c.Value != "" {
		val := []byte(c.Value)
		m.mu.Lock()
		defer m.mu.Unlock()
		for _, stored := range m.sessions {
			if subtle.ConstantTimeCompare(val, stored) == 1 {
				return true
			}
		}
	}
	return false
}

func writeAuthError(w http.ResponseWriter, status int, msg, code string, mode Mode) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error":    msg,
		"code":     code,
		"authMode": string(mode),
		"cli":      "abpd auth status --json",
	})
}

// HandleBootstrap exchanges a one-time ticket for an HttpOnly SameSite=Strict cookie
// and strips the ticket query parameter via a 302 redirect.
func (m *Manager) HandleBootstrap(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Referrer-Policy", "no-referrer")

	if !m.CheckOrigin(r) {
		writeAuthError(w, http.StatusForbidden, "forbidden origin", "AUTH_ORIGIN_FORBIDDEN", m.mode)
		return
	}
	if r.Method != http.MethodGet {
		writeAuthError(w, http.StatusMethodNotAllowed, "method not allowed", "METHOD_NOT_ALLOWED", m.mode)
		return
	}
	ticket := strings.TrimSpace(r.URL.Query().Get("ticket"))
	if ticket == "" {
		writeAuthError(w, http.StatusUnauthorized, "missing bootstrap ticket", "AUTH_TICKET_INVALID", m.mode)
		return
	}

	now := m.nowFn()
	m.mu.Lock()
	entry, ok := m.tickets[ticket]
	if ok {
		delete(m.tickets, ticket) // Single-use consumption.
	}
	m.mu.Unlock()

	if !ok || now.After(entry.expiresAt) {
		writeAuthError(w, http.StatusUnauthorized, "invalid or expired bootstrap ticket", "AUTH_TICKET_INVALID", m.mode)
		return
	}

	var sidBytes [32]byte
	if _, err := rand.Read(sidBytes[:]); err != nil {
		writeAuthError(w, http.StatusInternalServerError, "session generation failed", "AUTH_INTERNAL_ERROR", m.mode)
		return
	}
	sid := base64.RawURLEncoding.EncodeToString(sidBytes[:])
	m.mu.Lock()
	m.sessions[sid] = []byte(sid)
	m.mu.Unlock()

	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    sid,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
	})
	http.Redirect(w, r, entry.redirectTo, http.StatusFound)
}

// WrapProtected guards an HTTP handler with Origin checks and (in strict mode) credential checks.
func (m *Manager) WrapProtected(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !m.CheckOrigin(r) {
			writeAuthError(w, http.StatusForbidden, "forbidden origin", "AUTH_ORIGIN_FORBIDDEN", m.mode)
			return
		}
		if m.mode == ModeStrict && !m.isAuthorizedRequest(r) {
			writeAuthError(w, http.StatusUnauthorized, "unauthorized", "AUTH_REQUIRED", m.mode)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// WrapProtectedFunc is a convenience wrapper for http.HandlerFunc.
func (m *Manager) WrapProtectedFunc(fn http.HandlerFunc) http.HandlerFunc {
	return m.WrapProtected(fn).ServeHTTP
}
