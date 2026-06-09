package server

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/go-chi/chi/v5"
	chimiddleware "github.com/go-chi/chi/v5/middleware"
	"github.com/gorilla/websocket"
	"github.com/sirupsen/logrus"

	wp "github.com/SherClockHolmes/webpush-go"

	"github.com/ekristen/guppi/pkg/activity"
	"github.com/ekristen/guppi/pkg/agentcheck"
	"github.com/ekristen/guppi/pkg/auth"
	"github.com/ekristen/guppi/pkg/common"
	"github.com/ekristen/guppi/pkg/identity"
	"github.com/ekristen/guppi/pkg/peer"
	"github.com/ekristen/guppi/pkg/preferences"
	"github.com/ekristen/guppi/pkg/socket"
	"github.com/ekristen/guppi/pkg/state"
	"github.com/ekristen/guppi/pkg/stats"
	"github.com/ekristen/guppi/pkg/summarize"
	"github.com/ekristen/guppi/pkg/tlscert"
	"github.com/ekristen/guppi/pkg/tmux"
	"github.com/ekristen/guppi/pkg/toolevents"
	"github.com/ekristen/guppi/pkg/webpush"
	"github.com/ekristen/guppi/pkg/ws"
)

type sessionSummaryCacheEntry struct {
	Summary   string
	Title     string
	CreatedAt time.Time
}

func sanitizeTmuxNamePart(s string) string {
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteRune('-')
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "session"
	}
	if len(out) > 80 {
		return out[:80]
	}
	return out
}

func hermesBinaryPath() string {
	if p, err := exec.LookPath("hermes"); err == nil {
		return p
	}
	if _, err := os.Stat("/home/alberto/.local/bin/hermes"); err == nil {
		return "/home/alberto/.local/bin/hermes"
	}
	return "hermes"
}

type hermesCopilotResult struct {
	Text       string `json:"message"`
	SessionID  string `json:"session_id,omitempty"`
	DurationMS int64  `json:"duration_ms"`
	OutputLen  int    `json:"output_len"`
}

var hermesSessionIDRe = regexp.MustCompile(`(?m)^session_id:\s*([^\s]+)\s*$`)

func runHermesCopilot(ctx context.Context, prompt string) (hermesCopilotResult, error) {
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, 20*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, hermesBinaryPath(), "-p", "melmacia-dev", "chat", "-Q", "--source", "tool", "-q", prompt)
	env := append(os.Environ(), "HERMES_QUIET=1", "NO_COLOR=1")
	if key := strings.TrimSpace(os.Getenv("GUPPI_LLM_API_KEY")); key != "" {
		env = append(env, "DEEPSEEK_API_KEY="+key)
	}
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	text := strings.TrimSpace(string(out))
	sessionID := ""
	if m := hermesSessionIDRe.FindStringSubmatch(text); len(m) == 2 {
		sessionID = strings.TrimSpace(m[1])
	}
	result := hermesCopilotResult{Text: text, SessionID: sessionID, DurationMS: time.Since(started).Milliseconds(), OutputLen: len(text)}
	if strings.Contains(text, "Authentication Fails") || strings.Contains(text, "authentication_error") {
		result.Text = "Hermes no puede autenticarse con DeepSeek. Renueva GUPPI_LLM_API_KEY / DEEPSEEK_API_KEY y reinicia GUPPI.\n\nDetalle: " + text
	}
	if ctx.Err() != nil {
		return result, ctx.Err()
	}
	if err != nil {
		if result.Text == "" {
			result.Text = err.Error()
		}
		return result, fmt.Errorf("hermes failed: %w", err)
	}
	return result, nil
}

func readSimpleEnvFile(path string) map[string]string {
	out := map[string]string{}
	b, err := os.ReadFile(path)
	if err != nil {
		return out
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || !strings.Contains(line, "=") {
			continue
		}
		parts := strings.SplitN(line, "=", 2)
		out[strings.TrimSpace(parts[0])] = strings.Trim(strings.TrimSpace(parts[1]), `"'`)
	}
	return out
}

func getenvWithFile(key string, file map[string]string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return strings.TrimSpace(file[key])
}

func newTriageProxy(prefix string) (http.Handler, error) {
	env := readSimpleEnvFile("/home/alberto/workspaces/communication-triage-20260507-172047/.env")
	targetRaw := getenvWithFile("GUPPI_TRIAGE_URL", env)
	if targetRaw == "" {
		targetRaw = "http://127.0.0.1:8787"
	}
	target, err := url.Parse(targetRaw)
	if err != nil {
		return nil, err
	}
	user := getenvWithFile("TRIAGE_AUTH_USER", env)
	pass := getenvWithFile("TRIAGE_AUTH_PASS", env)
	proxy := httputil.NewSingleHostReverseProxy(target)
	origDirector := proxy.Director
	proxy.Director = func(req *http.Request) {
		origDirector(req)
		trimmed := strings.TrimPrefix(req.URL.Path, prefix)
		if trimmed == "" {
			trimmed = "/"
		}
		req.URL.Path = trimmed
		req.URL.RawPath = ""
		req.Host = target.Host
		req.Header.Del("Accept-Encoding")
		if user != "" || pass != "" {
			req.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(user+":"+pass)))
		}
	}
	proxy.ModifyResponse = func(resp *http.Response) error {
		ct := resp.Header.Get("Content-Type")
		if !strings.Contains(ct, "text/html") && !strings.Contains(ct, "javascript") && !strings.Contains(ct, "text/css") {
			return nil
		}
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			return err
		}
		_ = resp.Body.Close()
		text := string(body)
		text = strings.ReplaceAll(text, `src="/assets/`, `src="/triaje/assets/`)
		text = strings.ReplaceAll(text, `href="/assets/`, `href="/triaje/assets/`)
		text = strings.ReplaceAll(text, `"/api/`, `"/triaje/api/`)
		text = strings.ReplaceAll(text, `'\/api/`, `'\/triaje/api/`)
		text = strings.ReplaceAll(text, "`/api/", "`/triaje/api/")
		text = strings.ReplaceAll(text, `fetch("/api`, `fetch("/triaje/api`)
		text = strings.ReplaceAll(text, `fetch('/api`, `fetch('/triaje/api`)
		out := []byte(text)
		resp.Body = io.NopCloser(strings.NewReader(text))
		resp.ContentLength = int64(len(out))
		resp.Header.Del("Content-Encoding")
		resp.Header.Set("Content-Length", strconv.Itoa(len(out)))
		return nil
	}
	return proxy, nil
}

var sessionSummaryCache = struct {
	sync.Mutex
	items    map[string]sessionSummaryCacheEntry
	inflight map[string]chan struct{}
}{
	items:    make(map[string]sessionSummaryCacheEntry),
	inflight: make(map[string]chan struct{}),
}

type Options struct {
	Port            int
	Host            string
	SocketPath      string
	NotionToken     string
	Client          *tmux.Client
	StateMgr        *state.Manager
	Tracker         *toolevents.Tracker
	ActivityTracker *activity.Tracker
	PushKeys        *webpush.VAPIDKeys
	PushStore       *webpush.Store
	PrefStore       *preferences.Store
	AuthEnabled     bool
	PasswordStore   *auth.PasswordStore
	SessionMgr      *auth.SessionManager
	TLSConfig       *tls.Config
	TLSFingerprint  string // hex SHA256 of leaf TLS cert (set automatically)
	CertReloader    *tlscert.CertReloader
	CACertPEM       string // CA certificate PEM for pairing (empty when using external certs)
	PeerMgr         *peer.Manager
	PeerHandler     *peer.Handler
	PairingMgr      *identity.PairingManager
	PTYRelay        *peer.PTYRelay
	Detector        *toolevents.Detector
	LocalOnly       bool
}

// handleRemoteSession handles a terminal session request for a remote peer.
// It tells the peer to spawn a PTY, then bridges the browser WS to the peer's PTY WS.
func handleRemoteSession(w http.ResponseWriter, r *http.Request, opts *Options, hostID string) {
	sessionName := r.URL.Query().Get("name")
	if sessionName == "" {
		http.Error(w, "missing session name", http.StatusBadRequest)
		return
	}

	cols := uint16(80)
	rows := uint16(24)
	if c := r.URL.Query().Get("cols"); c != "" {
		if v, err := strconv.ParseUint(c, 10, 16); err == nil && v > 0 {
			cols = uint16(v)
		}
	}
	if rv := r.URL.Query().Get("rows"); rv != "" {
		if v, err := strconv.ParseUint(rv, 10, 16); err == nil && v > 0 {
			rows = uint16(v)
		}
	}

	// Get the peer connection
	peerConn := opts.PeerMgr.GetPeerConnection(hostID)
	if peerConn == nil {
		http.Error(w, "peer not connected", http.StatusBadGateway)
		return
	}

	// Upgrade browser to WebSocket
	upgrader := websocket.Upgrader{
		CheckOrigin:    ws.CheckSameOrigin,
		ReadBufferSize: 1024, WriteBufferSize: 1024 * 16,
	}
	browserWS, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer browserWS.Close()

	// Generate stream ID and register pending relay
	streamID := peer.GenerateStreamID()
	pending := opts.PTYRelay.RegisterPending(streamID, hostID, browserWS)
	defer opts.PTYRelay.Remove(streamID)

	// Tell the peer to open a PTY
	msg, _ := peer.NewMessage(peer.MsgPTYOpen, peer.PTYOpenPayload{
		StreamID: streamID,
		Session:  sessionName,
		Cols:     cols,
		Rows:     rows,
	})
	select {
	case peerConn.Send <- msg:
	default:
		return
	}

	// Wait for the peer to connect its PTY WebSocket
	select {
	case peerWS := <-pending.Ready:
		if peerWS == nil {
			return
		}
		// Bridge the two WebSocket connections
		peer.Bridge(browserWS, peerWS, streamID)
	case <-time.After(15 * time.Second):
		return
	}
}

func Run(ctx context.Context, opts *Options) error {
	logger := logrus.WithField("component", "server")

	tlsEnabled := opts.TLSConfig != nil
	secureCookies := tlsEnabled

	r := chi.NewRouter()
	r.Use(chimiddleware.Recoverer)
	r.Use(chimiddleware.StripSlashes)
	r.Use(chimiddleware.RequestID)

	// API routes
	r.Route("/api", func(r chi.Router) {
		// Public auth endpoints (no middleware)
		r.Get("/auth/status", auth.StatusHandler(opts.AuthEnabled, opts.PasswordStore))
		if opts.AuthEnabled {
			r.Post("/auth/setup", auth.SetupHandler(opts.PasswordStore, opts.SessionMgr, secureCookies))
			r.Post("/auth/login", auth.LoginHandler(opts.PasswordStore, opts.SessionMgr, secureCookies))
			r.Post("/auth/logout", auth.LogoutHandler(opts.SessionMgr))
			r.Get("/auth/check", auth.CheckHandler(opts.SessionMgr))
		}

		// TLS status — tells frontend whether CA cert is available for trust
		r.Get("/tls/status", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]bool{
				"ca_available": opts.CACertPEM != "",
			})
		})

		// TLS CA certificate download — public, no auth required
		r.Get("/tls/ca.crt", func(w http.ResponseWriter, r *http.Request) {
			if opts.CACertPEM == "" {
				http.Error(w, "no CA certificate available", http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", "application/x-x509-ca-cert")
			w.Header().Set("Content-Disposition", `attachment; filename="guppi-ca.crt"`)
			w.Write([]byte(opts.CACertPEM))
		})

		// Apple mobileconfig profile for CA trust — public, no auth required
		r.Get("/tls/ca.mobileconfig", func(w http.ResponseWriter, r *http.Request) {
			if opts.CACertPEM == "" {
				http.Error(w, "no CA certificate available", http.StatusNotFound)
				return
			}
			profile := buildMobileConfig(opts.CACertPEM)
			w.Header().Set("Content-Type", "application/x-apple-aspen-config")
			w.Header().Set("Content-Disposition", `attachment; filename="guppi-ca.mobileconfig"`)
			w.Write(profile)
		})

		// Version endpoint — public, no auth required
		r.Get("/version", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]string{
				"version": common.VERSION,
				"commit":  common.COMMIT,
			})
		})

		// Tool event ingest — no auth required (used by local CLI via unix socket)
		r.Post("/tool-event", func(w http.ResponseWriter, r *http.Request) {
			body, err := io.ReadAll(io.LimitReader(r.Body, 4096))
			if err != nil {
				http.Error(w, "bad request", http.StatusBadRequest)
				return
			}

			logrus.WithField("raw_body", string(body)).Trace("tool-event API: received request")

			var evt toolevents.Event
			if err := json.Unmarshal(body, &evt); err != nil {
				logrus.WithError(err).WithField("raw_body", string(body)).Trace("tool-event API: JSON parse failed")
				http.Error(w, "invalid JSON", http.StatusBadRequest)
				return
			}

			if evt.Tool == "" || evt.Status == "" || evt.Session == "" {
				logrus.WithFields(logrus.Fields{
					"tool": evt.Tool, "status": evt.Status, "session": evt.Session,
				}).Trace("tool-event API: missing required fields")
				http.Error(w, "tool, status, and session are required", http.StatusBadRequest)
				return
			}

			// Stamp local host identity when running in multi-host mode
			if opts.PeerMgr != nil && evt.Host == "" {
				evt.Host = opts.PeerMgr.LocalID()
				evt.HostName = opts.PeerMgr.LocalName()
			}

			logrus.WithFields(logrus.Fields{
				"tool":    evt.Tool,
				"status":  evt.Status,
				"session": evt.Session,
				"window":  evt.Window,
				"pane":    evt.Pane,
				"message": evt.Message,
				"host":    evt.Host,
			}).Debug("received tool event via API")

			opts.Tracker.Record(&evt)
			w.WriteHeader(http.StatusNoContent)
		})

		// Session summary via LLM
		r.Get("/session/summarize", func(w http.ResponseWriter, r *http.Request) {
			name := r.URL.Query().Get("name")
			title := strings.TrimSpace(r.URL.Query().Get("title"))
			force := r.URL.Query().Get("force") == "1" || r.URL.Query().Get("force") == "true"
			logrus.WithFields(logrus.Fields{"session": name, "title": title, "force": force}).Info("summarize: request received")
			if name == "" {
				http.Error(w, "name is required", http.StatusBadRequest)
				return
			}

			if !force {
				for {
					sessionSummaryCache.Lock()
					cached, ok := sessionSummaryCache.items[name]
					if ok && cached.Title == title {
						sessionSummaryCache.Unlock()
						w.Header().Set("Content-Type", "application/json")
						json.NewEncoder(w).Encode(map[string]interface{}{
							"summary": cached.Summary,
							"cached":  true,
							"created": cached.CreatedAt.Format(time.RFC3339),
						})
						return
					}
					ch, generating := sessionSummaryCache.inflight[name]
					if !generating {
						ch = make(chan struct{})
						sessionSummaryCache.inflight[name] = ch
						sessionSummaryCache.Unlock()
						defer func() {
							sessionSummaryCache.Lock()
							delete(sessionSummaryCache.inflight, name)
							close(ch)
							sessionSummaryCache.Unlock()
						}()
						break
					}
					sessionSummaryCache.Unlock()
					select {
					case <-ch:
						continue
					case <-r.Context().Done():
						return
					}
				}
			}

			cfg := summarize.DefaultConfig()
			logrus.WithField("api_key_set", cfg.APIKey != "").Info("summarize: config loaded")
			if cfg.APIKey == "" {
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]string{"summary": "", "error": "GUPPI_LLM_API_KEY not configured"})
				return
			}
			content, err := opts.Client.CapturePaneLines(name, 200)
			if err != nil {
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]string{"summary": "", "error": err.Error()})
				return
			}
			ctx, cancel := context.WithTimeout(r.Context(), cfg.Timeout)
			defer cancel()
			taskName := name
			if title != "" {
				taskName = name + " — " + title
			}
			summary, err := cfg.SummarizeSession(ctx, taskName, content)
			if err != nil {
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]string{"summary": "", "error": err.Error()})
				return
			}

			sessionSummaryCache.Lock()
			sessionSummaryCache.items[name] = sessionSummaryCacheEntry{Summary: summary, Title: title, CreatedAt: time.Now()}
			sessionSummaryCache.Unlock()

			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]interface{}{"summary": summary, "cached": false})
		})

		// Capture pane content for context panel
		r.Get("/session/capture", func(w http.ResponseWriter, r *http.Request) {
			name := r.URL.Query().Get("name")
			lines := r.URL.Query().Get("lines")
			if name == "" {
				http.Error(w, "name is required", http.StatusBadRequest)
				return
			}
			n, _ := strconv.Atoi(lines)
			if n <= 0 || n > 200 {
				n = 40
			}
			content, err := opts.Client.CapturePaneLines(name, n)
			if err != nil {
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]string{"content": "", "error": err.Error()})
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]string{"content": content})
		})

		// Protected API routes
		r.Group(func(r chi.Router) {
			if opts.AuthEnabled {
				r.Use(auth.Middleware(opts.SessionMgr))
			}

			// Native Triaje API proxy for GUPPI-integrated views.
			if triageAPIProxy, err := newTriageProxy("/api/triaje"); err == nil {
				r.Handle("/triaje", triageAPIProxy)
				r.Handle("/triaje/*", triageAPIProxy)
			} else {
				logger.WithError(err).Warn("triaje API proxy disabled")
			}

			// Hermes Copilot — asks the melmacia-dev profile to take control through a headless backend call.
			r.Post("/hermes/control", func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Session  string   `json:"session"`
					Sessions []string `json:"sessions,omitempty"`
					Mode     string   `json:"mode,omitempty"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.Session) == "" {
					http.Error(w, "session is required", http.StatusBadRequest)
					return
				}
				// Build session context — support multi-session
				sessionNames := req.Sessions
				if len(sessionNames) == 0 {
					sessionNames = []string{strings.TrimSpace(req.Session)}
				}
				sessionContexts := ""
				for _, name := range sessionNames {
					name = strings.TrimSpace(name)
					if name == "" {
						continue
					}
					c, _ := opts.Client.CapturePaneLines(name, 80)
					sessionContexts += fmt.Sprintf("\n=== Sesión: %s ===\n%s\n", name, c)
				}
				sessionList := strings.Join(sessionNames, ", ")
				prompt := fmt.Sprintf(`Actúas como Copilot para Melmacia Dev. Lee tu SOUL.md para instrucciones completas.

El usuario ha pulsado: TOMA EL CONTROL.
Sesiones asignadas: %s
Modo solicitado: %s

Contexto de las sesiones:
%s

Responde en español. Sigue las instrucciones de tu SOUL.md sobre gestión multi-sesión, fase de recogida de información, planificación, y protocolo de inyección.`, sessionList, req.Mode, sessionContexts)
				answer, err := runHermesCopilot(r.Context(), prompt)
				w.Header().Set("Content-Type", "application/json")
				if err != nil {
					json.NewEncoder(w).Encode(map[string]interface{}{"ok": false, "message": answer.Text, "error": err.Error(), "session_id": answer.SessionID, "duration_ms": answer.DurationMS, "output_len": answer.OutputLen})
					return
				}
				json.NewEncoder(w).Encode(map[string]interface{}{"ok": true, "message": answer.Text, "session_id": answer.SessionID, "duration_ms": answer.DurationMS, "output_len": answer.OutputLen})
			})

			// Hermes Copilot chat — sends a follow-up message through the same headless channel.
			r.Post("/hermes/message", func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Session    string   `json:"session"`
					Sessions   []string `json:"sessions,omitempty"`
					Mode       string   `json:"mode,omitempty"`
					Message    string   `json:"message"`
					Transcript string   `json:"transcript,omitempty"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.Session) == "" || strings.TrimSpace(req.Message) == "" {
					http.Error(w, "session and message are required", http.StatusBadRequest)
					return
				}
				// Build session context — support multi-session
				sessionNames := req.Sessions
				if len(sessionNames) == 0 {
					sessionNames = []string{strings.TrimSpace(req.Session)}
				}
				sessionContexts := ""
				for _, name := range sessionNames {
					name = strings.TrimSpace(name)
					if name == "" {
						continue
					}
					c, _ := opts.Client.CapturePaneLines(name, 80)
					sessionContexts += fmt.Sprintf("\n=== Sesión: %s ===\n%s\n", name, c)
				}
				sessionList := strings.Join(sessionNames, ", ")
				prompt := fmt.Sprintf(`Actúas como Copilot para Melmacia Dev. Lee tu SOUL.md para instrucciones completas.

Sesiones asignadas: %s
Modo solicitado: %s

Transcripción reciente del panel GUPPI:
---
%s
---

Contexto de las sesiones:
%s

Mensaje del usuario:
%s

Responde en español. Sigue las instrucciones de tu SOUL.md sobre gestión multi-sesión, fase de recogida de información, planificación, y protocolo de inyección.`, sessionList, req.Mode, req.Transcript, sessionContexts, req.Message)
				answer, err := runHermesCopilot(r.Context(), prompt)
				w.Header().Set("Content-Type", "application/json")
				if err != nil {
					json.NewEncoder(w).Encode(map[string]interface{}{"ok": false, "message": answer.Text, "error": err.Error(), "session_id": answer.SessionID, "duration_ms": answer.DurationMS, "output_len": answer.OutputLen})
					return
				}
				json.NewEncoder(w).Encode(map[string]interface{}{"ok": true, "message": answer.Text, "session_id": answer.SessionID, "duration_ms": answer.DurationMS, "output_len": answer.OutputLen})
			})

			// Hermes Copilot injection — paste approved text into the visible tmux session.
			r.Post("/hermes/inject", func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Session string `json:"session"`
					Text    string `json:"text"`
					Enter   bool   `json:"enter,omitempty"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.Session) == "" || req.Text == "" {
					http.Error(w, "session and text are required", http.StatusBadRequest)
					return
				}
				if strings.HasPrefix(req.Session, tmux.HiddenHermesSessionPrefix()) {
					http.Error(w, "cannot inject into hidden Hermes session", http.StatusBadRequest)
					return
				}
				// The visible session is usually a Pi/Codex-style TUI where plain newlines submit
				// the prompt. Convert multiline injections to Shift+Enter CSI-u sequences so the
				// entire Copilot instruction lands as one prompt, then optionally send one final
				// Enter below.
				text := strings.TrimRight(req.Text, "\r\n")
				text = strings.ReplaceAll(text, "\r\n", "\n")
				text = strings.ReplaceAll(text, "\r", "\n")
				text = strings.ReplaceAll(text, "\n", "\x1b[13;2u")
				if err := opts.Client.PasteText(strings.TrimSpace(req.Session), text); err != nil {
					http.Error(w, err.Error(), http.StatusInternalServerError)
					return
				}
				if req.Enter {
					_, _ = opts.Client.Exec("send-keys", "-t", strings.TrimSpace(req.Session), "Enter")
				}
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]bool{"ok": true})
			})

			// Agent status — check which agents are installed/configured
			r.Get("/agent-status", func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(agentcheck.CheckAgents())
			})

			r.Get("/sessions", func(w http.ResponseWriter, r *http.Request) {
				var sessions []*tmux.Session
				if opts.PeerMgr != nil && !opts.LocalOnly {
					sessions = opts.PeerMgr.GetAllSessions()
				} else {
					sessions = opts.StateMgr.GetSessions()
				}
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(sessions)
			})

			r.Get("/hosts", func(w http.ResponseWriter, r *http.Request) {
				if opts.PeerMgr != nil {
					w.Header().Set("Content-Type", "application/json")
					json.NewEncoder(w).Encode(opts.PeerMgr.GetHosts())
				} else {
					w.Header().Set("Content-Type", "application/json")
					json.NewEncoder(w).Encode([]interface{}{})
				}
			})

			r.Post("/session/new", func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Name string `json:"name"`
					Host string `json:"host,omitempty"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Name == "" {
					http.Error(w, "name is required", http.StatusBadRequest)
					return
				}

				// Remote host — forward via peer connection
				if req.Host != "" && opts.PeerMgr != nil && !opts.PeerMgr.IsLocal(req.Host) {
					peerConn := opts.PeerMgr.GetPeerConnection(req.Host)
					if peerConn == nil {
						http.Error(w, "peer not connected", http.StatusBadGateway)
						return
					}
					params, _ := json.Marshal(map[string]string{"name": req.Name})
					msg, _ := peer.NewMessage(peer.MsgSessionAction, peer.SessionActionPayload{
						Action: "new",
						Params: params,
					})
					select {
					case peerConn.Send <- msg:
						w.WriteHeader(http.StatusNoContent)
					default:
						http.Error(w, "peer send queue full", http.StatusBadGateway)
					}
					return
				}

				if err := opts.Client.NewSession(req.Name); err != nil {
					http.Error(w, err.Error(), http.StatusInternalServerError)
					return
				}
				// Trigger state refresh so WebSocket clients get notified
				if fresh, err := opts.Client.ListSessions(); err == nil {
					opts.StateMgr.UpdateSessions(fresh)
				}
				w.WriteHeader(http.StatusNoContent)
			})

			r.Post("/session/rename", func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					OldName string `json:"old_name"`
					NewName string `json:"new_name"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.OldName == "" || req.NewName == "" {
					http.Error(w, "old_name and new_name are required", http.StatusBadRequest)
					return
				}
				if err := opts.Client.RenameSession(req.OldName, req.NewName); err != nil {
					http.Error(w, err.Error(), http.StatusInternalServerError)
					return
				}
				if fresh, err := opts.Client.ListSessions(); err == nil {
					opts.StateMgr.UpdateSessions(fresh)
				}
				w.WriteHeader(http.StatusNoContent)
			})

			r.Post("/session/kill", func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Session string `json:"session"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Session == "" {
					http.Error(w, "session is required", http.StatusBadRequest)
					return
				}
				if err := opts.Client.KillSession(req.Session); err != nil {
					http.Error(w, err.Error(), http.StatusInternalServerError)
					return
				}
				if fresh, err := opts.Client.ListSessions(); err == nil {
					opts.StateMgr.UpdateSessions(fresh)
				}
				w.WriteHeader(http.StatusNoContent)
			})

			r.Post("/session/start-pi", func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Name   string `json:"name"`
					Prompt string `json:"prompt"`
					Cwd    string `json:"cwd,omitempty"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.Name) == "" || strings.TrimSpace(req.Prompt) == "" {
					http.Error(w, "name and prompt are required", http.StatusBadRequest)
					return
				}
				cwd := strings.TrimSpace(req.Cwd)
				if cwd == "" {
					cwd = "/home/alberto/repos/guppi"
				}
				shellCommand := fmt.Sprintf("cd %s && exec pi %s", strconv.Quote(cwd), strconv.Quote(strings.TrimSpace(req.Prompt)))
				cmd := exec.Command("tmux", "new-session", "-d", "-s", strings.TrimSpace(req.Name), shellCommand)
				if err := cmd.Run(); err != nil {
					http.Error(w, "failed to create pi session: "+err.Error(), http.StatusInternalServerError)
					return
				}
				if fresh, err := opts.Client.ListSessions(); err == nil {
					opts.StateMgr.UpdateSessions(fresh)
				}
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]string{"session": strings.TrimSpace(req.Name), "status": "created"})
			})

			r.Post("/session/start", func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					TaskID      string `json:"task_id"`
					Title       string `json:"title"`
					Body        string `json:"body,omitempty"`
					Workspace   string `json:"workspace,omitempty"`
					Attachments []struct {
						Name string `json:"name"`
						Path string `json:"path"`
					} `json:"attachments,omitempty"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.TaskID == "" {
					http.Error(w, "task_id is required", http.StatusBadRequest)
					return
				}

				// Inject system-level context from MEMORY.md for workspace setup
				attachmentLines := []string{}
				for _, a := range req.Attachments {
					if a.Path != "" {
						label := a.Name
						if label == "" {
							label = a.Path
						}
						attachmentLines = append(attachmentLines, fmt.Sprintf("- %s: %s", label, a.Path))
					}
				}
				prompt := fmt.Sprintf(`Eres asistente de código encargado de la tarea %s: %s.

Descripción / instrucciones:
%s

Adjuntos:
%s

Tus objetivos:
1. Revisa la descripción de la tarea en Notion y el contexto anterior
2. Propón un plan de trabajo detallado
3. Identifica dudas o puntos que necesiten aclaración
4. Antes de empezar, crea un workspace aislado siguiendo las reglas del proyecto`, req.TaskID, req.Title, strings.TrimSpace(req.Body), strings.Join(attachmentLines, "\n"))

				sessionName := req.TaskID
				if req.Workspace != "" {
					sessionName = req.Workspace
				}

				// Create tmux session running pi with the task prompt
				cmd := exec.Command("tmux", "new-session", "-d", "-s", sessionName,
					"pi", prompt)
				if err := cmd.Run(); err != nil {
					http.Error(w, "failed to create session: "+err.Error(), http.StatusInternalServerError)
					return
				}

				// Refresh guppi session list
				if fresh, err := opts.Client.ListSessions(); err == nil {
					opts.StateMgr.UpdateSessions(fresh)
				}

				json.NewEncoder(w).Encode(map[string]string{
					"session": sessionName,
					"status":  "created",
				})
			})

			r.Post("/session/select-window", func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Session string `json:"session"`
					Window  int    `json:"window"`
					Host    string `json:"host,omitempty"`
					Pane    string `json:"pane,omitempty"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Session == "" {
					http.Error(w, "session and window are required", http.StatusBadRequest)
					return
				}

				// Remote host — forward via peer connection
				if req.Host != "" && opts.PeerMgr != nil && !opts.PeerMgr.IsLocal(req.Host) {
					peerConn := opts.PeerMgr.GetPeerConnection(req.Host)
					if peerConn == nil {
						http.Error(w, "peer not connected", http.StatusBadGateway)
						return
					}
					params, _ := json.Marshal(map[string]interface{}{
						"session": req.Session,
						"window":  req.Window,
						"pane":    req.Pane,
					})
					msg, _ := peer.NewMessage(peer.MsgSessionAction, peer.SessionActionPayload{
						Action: "select-window",
						Params: params,
					})
					select {
					case peerConn.Send <- msg:
						w.WriteHeader(http.StatusNoContent)
					default:
						http.Error(w, "peer send queue full", http.StatusBadGateway)
					}
					return
				}

				index := fmt.Sprintf("%d", req.Window)
				if err := opts.Client.SelectWindow(req.Session, index); err != nil {
					http.Error(w, err.Error(), http.StatusInternalServerError)
					return
				}
				if req.Pane != "" {
					if err := opts.Client.SelectPane(req.Pane); err != nil {
						logrus.WithError(err).Warn("failed to select pane")
					}
				}
				w.WriteHeader(http.StatusNoContent)
			})

			// Tool event query/management (auth-protected)
			r.Get("/tool-events", func(w http.ResponseWriter, r *http.Request) {
				session := r.URL.Query().Get("session")
				var events []*toolevents.Event
				if session != "" {
					events = opts.Tracker.GetForSession(session)
				} else {
					events = opts.Tracker.GetAll()
				}

				// Merge in auto-detected agents that don't have a tracked event.
				// These are "active" agents found via process-tree inspection
				// (e.g. codex/copilot running as node).
				if opts.Detector != nil {
					tracked := make(map[string]bool)
					for _, evt := range events {
						if evt.Pane != "" {
							tracked[evt.Pane] = true
						}
					}
					for paneID, tool := range opts.Detector.DetectedPanes() {
						if tracked[paneID] {
							continue
						}
						info := opts.Detector.PaneInfo(paneID)
						if session != "" && info.Session != session {
							continue
						}
						evt := &toolevents.Event{
							Tool:         tool,
							Status:       toolevents.StatusActive,
							Session:      info.Session,
							Window:       info.Window,
							Pane:         paneID,
							Message:      "auto-detected",
							AutoDetected: true,
						}
						// Stamp local host identity so frontend session key matching works
						if opts.PeerMgr != nil {
							evt.Host = opts.PeerMgr.LocalID()
							evt.HostName = opts.PeerMgr.LocalName()
						}
						events = append(events, evt)
					}
				}

				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(events)
			})

			r.Delete("/tool-events", func(w http.ResponseWriter, r *http.Request) {
				opts.Tracker.ClearAll()
				w.WriteHeader(http.StatusNoContent)
			})

			r.Delete("/tool-event", func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Host    string `json:"host"`
					Session string `json:"session"`
					Window  int    `json:"window"`
					Pane    string `json:"pane"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Session == "" {
					http.Error(w, "session is required", http.StatusBadRequest)
					return
				}
				opts.Tracker.Clear(req.Host, req.Session, req.Window, req.Pane)
				w.WriteHeader(http.StatusNoContent)
			})

			// Stats endpoint — aggregate overview data
			r.Get("/stats", func(w http.ResponseWriter, r *http.Request) {
				sessions := opts.StateMgr.GetSessions()
				allPanes, _ := opts.Client.ListAllPanes()

				agentCommands := map[string]bool{
					"claude": true, "codex": true, "copilot": true, "opencode": true,
				}
				totalWindows := 0
				attachedSessions := 0
				agentPanes := 0
				for _, s := range sessions {
					if s.Attached {
						attachedSessions++
					}
					totalWindows += len(s.Windows)
				}

				// Build a set of panes with known agent tool events (from hooks
				// or process-tree detection). This catches agents like codex and
				// copilot that show up as "node" in pane_current_command.
				toolEvents := opts.Tracker.GetAll()
				agentEventPanes := make(map[string]bool)
				for _, evt := range toolEvents {
					if evt.Pane != "" {
						agentEventPanes[evt.Pane] = true
					}
				}
				// Also include panes detected via process tree inspection
				if opts.Detector != nil {
					for paneID := range opts.Detector.DetectedPanes() {
						agentEventPanes[paneID] = true
					}
				}

				for _, p := range allPanes {
					if agentCommands[p.CurrentCommand] || agentEventPanes[p.ID] {
						agentPanes++
					}
				}
				waitingAgents := 0
				errorAgents := 0
				for _, evt := range toolEvents {
					switch evt.Status {
					case "waiting":
						waitingAgents++
					case "error":
						errorAgents++
					}
				}

				result := map[string]interface{}{
					"sessions": map[string]int{
						"total":    len(sessions),
						"attached": attachedSessions,
						"detached": len(sessions) - attachedSessions,
					},
					"windows":     totalWindows,
					"panes":       len(allPanes),
					"agent_panes": agentPanes,
					"agents": map[string]int{
						"active":  agentPanes,
						"waiting": waitingAgents,
						"error":   errorAgents,
					},
					"processes": stats.ProcessCountsFromSessions(sessions),
					"system":    stats.SystemStats(),
				}

				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(result)
			})

			// Activity endpoints
			r.Get("/activity", func(w http.ResponseWriter, r *http.Request) {
				session := r.URL.Query().Get("session")
				w.Header().Set("Content-Type", "application/json")
				if session != "" {
					snap := opts.ActivityTracker.Get(session)
					// Stamp host on local snapshot in multi-host mode
					if snap != nil && opts.PeerMgr != nil && snap.Host == "" {
						snap.Host = opts.PeerMgr.LocalID()
					}
					json.NewEncoder(w).Encode(snap)
				} else {
					snapshots := opts.ActivityTracker.GetAll()
					// Stamp host on local snapshots in multi-host mode
					if opts.PeerMgr != nil {
						localID := opts.PeerMgr.LocalID()
						for _, s := range snapshots {
							if s.Host == "" {
								s.Host = localID
							}
						}
						// Merge in peer activity if not local-only
						if !opts.LocalOnly {
							peerActivity := opts.PeerMgr.GetAllActivity()
							snapshots = append(snapshots, peerActivity...)
						}
					}
					json.NewEncoder(w).Encode(snapshots)
				}
			})

			// Task board — enriched session status for task sessions (TAR-*)
			r.Get("/sessions/status", func(w http.ResponseWriter, r *http.Request) {
				var sessions []*tmux.Session
				if opts.PeerMgr != nil && !opts.LocalOnly {
					sessions = opts.PeerMgr.GetAllSessions()
				} else {
					sessions = opts.StateMgr.GetSessions()
				}

				// Get tool events for enrichment
				allEvents := opts.Tracker.GetAll()
				// Also merge auto-detected agents
				if opts.Detector != nil {
					tracked := make(map[string]bool)
					for _, evt := range allEvents {
						if evt.Pane != "" {
							tracked[evt.Pane] = true
						}
					}
					for paneID, tool := range opts.Detector.DetectedPanes() {
						if tracked[paneID] {
							continue
						}
						info := opts.Detector.PaneInfo(paneID)
						evt := &toolevents.Event{
							Tool:         tool,
							Status:       toolevents.StatusActive,
							Session:      info.Session,
							Window:       info.Window,
							Pane:         paneID,
							Message:      "auto-detected",
							AutoDetected: true,
						}
						if opts.PeerMgr != nil {
							evt.Host = opts.PeerMgr.LocalID()
							evt.HostName = opts.PeerMgr.LocalName()
						}
						allEvents = append(allEvents, evt)
					}
				}

				type SessionStatus struct {
					Name         string    `json:"name"`
					Host         string    `json:"host,omitempty"`
					HostName     string    `json:"host_name,omitempty"`
					AgentTool    string    `json:"agent_tool,omitempty"`
					AgentStatus  string    `json:"agent_status,omitempty"`
					AgentMessage string    `json:"agent_message,omitempty"`
					LastActivity time.Time `json:"last_activity"`
					WindowCount  int       `json:"window_count"`
					Attached     bool      `json:"attached"`
					Created      time.Time `json:"created"`
				}

				// Build event index by session name for quick lookup
				eventsBySession := make(map[string][]*toolevents.Event)
				for _, evt := range allEvents {
					key := evt.Session
					if evt.Host != "" {
						key = evt.Host + "/" + evt.Session
					}
					eventsBySession[key] = append(eventsBySession[key], evt)
				}

				var result []SessionStatus
				for _, s := range sessions {
					if !strings.HasPrefix(s.Name, "TAR-") {
						continue
					}

					ss := SessionStatus{
						Name:         s.Name,
						Host:         s.Host,
						HostName:     s.HostName,
						LastActivity: s.LastActivity,
						WindowCount:  len(s.Windows),
						Attached:     s.Attached,
						Created:      s.Created,
					}

					key := s.Name
					if s.Host != "" {
						key = s.Host + "/" + s.Name
					}
					events := eventsBySession[key]
					priority := map[string]int{"waiting": 0, "error": 1, "active": 2, "completed": 3}
					bestIdx := -1
					bestPri := 99
					for i, evt := range events {
						if p, ok := priority[string(evt.Status)]; ok && p < bestPri {
							bestPri = p
							bestIdx = i
						}
					}
					if bestIdx >= 0 {
						ss.AgentTool = string(events[bestIdx].Tool)
						ss.AgentStatus = string(events[bestIdx].Status)
						ss.AgentMessage = events[bestIdx].Message
					}

					result = append(result, ss)
				}

				if result == nil {
					result = []SessionStatus{}
				}

				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(result)
			})

			// Push notification endpoints
			r.Get("/push/vapid-key", func(w http.ResponseWriter, r *http.Request) {
				if opts.PushKeys == nil {
					http.Error(w, "push notifications not configured", http.StatusServiceUnavailable)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]string{
					"public_key": opts.PushKeys.PublicKey,
				})
			})

			r.Post("/push/subscribe", func(w http.ResponseWriter, r *http.Request) {
				if opts.PushStore == nil {
					http.Error(w, "push notifications not configured", http.StatusServiceUnavailable)
					return
				}
				var sub wp.Subscription
				if err := json.NewDecoder(r.Body).Decode(&sub); err != nil || sub.Endpoint == "" {
					http.Error(w, "invalid subscription", http.StatusBadRequest)
					return
				}
				opts.PushStore.Add(&sub)
				w.WriteHeader(http.StatusNoContent)
			})

			r.Post("/push/unsubscribe", func(w http.ResponseWriter, r *http.Request) {
				if opts.PushStore == nil {
					http.Error(w, "push notifications not configured", http.StatusServiceUnavailable)
					return
				}
				var req struct {
					Endpoint string `json:"endpoint"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Endpoint == "" {
					http.Error(w, "endpoint is required", http.StatusBadRequest)
					return
				}
				opts.PushStore.Remove(req.Endpoint)
				w.WriteHeader(http.StatusNoContent)
			})

			// Preferences endpoints
			r.Get("/preferences", func(w http.ResponseWriter, r *http.Request) {
				var prefs *preferences.Preferences
				if opts.PrefStore != nil {
					prefs = opts.PrefStore.Get()
				} else {
					prefs = preferences.Default()
				}
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(prefs)
			})

			r.Put("/preferences", func(w http.ResponseWriter, r *http.Request) {
				if opts.PrefStore == nil {
					http.Error(w, "preferences not available", http.StatusServiceUnavailable)
					return
				}
				var prefs preferences.Preferences
				if err := json.NewDecoder(r.Body).Decode(&prefs); err != nil {
					http.Error(w, "invalid JSON", http.StatusBadRequest)
					return
				}
				if err := opts.PrefStore.Update(&prefs); err != nil {
					http.Error(w, err.Error(), http.StatusInternalServerError)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(&prefs)
			})

			// File upload — saves to /tmp/guppi-uploads/YYYY-MM-DD/ with random names
			r.Post("/upload", func(w http.ResponseWriter, r *http.Request) {
				if err := r.ParseMultipartForm(50 << 20); err != nil {
					http.Error(w, "upload too large", http.StatusRequestEntityTooLarge)
					return
				}
				file, header, err := r.FormFile("file")
				if err != nil {
					http.Error(w, "no file", http.StatusBadRequest)
					return
				}
				defer file.Close()

				// Date-based subfolder for easy cleanup
				today := time.Now().Format("2006-01-02")
				uploadDir := filepath.Join("/tmp/guppi-uploads", today)
				os.MkdirAll(uploadDir, 0755)

				// Random name, keep original extension
				ext := filepath.Ext(header.Filename)
				if ext == "" {
					ext = ".png"
				}
				randomName := fmt.Sprintf("%x%s", time.Now().UnixNano(), ext)
				dstPath := filepath.Join(uploadDir, randomName)
				dst, err := os.Create(dstPath)
				if err != nil {
					http.Error(w, "save failed", http.StatusInternalServerError)
					return
				}
				defer dst.Close()
				io.Copy(dst, file)

				json.NewEncoder(w).Encode(map[string]string{
					"path": dstPath,
					"name": header.Filename,
				})
			})

			queryNotionTitleOptions := func(dbID string) ([]map[string]string, error) {
				bodyBytes, _ := json.Marshal(map[string]interface{}{"page_size": 100})
				nreq, _ := http.NewRequest("POST", "https://api.notion.com/v1/databases/"+dbID+"/query", strings.NewReader(string(bodyBytes)))
				nreq.Header.Set("Authorization", "Bearer "+opts.NotionToken)
				nreq.Header.Set("Notion-Version", "2022-06-28")
				nreq.Header.Set("Content-Type", "application/json")
				resp, err := http.DefaultClient.Do(nreq)
				if err != nil {
					return nil, err
				}
				defer resp.Body.Close()
				respBody, _ := io.ReadAll(resp.Body)
				if resp.StatusCode < 200 || resp.StatusCode >= 300 {
					return nil, fmt.Errorf("notion query failed: %s", string(respBody))
				}
				var page struct {
					Results []struct {
						ID         string `json:"id"`
						Properties map[string]struct {
							Type  string `json:"type"`
							Title []struct {
								PlainText string `json:"plain_text"`
							} `json:"title"`
						} `json:"properties"`
					} `json:"results"`
				}
				if err := json.Unmarshal(respBody, &page); err != nil {
					return nil, err
				}
				options := []map[string]string{}
				for _, r := range page.Results {
					label := ""
					for _, p := range r.Properties {
						if p.Type == "title" && len(p.Title) > 0 {
							label = p.Title[0].PlainText
							break
						}
					}
					if label != "" {
						options = append(options, map[string]string{"id": r.ID, "name": label})
					}
				}
				return options, nil
			}

			// Options for creating Notion tasks: people, clients and projects.
			r.Get("/notion/task-options", func(w http.ResponseWriter, r *http.Request) {
				if opts.NotionToken == "" {
					http.Error(w, "Notion token not configured", http.StatusServiceUnavailable)
					return
				}
				users := []map[string]string{
					{"id": "8acc5918-3e63-400c-8925-70f8f2753aa4", "name": "Alberto Burgos"},
					{"id": "8d33881f-cff1-4eb5-b9fb-0e465df64720", "name": "Andrés Novella"},
					{"id": "97e51e26-420b-4d61-bf01-90b6f5ba9619", "name": "Carlos Ramírez"},
					{"id": "f97bbc8e-c71d-4d6e-acf5-a66a2fa7b58b", "name": "Román Mestre"},
				}
				clients, _ := queryNotionTitleOptions("21adab3c-3dfb-4530-867a-a9a6a3949334")
				projects, _ := queryNotionTitleOptions("756a3ab5-f72a-426a-a0e3-ffa082390845")
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]interface{}{"responsibles": users, "clients": clients, "projects": projects})
			})

			// Create a Notion task in Tareas (MelmacIA)
			r.Post("/notion/tasks", func(w http.ResponseWriter, r *http.Request) {
				if opts.NotionToken == "" {
					http.Error(w, "Notion token not configured", http.StatusServiceUnavailable)
					return
				}

				var req struct {
					Title          string   `json:"title"`
					DBID           string   `json:"db_id,omitempty"`
					PersonID       string   `json:"person_id,omitempty"`
					PlanStart      string   `json:"planStart,omitempty"`
					PlanEnd        string   `json:"planEnd,omitempty"`
					DueDate        string   `json:"dueDate,omitempty"`
					Urgency        string   `json:"urgency,omitempty"`
					Difficulty     string   `json:"difficulty,omitempty"`
					EstimatedHours *float64 `json:"estimatedHours,omitempty"`
					ResponsibleID  string   `json:"responsibleId,omitempty"`
					ResponsibleIDs []string `json:"responsibleIds,omitempty"`
					ClientID       string   `json:"clientId,omitempty"`
					ProjectID      string   `json:"projectId,omitempty"`
					Body           string   `json:"body,omitempty"`
					Attachments    []struct {
						Name string `json:"name"`
						Path string `json:"path"`
					} `json:"attachments,omitempty"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.Title) == "" {
					http.Error(w, "title is required", http.StatusBadRequest)
					return
				}
				dbID := req.DBID
				if dbID == "" {
					dbID = "8be299c1-8910-41f0-90a2-c7de07f60218"
				}
				personID := req.PersonID
				if personID == "" {
					personID = "8acc5918-3e63-400c-8925-70f8f2753aa4"
				}

				// Fetch DB schema to find the title property and optional field names.
				dbReq, _ := http.NewRequest("GET", "https://api.notion.com/v1/databases/"+dbID, nil)
				dbReq.Header.Set("Authorization", "Bearer "+opts.NotionToken)
				dbReq.Header.Set("Notion-Version", "2022-06-28")
				dbResp, err := http.DefaultClient.Do(dbReq)
				if err != nil {
					http.Error(w, "notion schema failed", http.StatusBadGateway)
					return
				}
				defer dbResp.Body.Close()
				dbBody, _ := io.ReadAll(dbResp.Body)
				if dbResp.StatusCode < 200 || dbResp.StatusCode >= 300 {
					http.Error(w, "notion schema failed: "+string(dbBody), http.StatusBadGateway)
					return
				}
				var db struct {
					Properties map[string]struct {
						Type string `json:"type"`
					} `json:"properties"`
				}
				if err := json.Unmarshal(dbBody, &db); err != nil {
					http.Error(w, "failed to parse notion schema", http.StatusBadGateway)
					return
				}
				titleProp := ""
				for name, prop := range db.Properties {
					if prop.Type == "title" {
						titleProp = name
						break
					}
				}
				if titleProp == "" {
					http.Error(w, "notion title property not found", http.StatusBadGateway)
					return
				}

				props := map[string]interface{}{
					titleProp: map[string]interface{}{
						"title": []map[string]interface{}{{"text": map[string]string{"content": strings.TrimSpace(req.Title)}}},
					},
				}
				if _, ok := db.Properties["Estado"]; ok {
					// Always create new tasks as No iniciada.
					props["Estado"] = map[string]interface{}{"status": map[string]string{"name": "No iniciada"}}
				}
				responsibleIDs := req.ResponsibleIDs
				if len(responsibleIDs) == 0 && req.ResponsibleID != "" {
					responsibleIDs = []string{req.ResponsibleID}
				}
				if len(responsibleIDs) == 0 {
					responsibleIDs = []string{personID}
				}
				if _, ok := db.Properties["Responsables"]; ok {
					people := []map[string]string{}
					for _, id := range responsibleIDs {
						id = strings.TrimSpace(id)
						if id != "" {
							people = append(people, map[string]string{"id": id})
						}
					}
					props["Responsables"] = map[string]interface{}{"people": people}
				}
				if _, ok := db.Properties["Planificación"]; ok && req.PlanStart != "" {
					date := map[string]string{"start": req.PlanStart}
					if req.PlanEnd != "" {
						date["end"] = req.PlanEnd
					}
					props["Planificación"] = map[string]interface{}{"date": date}
				}
				if _, ok := db.Properties["Urgencia"]; ok && req.Urgency != "" {
					props["Urgencia"] = map[string]interface{}{"select": map[string]string{"name": req.Urgency}}
				}
				if _, ok := db.Properties["Dificultad"]; ok && req.Difficulty != "" {
					props["Dificultad"] = map[string]interface{}{"select": map[string]string{"name": req.Difficulty}}
				}
				if _, ok := db.Properties["Estimación (h)"]; ok && req.EstimatedHours != nil {
					props["Estimación (h)"] = map[string]interface{}{"number": *req.EstimatedHours}
				}
				if _, ok := db.Properties["Fecha límite"]; ok && req.DueDate != "" {
					props["Fecha límite"] = map[string]interface{}{"date": map[string]string{"start": req.DueDate}}
				}
				if _, ok := db.Properties["Clientes"]; ok && req.ClientID != "" {
					props["Clientes"] = map[string]interface{}{"relation": []map[string]string{{"id": req.ClientID}}}
				}
				if _, ok := db.Properties["Proyectos"]; ok && req.ProjectID != "" {
					props["Proyectos"] = map[string]interface{}{"relation": []map[string]string{{"id": req.ProjectID}}}
				}

				createPayload := map[string]interface{}{
					"parent":     map[string]string{"database_id": dbID},
					"properties": props,
				}
				children := []map[string]interface{}{}
				if strings.TrimSpace(req.Body) != "" {
					children = append(children, map[string]interface{}{
						"object": "block",
						"type":   "paragraph",
						"paragraph": map[string]interface{}{"rich_text": []map[string]interface{}{{
							"type": "text",
							"text": map[string]string{"content": strings.TrimSpace(req.Body)},
						}}},
					})
				}
				if len(req.Attachments) > 0 {
					lines := []string{"Adjuntos:"}
					for _, a := range req.Attachments {
						if a.Path == "" {
							continue
						}
						label := a.Name
						if label == "" {
							label = a.Path
						}
						lines = append(lines, fmt.Sprintf("- %s: %s", label, a.Path))
					}
					children = append(children, map[string]interface{}{
						"object": "block",
						"type":   "paragraph",
						"paragraph": map[string]interface{}{"rich_text": []map[string]interface{}{{
							"type": "text",
							"text": map[string]string{"content": strings.Join(lines, "\n")},
						}}},
					})
				}
				if len(children) > 0 {
					createPayload["children"] = children
				}
				createBody, _ := json.Marshal(createPayload)
				nreq, _ := http.NewRequest("POST", "https://api.notion.com/v1/pages", strings.NewReader(string(createBody)))
				nreq.Header.Set("Authorization", "Bearer "+opts.NotionToken)
				nreq.Header.Set("Notion-Version", "2022-06-28")
				nreq.Header.Set("Content-Type", "application/json")
				resp, err := http.DefaultClient.Do(nreq)
				if err != nil {
					http.Error(w, "notion create failed", http.StatusBadGateway)
					return
				}
				defer resp.Body.Close()
				bodyBytes, _ := io.ReadAll(resp.Body)
				if resp.StatusCode < 200 || resp.StatusCode >= 300 {
					http.Error(w, "notion create failed: "+string(bodyBytes), http.StatusBadGateway)
					return
				}

				var created struct {
					ID         string                 `json:"id"`
					Properties map[string]interface{} `json:"properties"`
				}
				json.Unmarshal(bodyBytes, &created)
				taskID := strings.ReplaceAll(created.ID, "-", "")[:8]
				if raw, ok := created.Properties["ID"].(map[string]interface{}); ok {
					if uid, ok := raw["unique_id"].(map[string]interface{}); ok {
						prefix, _ := uid["prefix"].(string)
						num, _ := uid["number"].(float64)
						if prefix != "" && num > 0 {
							taskID = fmt.Sprintf("%s-%d", prefix, int(num))
						}
					}
				}

				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]string{"id": created.ID, "task_id": taskID, "title": strings.TrimSpace(req.Title)})
			})

			// Update a Notion task in Tareas (MelmacIA)
			r.Patch("/notion/tasks/{id}", func(w http.ResponseWriter, r *http.Request) {
				if opts.NotionToken == "" {
					http.Error(w, "Notion token not configured", http.StatusServiceUnavailable)
					return
				}
				pageID := chi.URLParam(r, "id")
				var req struct {
					Title          *string  `json:"title,omitempty"`
					Status         *string  `json:"status,omitempty"`
					PlanStart      *string  `json:"planStart,omitempty"`
					PlanEnd        *string  `json:"planEnd,omitempty"`
					DueDate        *string  `json:"dueDate,omitempty"`
					Urgency        *string  `json:"urgency,omitempty"`
					Difficulty     *string  `json:"difficulty,omitempty"`
					EstimatedHours *float64 `json:"estimatedHours,omitempty"`
					ResponsibleIDs []string `json:"responsibleIds,omitempty"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(pageID) == "" {
					http.Error(w, "invalid request", http.StatusBadRequest)
					return
				}

				pageReq, _ := http.NewRequest("GET", "https://api.notion.com/v1/pages/"+pageID, nil)
				pageReq.Header.Set("Authorization", "Bearer "+opts.NotionToken)
				pageReq.Header.Set("Notion-Version", "2022-06-28")
				pageResp, err := http.DefaultClient.Do(pageReq)
				if err != nil {
					http.Error(w, "notion page fetch failed", http.StatusBadGateway)
					return
				}
				defer pageResp.Body.Close()
				pageBody, _ := io.ReadAll(pageResp.Body)
				if pageResp.StatusCode < 200 || pageResp.StatusCode >= 300 {
					http.Error(w, "notion page fetch failed: "+string(pageBody), http.StatusBadGateway)
					return
				}
				var page struct {
					Properties map[string]struct {
						Type string `json:"type"`
					} `json:"properties"`
				}
				if err := json.Unmarshal(pageBody, &page); err != nil {
					http.Error(w, "failed to parse notion page", http.StatusBadGateway)
					return
				}

				props := map[string]interface{}{}
				if req.Title != nil {
					for name, prop := range page.Properties {
						if prop.Type == "title" {
							props[name] = map[string]interface{}{"title": []map[string]interface{}{{"text": map[string]string{"content": strings.TrimSpace(*req.Title)}}}}
							break
						}
					}
				}
				if req.Status != nil {
					props["Estado"] = map[string]interface{}{"status": map[string]string{"name": *req.Status}}
				}
				if req.PlanStart != nil || req.PlanEnd != nil {
					start := ""
					if req.PlanStart != nil {
						start = strings.TrimSpace(*req.PlanStart)
					}
					if start == "" {
						props["Planificación"] = map[string]interface{}{"date": nil}
					} else {
						date := map[string]string{"start": start}
						if req.PlanEnd != nil && strings.TrimSpace(*req.PlanEnd) != "" {
							date["end"] = strings.TrimSpace(*req.PlanEnd)
						}
						props["Planificación"] = map[string]interface{}{"date": date}
					}
				}
				if req.DueDate != nil {
					if strings.TrimSpace(*req.DueDate) == "" {
						props["Fecha límite"] = map[string]interface{}{"date": nil}
					} else {
						props["Fecha límite"] = map[string]interface{}{"date": map[string]string{"start": strings.TrimSpace(*req.DueDate)}}
					}
				}
				if req.Urgency != nil {
					if strings.TrimSpace(*req.Urgency) == "" {
						props["Urgencia"] = map[string]interface{}{"select": nil}
					} else {
						props["Urgencia"] = map[string]interface{}{"select": map[string]string{"name": *req.Urgency}}
					}
				}
				if req.Difficulty != nil {
					if strings.TrimSpace(*req.Difficulty) == "" {
						props["Dificultad"] = map[string]interface{}{"select": nil}
					} else {
						props["Dificultad"] = map[string]interface{}{"select": map[string]string{"name": *req.Difficulty}}
					}
				}
				if req.EstimatedHours != nil {
					props["Estimación (h)"] = map[string]interface{}{"number": *req.EstimatedHours}
				}
				if req.ResponsibleIDs != nil {
					people := []map[string]string{}
					for _, id := range req.ResponsibleIDs {
						if strings.TrimSpace(id) != "" {
							people = append(people, map[string]string{"id": strings.TrimSpace(id)})
						}
					}
					props["Responsables"] = map[string]interface{}{"people": people}
				}

				payload, _ := json.Marshal(map[string]interface{}{"properties": props})
				nreq, _ := http.NewRequest("PATCH", "https://api.notion.com/v1/pages/"+pageID, strings.NewReader(string(payload)))
				nreq.Header.Set("Authorization", "Bearer "+opts.NotionToken)
				nreq.Header.Set("Notion-Version", "2022-06-28")
				nreq.Header.Set("Content-Type", "application/json")
				resp, err := http.DefaultClient.Do(nreq)
				if err != nil {
					http.Error(w, "notion update failed", http.StatusBadGateway)
					return
				}
				defer resp.Body.Close()
				bodyBytes, _ := io.ReadAll(resp.Body)
				if resp.StatusCode < 200 || resp.StatusCode >= 300 {
					http.Error(w, "notion update failed: "+string(bodyBytes), http.StatusBadGateway)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				w.Write(bodyBytes)
			})

			// Notion tasks proxy — queries the Tareas (MelmacIA) database
			r.Get("/notion/tasks", func(w http.ResponseWriter, r *http.Request) {
				if opts.NotionToken == "" {
					http.Error(w, "Notion token not configured", http.StatusServiceUnavailable)
					return
				}

				dbID := r.URL.Query().Get("db_id")
				if dbID == "" {
					dbID = "8be299c1-8910-41f0-90a2-c7de07f60218"
				}
				pageSizeStr := r.URL.Query().Get("page_size")
				if pageSizeStr == "" {
					pageSizeStr = "100"
				}
				pageSize, _ := strconv.Atoi(pageSizeStr)
				if pageSize <= 0 {
					pageSize = 100
				}

				personID := r.URL.Query().Get("person_id")
				if personID == "" {
					personID = "8acc5918-3e63-400c-8925-70f8f2753aa4" // Alberto Burgos Plaza
				}

				// Use proper JSON construction to avoid escaping issues
				// Filter: my tasks that are active/pending, sorted by planificación + urgency
				filterBody := map[string]interface{}{
					"page_size": pageSize,
					"filter": map[string]interface{}{
						"and": []map[string]interface{}{
							{
								"or": []map[string]interface{}{
									{"property": "Estado", "status": map[string]interface{}{"equals": "No iniciada"}},
									{"property": "Estado", "status": map[string]interface{}{"equals": "En progreso"}},
									{"property": "Estado", "status": map[string]interface{}{"equals": "En revisión"}},
									{"property": "Estado", "status": map[string]interface{}{"equals": "En espera"}},
									{"property": "Estado", "status": map[string]interface{}{"equals": "En pausa"}},
								},
							},
							{"property": "Responsables", "people": map[string]interface{}{"contains": personID}},
						},
					},
					"sorts": []map[string]interface{}{
						{"property": "Planificación", "direction": "ascending"},
					},
				}
				filterBytes, err := json.Marshal(filterBody)
				if err != nil {
					http.Error(w, "failed to build query", http.StatusInternalServerError)
					return
				}
				bodyStr := string(filterBytes)

				// Fetch from Notion with page_size=100 (covers all Alberto's pending tasks)
				nreq, _ := http.NewRequest("POST", "https://api.notion.com/v1/databases/"+dbID+"/query", strings.NewReader(bodyStr))
				nreq.Header.Set("Authorization", "Bearer "+opts.NotionToken)
				nreq.Header.Set("Notion-Version", "2022-06-28")
				nreq.Header.Set("Content-Type", "application/json")

				resp, err := http.DefaultClient.Do(nreq)
				if err != nil {
					http.Error(w, "notion query failed", http.StatusBadGateway)
					return
				}
				defer resp.Body.Close()

				// Read and log the response for debugging
				bodyBytes, err := io.ReadAll(resp.Body)
				if err != nil {
					http.Error(w, "failed to read notion response", http.StatusBadGateway)
					return
				}

				// Count results for logging
				var page struct {
					Results []json.RawMessage `json:"results"`
				}
				json.Unmarshal(bodyBytes, &page)
				logrus.WithField("count", len(page.Results)).Info("notion tasks returned")

				w.Header().Set("Content-Type", "application/json")
				w.Write(bodyBytes)
			})

			// Pairing code generation (for the hub to generate codes)
			r.Post("/pair", func(w http.ResponseWriter, r *http.Request) {
				if opts.PairingMgr == nil {
					http.Error(w, "pairing not available", http.StatusServiceUnavailable)
					return
				}
				code, err := opts.PairingMgr.Generate()
				if err != nil {
					http.Error(w, err.Error(), http.StatusInternalServerError)
					return
				}
				// Append TLS fingerprint to code so peers can verify the cert
				displayCode := code.Code
				fp := opts.TLSFingerprint
				if opts.CertReloader != nil {
					fp = opts.CertReloader.Fingerprint()
				}
				if fp != "" {
					displayCode = code.Code + ":" + fp[:16]
				}
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]interface{}{
					"code":       displayCode,
					"expires_at": code.ExpiresAt,
				})
			})
		})
	})

	// WebSocket routes (protected by auth if enabled)
	hub := ws.NewHub(opts.StateMgr, opts.Tracker)
	if opts.ActivityTracker != nil {
		var peerActivity ws.ActivitySource
		localHostID := ""
		localOnly := opts.LocalOnly
		if opts.PeerMgr != nil {
			peerActivity = opts.PeerMgr
			localHostID = opts.PeerMgr.LocalID()
		}
		hub.SetActivityTracker(opts.ActivityTracker, peerActivity, localHostID, localOnly)
	}
	go hub.Run()

	ptyHandler := ws.NewPTYTerminalHandler(opts.Client.TmuxPath(), opts.ActivityTracker)

	if opts.AuthEnabled {
		authMw := auth.Middleware(opts.SessionMgr)
		r.With(authMw).Get("/ws/events", hub.HandleEvents)
		r.With(authMw).Get("/ws/session", func(w http.ResponseWriter, req *http.Request) {
			// Route remote sessions through PTY relay
			hostID := req.URL.Query().Get("host")
			if opts.PeerMgr != nil && hostID != "" && !opts.PeerMgr.IsLocal(hostID) {
				handleRemoteSession(w, req, opts, hostID)
				return
			}
			ptyHandler.HandleSession(w, req)
		})
	} else {
		r.Get("/ws/events", hub.HandleEvents)
		r.Get("/ws/session", func(w http.ResponseWriter, req *http.Request) {
			hostID := req.URL.Query().Get("host")
			if opts.PeerMgr != nil && hostID != "" && !opts.PeerMgr.IsLocal(hostID) {
				handleRemoteSession(w, req, opts, hostID)
				return
			}
			ptyHandler.HandleSession(w, req)
		})
	}

	// Peer WebSocket routes (no browser auth — peers use their own challenge-response)
	if opts.PeerHandler != nil {
		r.Get("/ws/peer", opts.PeerHandler.HandlePeer)
		r.Post("/api/pair/complete", opts.PeerHandler.HandlePairing)
	}
	if opts.PTYRelay != nil {
		r.Get("/ws/peer-pty", opts.PTYRelay.HandlePeerPTY)
	}

	// Triaje proxies. Keep the Basic Auth credentials server-side and expose them under GUPPI auth.
	if triageProxy, err := newTriageProxy("/triaje"); err == nil {
		if opts.AuthEnabled {
			authMw := auth.Middleware(opts.SessionMgr)
			r.With(authMw).Handle("/triaje", triageProxy)
			r.With(authMw).Handle("/triaje/*", triageProxy)
		} else {
			r.Handle("/triaje", triageProxy)
			r.Handle("/triaje/*", triageProxy)
		}
	} else {
		logger.WithError(err).Warn("triaje proxy disabled")
	}
	// Serve embedded frontend
	sub, err := fs.Sub(frontendFS, "dist")
	if err != nil {
		return fmt.Errorf("frontend fs: %w", err)
	}
	fileServer := http.FileServer(http.FS(sub))
	r.Get("/*", func(w http.ResponseWriter, r *http.Request) {
		f, err := sub.Open(r.URL.Path[1:])
		if err != nil {
			r.URL.Path = "/"
		} else {
			f.Close()
		}
		// Prevent aggressive caching: assets are content-hashed, index.html
		// should always be fresh so it picks up the latest hashed bundles.
		w.Header().Set("Cache-Control", "no-cache, must-revalidate")
		fileServer.ServeHTTP(w, r)
	})

	srv := &http.Server{
		Handler:           r,
		ErrorLog:          log.New(logger.WriterLevel(logrus.WarnLevel), "", 0),
		IdleTimeout:       120 * time.Second,
		ReadHeaderTimeout: 5 * time.Second,
		// Note: ReadTimeout and WriteTimeout are intentionally omitted.
		// They apply to the underlying net.Conn and would kill long-lived
		// WebSocket connections after the timeout period.
	}

	serverErr := make(chan error, 2)

	// Start TCP listener for browser connections
	tcpAddr := fmt.Sprintf("%s:%d", opts.Host, opts.Port)
	tcpListener, err := net.Listen("tcp", tcpAddr)
	if err != nil {
		return fmt.Errorf("tcp listen: %w", err)
	}

	go func() {
		var serveErr error
		if tlsEnabled {
			tlsListener := tls.NewListener(tcpListener, opts.TLSConfig)
			serveErr = srv.Serve(tlsListener)
		} else {
			serveErr = srv.Serve(tcpListener)
		}
		if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			logger.WithError(serveErr).Error("tcp listen error")
			serverErr <- serveErr
		}
	}()

	scheme := "http"
	if tlsEnabled {
		scheme = "https"
	}
	logger.WithField("port", opts.Port).Info("starting guppi server")
	logger.Infof("open %s://localhost:%d in your browser", scheme, opts.Port)
	if opts.AuthEnabled {
		logger.Info("authentication is enabled")
	}

	// Start Unix socket listener for local notify CLI
	var unixListener net.Listener
	socketPath := opts.SocketPath
	if socketPath == "" {
		socketPath = socket.DefaultPath()
	}
	if err := socket.EnsureDir(socketPath); err != nil {
		logger.WithError(err).Warn("failed to create socket directory, notify via socket will be unavailable")
	} else {
		// Remove stale socket file from a previous run
		_ = socket.Cleanup(socketPath)

		unixListener, err = net.Listen("unix", socketPath)
		if err != nil {
			logger.WithError(err).Warn("failed to listen on unix socket, notify via socket will be unavailable")
		} else {
			go func() {
				if err := srv.Serve(unixListener); err != nil && !errors.Is(err, http.ErrServerClosed) {
					logger.WithError(err).Error("unix socket listen error")
					serverErr <- err
				}
			}()
			logger.WithField("socket", socketPath).Info("listening on unix socket")
		}
	}

	select {
	case <-ctx.Done():
	case err := <-serverErr:
		return fmt.Errorf("server error: %w", err)
	}

	logger.Info("shutting down server")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.WithError(err).Error("unable to shutdown gracefully")
		return err
	}

	// Clean up socket file
	if unixListener != nil {
		_ = socket.Cleanup(socketPath)
	}

	return nil
}

// buildMobileConfig creates an Apple configuration profile that installs the
// guppi CA certificate as a trusted root. Users can tap the resulting
// .mobileconfig file on iOS/macOS to install it.
func buildMobileConfig(caCertPEM string) []byte {
	// Strip PEM headers to get raw base64 payload
	payload := caCertPEM

	const profileTemplate = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>PayloadContent</key>
	<array>
		<dict>
			<key>PayloadCertificateFileName</key>
			<string>guppi-ca.crt</string>
			<key>PayloadContent</key>
			<data>%s</data>
			<key>PayloadDescription</key>
			<string>Adds the guppi CA certificate as a trusted root</string>
			<key>PayloadDisplayName</key>
			<string>guppi CA</string>
			<key>PayloadIdentifier</key>
			<string>com.guppi.ca-cert</string>
			<key>PayloadType</key>
			<string>com.apple.security.root</string>
			<key>PayloadUUID</key>
			<string>A1B2C3D4-E5F6-7890-ABCD-EF1234567890</string>
			<key>PayloadVersion</key>
			<integer>1</integer>
		</dict>
	</array>
	<key>PayloadDisplayName</key>
	<string>guppi CA Trust</string>
	<key>PayloadIdentifier</key>
	<string>com.guppi.ca-trust-profile</string>
	<key>PayloadRemovalDisallowed</key>
	<false/>
	<key>PayloadType</key>
	<string>Configuration</string>
	<key>PayloadUUID</key>
	<string>F1E2D3C4-B5A6-7890-FEDC-BA0987654321</string>
	<key>PayloadVersion</key>
	<integer>1</integer>
	<key>PayloadDescription</key>
	<string>Installs the guppi CA certificate so your device trusts the guppi server</string>
</dict>
</plist>`

	// The mobileconfig PayloadContent <data> field expects base64-encoded DER.
	// Our PEM is already base64-encoded DER with headers — strip the headers.
	clean := ""
	for _, line := range strings.Split(payload, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "-----") {
			continue
		}
		clean += trimmed
	}

	return []byte(fmt.Sprintf(profileTemplate, clean))
}
