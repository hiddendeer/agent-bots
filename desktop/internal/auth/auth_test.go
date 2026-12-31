package auth

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestStrictAuthAndTicketBootstrap(t *testing.T) {
	dir := t.TempDir()
	m, err := New(Config{
		Mode:     ModeStrict,
		BindHost: "127.0.0.1",
		Port:     8787,
		StateDir: dir,
	})
	if err != nil {
		t.Fatalf("New strict failed: %v", err)
	}

	tok, host, port, err := ReadTokenFile(dir)
	if err != nil || tok == "" || host != "127.0.0.1" || port != 8787 {
		t.Fatalf("unexpected token file content: host=%q port=%d err=%v", host, port, err)
	}

	stBytes, _ := json.Marshal(m.Status())
	if strings.Contains(string(stBytes), tok) {
		t.Fatalf("Status leaked raw token: %s", string(stBytes))
	}

	protected := m.WrapProtectedFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})

	// Missing credentials -> 401
	rec := httptest.NewRecorder()
	protected(rec, httptest.NewRequest(http.MethodGet, "/api/overview", nil))
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), "AUTH_REQUIRED") {
		t.Fatalf("expected 401 AUTH_REQUIRED, got %d %s", rec.Code, rec.Body.String())
	}

	// Wrong bearer -> 401
	req := httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	req.Header.Set("Authorization", "Bearer wrong")
	rec = httptest.NewRecorder()
	protected(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong bearer, got %d", rec.Code)
	}

	// Valid Bearer -> 200
	req = httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	rec = httptest.NewRecorder()
	protected(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid bearer, got %d", rec.Code)
	}

	// Valid X-API-Key -> 200
	req = httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	req.Header.Set("X-API-Key", tok)
	rec = httptest.NewRecorder()
	protected(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid api key, got %d", rec.Code)
	}

	// Cross-site Origin -> 403 even with valid token
	req = httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Origin", "https://evil.example")
	rec = httptest.NewRecorder()
	protected(rec, req)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "AUTH_ORIGIN_FORBIDDEN") {
		t.Fatalf("expected 403 AUTH_ORIGIN_FORBIDDEN, got %d %s", rec.Code, rec.Body.String())
	}

	// Sec-Fetch-Site: cross-site -> 403
	req = httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec = httptest.NewRecorder()
	protected(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-site Sec-Fetch-Site, got %d", rec.Code)
	}

	// Bootstrap ticket -> 302 with HttpOnly SameSite=Strict cookie
	ticket := m.IssueTicket("/diagnostics")
	rec = httptest.NewRecorder()
	m.HandleBootstrap(rec, httptest.NewRequest(http.MethodGet, "/api/auth/bootstrap?ticket="+ticket, nil))
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/diagnostics" {
		t.Fatalf("expected 302 /diagnostics, got %d loc=%q", rec.Code, rec.Header().Get("Location"))
	}
	if rec.Header().Get("Referrer-Policy") != "no-referrer" || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("missing security headers on bootstrap redirect")
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != SessionCookieName || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode {
		t.Fatalf("unexpected session cookie: %+v", cookies)
	}

	// Cookie grants access
	req = httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	req.AddCookie(cookies[0])
	rec = httptest.NewRecorder()
	protected(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 with session cookie, got %d", rec.Code)
	}

	// Replayed ticket -> 401
	rec = httptest.NewRecorder()
	m.HandleBootstrap(rec, httptest.NewRequest(http.MethodGet, "/api/auth/bootstrap?ticket="+ticket, nil))
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), "AUTH_TICKET_INVALID") {
		t.Fatalf("expected 401 on replayed ticket, got %d %s", rec.Code, rec.Body.String())
	}

	// Expired ticket -> 401
	now := time.Now()
	m.nowFn = func() time.Time { return now }
	expTicket := m.IssueTicket("/")
	m.nowFn = func() time.Time { return now.Add(TicketTTL + time.Second) }
	rec = httptest.NewRecorder()
	m.HandleBootstrap(rec, httptest.NewRequest(http.MethodGet, "/api/auth/bootstrap?ticket="+expTicket, nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on expired ticket, got %d", rec.Code)
	}
	// Backslash redirect hardening (BUG-S1-05)
	for _, bad := range []string{`/\evil.com`, `/a\b`, `//evil.com`, "http://evil.com", "/ok\r\n"} {
		if got := safeRedirectPath(bad); got != "/" {
			t.Fatalf("safeRedirectPath(%q) = %q, want /", bad, got)
		}
	}

	// Authenticated HandleIssueTicket -> valid single-use ticket (BUG-S1-02)
	rec = httptest.NewRecorder()
	m.WrapProtectedFunc(m.HandleIssueTicket)(rec, httptest.NewRequest(http.MethodPost, "/api/auth/ticket", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauth ticket issue, got %d", rec.Code)
	}
	req = httptest.NewRequest(http.MethodPost, "/api/auth/ticket", strings.NewReader(`{"redirectTo":"/diagnostics"}`))
	req.Header.Set("Authorization", "Bearer "+tok)
	rec = httptest.NewRecorder()
	m.WrapProtectedFunc(m.HandleIssueTicket)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 issuing ticket, got %d %s", rec.Code, rec.Body.String())
	}
	var issued struct {
		Ticket string `json:"ticket"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &issued); err != nil || issued.Ticket == "" {
		t.Fatalf("unexpected ticket response: %s", rec.Body.String())
	}
	rec = httptest.NewRecorder()
	m.HandleBootstrap(rec, httptest.NewRequest(http.MethodGet, "/api/auth/bootstrap?ticket="+issued.Ticket, nil))
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/diagnostics" {
		t.Fatalf("expected 302 /diagnostics from issued ticket, got %d loc=%q", rec.Code, rec.Header().Get("Location"))
	}
	rec = httptest.NewRecorder()
	m.HandleBootstrap(rec, httptest.NewRequest(http.MethodGet, "/api/auth/bootstrap?ticket="+issued.Ticket, nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected replayed issued ticket rejected 401, got %d", rec.Code)
	}
}

func TestCompatModeLoopbackRestriction(t *testing.T) {
	if _, err := New(Config{
		Mode:     ModeCompat,
		BindHost: "0.0.0.0",
		Port:     8787,
	}); err == nil || !strings.Contains(err.Error(), "AUTH_COMPAT_NON_LOOPBACK") {
		t.Fatalf("expected compat non-loopback rejection, got %v", err)
	}

	m, err := New(Config{
		Mode:     ModeCompat,
		BindHost: "127.0.0.1",
		Port:     8787,
	})
	if err != nil {
		t.Fatalf("compat loopback should succeed: %v", err)
	}
	protected := m.WrapProtectedFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	// Loopback without creds allowed in compat
	rec := httptest.NewRecorder()
	protected(rec, httptest.NewRequest(http.MethodGet, "/api/overview", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 in compat loopback, got %d", rec.Code)
	}

	// Cross-site origin STILL blocked in compat
	req := httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	req.Header.Set("Origin", "http://192.168.1.99:8787")
	rec = httptest.NewRecorder()
	protected(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-loopback Origin in compat, got %d", rec.Code)
	}
}
