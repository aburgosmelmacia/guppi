package ws

import (
	"encoding/json"
	"net/http"
	"os/exec"
	"strconv"

	"github.com/gorilla/websocket"
	"github.com/sirupsen/logrus"

	"github.com/ekristen/guppi/pkg/activity"
	"github.com/ekristen/guppi/pkg/tmux"
)

// PTYTerminalHandler handles WebSocket connections backed by a PTY running tmux attach
type PTYTerminalHandler struct {
	tmuxPath        string
	activityTracker *activity.Tracker
}

// NewPTYTerminalHandler creates a new PTY-based terminal handler
func NewPTYTerminalHandler(tmuxPath string, activityTracker *activity.Tracker) *PTYTerminalHandler {
	return &PTYTerminalHandler{
		tmuxPath:        tmuxPath,
		activityTracker: activityTracker,
	}
}

// resizeMsg is the JSON control message for resize events
type resizeMsg struct {
	Type string `json:"type"`
	Cols uint16 `json:"cols"`
	Rows uint16 `json:"rows"`
}

// HandleSession handles a WebSocket connection for a tmux session or window via PTY.
// Query params: name=<session>[, window=<index>][, cols=<cols>][, rows=<rows>]
func (h *PTYTerminalHandler) HandleSession(w http.ResponseWriter, r *http.Request) {
	sessionName := r.URL.Query().Get("name")
	if sessionName == "" {
		http.Error(w, "missing session name", http.StatusBadRequest)
		return
	}

	// Optional: connect to a specific window instead of the whole session
	windowIdx := r.URL.Query().Get("window")
	target := sessionName
	if windowIdx != "" {
		target = sessionName + ":" + windowIdx
	}

	cols, _ := strconv.ParseUint(r.URL.Query().Get("cols"), 10, 16)
	rows, _ := strconv.ParseUint(r.URL.Query().Get("rows"), 10, 16)
	if cols == 0 {
		cols = 80
	}
	if rows == 0 {
		rows = 24
	}

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		logrus.WithError(err).Warn("session ws upgrade failed")
		return
	}
	defer conn.Close()

	log := logrus.WithField("session", target)
	log.Info("session ws client connected")

	// Step 1: Fast capture of current pane content (last 200 lines)
	// This lets the user see something immediately instead of waiting
	// for the full history to stream through the PTY.
	captured, _ := exec.Command(h.tmuxPath, "capture-pane", "-t", target, "-p", "-S", "-200").Output()
	if len(captured) > 0 {
		conn.WriteMessage(websocket.BinaryMessage, captured)
	}

	// Step 2: Spawn tmux attach in a PTY for live updates
	ptySess, err := tmux.NewPTYSession(h.tmuxPath, target, uint16(cols), uint16(rows))
	if err != nil {
		log.WithError(err).Error("failed to start PTY session")
		conn.WriteMessage(websocket.TextMessage, []byte("\r\n[guppi: failed to attach to session]\r\n"))
		return
	}
	defer ptySess.Close()

	// Read goroutine: PTY → WebSocket (binary messages)
	done := make(chan struct{})
	go func() {
		defer close(done)
		buf := make([]byte, 32*1024)
		for {
			n, err := ptySess.Read(buf)
			if err != nil {
				return
			}
			// Track activity
			if h.activityTracker != nil {
				h.activityTracker.Record(sessionName, n)
			}
			if err := conn.WriteMessage(websocket.BinaryMessage, buf[:n]); err != nil {
				return
			}
		}
	}()

	// Write goroutine: WebSocket → PTY
	// Text messages = JSON control, Binary messages = terminal I/O
	for {
		msgType, message, err := conn.ReadMessage()
		if err != nil {
			if !websocket.IsCloseError(err, websocket.CloseGoingAway, websocket.CloseNormalClosure) {
				log.WithError(err).Debug("session ws read error")
			}
			break
		}

		switch msgType {
		case websocket.TextMessage:
			var msg resizeMsg
			if err := json.Unmarshal(message, &msg); err != nil {
				log.WithError(err).Debug("invalid control message")
				continue
			}
			if msg.Type == "resize" && msg.Cols > 0 && msg.Rows > 0 {
				if err := ptySess.Resize(msg.Cols, msg.Rows); err != nil {
					log.WithError(err).Debug("resize failed")
				}
			}

		case websocket.BinaryMessage:
			if _, err := ptySess.Write(message); err != nil {
				log.WithError(err).Debug("PTY write failed")
				break
			}
		}
	}

	<-done
	log.Info("session ws client disconnected")
}
