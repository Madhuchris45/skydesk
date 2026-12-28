package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"strings"
	"sync"
	"time"
)

// Request represents a single JSON-lines command sent by the Electron main process.
type Request struct {
	ID       uint64   `json:"id"`
	Cmd      string   `json:"cmd"`
	X        int      `json:"x,omitempty"`
	Y        int      `json:"y,omitempty"`
	EndX     int      `json:"endX,omitempty"`
	EndY     int      `json:"endY,omitempty"`
	Button   string   `json:"button,omitempty"`   // left | right | middle
	Clicks   int      `json:"clicks,omitempty"`   // 1 | 2 | 3
	DeltaX   int      `json:"deltaX,omitempty"`   // scroll horizontal
	DeltaY   int      `json:"deltaY,omitempty"`   // scroll vertical (positive = up)
	Text     string   `json:"text,omitempty"`     // unicode text to type or clipboard
	Keys     []string `json:"keys,omitempty"`     // hotkey combo or single key
	Speed    string   `json:"speed,omitempty"`    // deliberate | balanced | fast
	Steps    int      `json:"steps,omitempty"`    // optional override for smooth cursor move
	Query    string   `json:"query,omitempty"`    // window title substring or hwnd hex
	Action   string   `json:"action,omitempty"`   // minimize | maximize | restore | close
}

// Response is emitted as a single JSON line back to Electron.
type Response struct {
	ID    uint64 `json:"id,omitempty"`
	Event string `json:"event,omitempty"` // present for async events: ready | kill_switch | user_takeover
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
	Data  any    `json:"data,omitempty"`
}

// MonitorInfo describes a physical display in virtual desktop pixel coordinates.
type MonitorInfo struct {
	Index   int    `json:"index"`
	Name    string `json:"name"`
	X       int    `json:"x"`
	Y       int    `json:"y"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
	Primary bool   `json:"primary"`
	DPI     int    `json:"dpi"`
}

type CursorPos struct {
	X int `json:"x"`
	Y int `json:"y"`
}

type ActiveWindowInfo struct {
	Title string `json:"title"`
	Class string `json:"class"`
}

type WindowInfo struct {
	HWND      string `json:"hwnd"`
	Title     string `json:"title"`
	Class     string `json:"class"`
	X         int    `json:"x"`
	Y         int    `json:"y"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	Minimized bool   `json:"minimized"`
	Active    bool   `json:"active"`
}

// DesktopBackend abstracts Win32 syscalls (real on Windows, mock on Linux/macOS tests).
type DesktopBackend interface {
	Init() error
	GetMonitors() []MonitorInfo
	GetCursorPos() (CursorPos, error)
	SetCursorPos(x, y int) error
	MouseClick(button string, clicks int) error
	MouseDown(button string) error
	MouseUp(button string) error
	MouseWheel(deltaX, deltaY int) error
	TypeText(text string) error
	SendKeys(keys []string) error
	KeyDown(key string) error
	KeyUp(key string) error
	GetActiveWindow() (ActiveWindowInfo, error)
	ListWindows() []WindowInfo
	FocusWindow(query string) (WindowInfo, error)
	WindowAction(query string, action string) error
	GetClipboardText() (string, error)
	SetClipboardText(text string) error
	IsEscapePressed() bool
	IsAnyModifierKeyPressed() bool
}

var (
	outMu sync.Mutex

	agentMu         sync.Mutex
	agentActing     bool
	lastAgentCursor CursorPos
)

func emit(r Response) {
	outMu.Lock()
	defer outMu.Unlock()
	b, err := json.Marshal(r)
	if err != nil {
		return
	}
	_, _ = os.Stdout.Write(append(b, '\n'))
}

func setAgentCursor(x, y int) {
	agentMu.Lock()
	lastAgentCursor = CursorPos{X: x, Y: y}
	agentMu.Unlock()
}

func setAgentActing(active bool) {
	agentMu.Lock()
	agentActing = active
	agentMu.Unlock()
}

// DoubleEscDetector detects two Escape key presses within the given window (Skydive uses 1s).
type DoubleEscDetector struct {
	window   time.Duration
	lastDown bool
	lastTap  time.Time
}

func NewDoubleEscDetector(window time.Duration) *DoubleEscDetector {
	return &DoubleEscDetector{window: window}
}

func (d *DoubleEscDetector) Update(pressed bool, now time.Time) bool {
	rising := pressed && !d.lastDown
	d.lastDown = pressed
	if !rising {
		return false
	}
	if !d.lastTap.IsZero() && now.Sub(d.lastTap) <= d.window {
		d.lastTap = time.Time{}
		return true
	}
	d.lastTap = now
	return false
}

func speedConfig(speed string) (steps int, stepDelay time.Duration) {
	switch strings.ToLower(speed) {
	case "deliberate":
		return 24, 10 * time.Millisecond
	case "fast":
		return 4, 2 * time.Millisecond
	default: // balanced
		return 12, 5 * time.Millisecond
	}
}

func clampToVirtualBounds(x, y int, monitors []MonitorInfo) (int, int) {
	if len(monitors) == 0 {
		if x < 0 {
			x = 0
		}
		if y < 0 {
			y = 0
		}
		return x, y
	}
	minX, minY := monitors[0].X, monitors[0].Y
	maxX, maxY := monitors[0].X+monitors[0].Width-1, monitors[0].Y+monitors[0].Height-1
	for _, m := range monitors[1:] {
		if m.X < minX {
			minX = m.X
		}
		if m.Y < minY {
			minY = m.Y
		}
		if m.X+m.Width-1 > maxX {
			maxX = m.X + m.Width - 1
		}
		if m.Y+m.Height-1 > maxY {
			maxY = m.Y + m.Height - 1
		}
	}
	if x < minX {
		x = minX
	} else if x > maxX {
		x = maxX
	}
	if y < minY {
		y = minY
	} else if y > maxY {
		y = maxY
	}
	return x, y
}

func smoothMove(b DesktopBackend, targetX, targetY int, speed string, overrideSteps int) error {
	monitors := b.GetMonitors()
	tx, ty := clampToVirtualBounds(targetX, targetY, monitors)
	start, err := b.GetCursorPos()
	setAgentActing(true)
	defer setAgentActing(false)
	if err != nil {
		setAgentCursor(tx, ty)
		return b.SetCursorPos(tx, ty)
	}
	steps, delay := speedConfig(speed)
	if overrideSteps > 0 {
		steps = overrideSteps
	}
	if steps > 60 {
		steps = 60
	}
	dx := float64(tx - start.X)
	dy := float64(ty - start.Y)
	dist := math.Hypot(dx, dy)
	if dist < 2 || steps <= 1 {
		setAgentCursor(tx, ty)
		return b.SetCursorPos(tx, ty)
	}

	for i := 1; i <= steps; i++ {
		t := float64(i) / float64(steps)
		eased := 1 - math.Pow(1-t, 3)
		nx := int(math.Round(float64(start.X) + dx*eased))
		ny := int(math.Round(float64(start.Y) + dy*eased))
		setAgentCursor(nx, ny)
		if err := b.SetCursorPos(nx, ny); err != nil {
			return err
		}
		if delay > 0 && i < steps {
			time.Sleep(delay)
		}
	}
	return nil
}

func handleRequest(b DesktopBackend, req Request) Response {
	switch req.Cmd {
	case "ping":
		return Response{ID: req.ID, OK: true, Data: map[string]any{"arch": runtimeArch(), "os": runtimeOS()}}
	case "monitors":
		return Response{ID: req.ID, OK: true, Data: b.GetMonitors()}
	case "cursor":
		pos, err := b.GetCursorPos()
		if err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true, Data: pos}
	case "active_window":
		info, err := b.GetActiveWindow()
		if err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true, Data: info}
	case "list_windows":
		return Response{ID: req.ID, OK: true, Data: b.ListWindows()}
	case "focus_window":
		if strings.TrimSpace(req.Query) == "" {
			return Response{ID: req.ID, OK: false, Error: "query is required"}
		}
		win, err := b.FocusWindow(req.Query)
		if err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true, Data: win}
	case "window_action":
		if strings.TrimSpace(req.Query) == "" || strings.TrimSpace(req.Action) == "" {
			return Response{ID: req.ID, OK: false, Error: "query and action are required"}
		}
		if err := b.WindowAction(req.Query, req.Action); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "get_clipboard":
		text, err := b.GetClipboardText()
		if err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true, Data: map[string]string{"text": text}}
	case "set_clipboard":
		if err := b.SetClipboardText(req.Text); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "move":
		if err := smoothMove(b, req.X, req.Y, req.Speed, req.Steps); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "click":
		if req.X != 0 || req.Y != 0 {
			if err := smoothMove(b, req.X, req.Y, req.Speed, req.Steps); err != nil {
				return Response{ID: req.ID, OK: false, Error: err.Error()}
			}
		}
		btn := req.Button
		if btn == "" {
			btn = "left"
		}
		clicks := req.Clicks
		if clicks <= 0 {
			clicks = 1
		}
		if clicks > 3 {
			clicks = 3
		}
		if err := b.MouseClick(btn, clicks); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "mouse_down":
		if err := smoothMove(b, req.X, req.Y, req.Speed, req.Steps); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		btn := req.Button
		if btn == "" {
			btn = "left"
		}
		if err := b.MouseDown(btn); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "mouse_up":
		btn := req.Button
		if btn == "" {
			btn = "left"
		}
		if err := b.MouseUp(btn); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "drag":
		btn := req.Button
		if btn == "" {
			btn = "left"
		}
		if err := smoothMove(b, req.X, req.Y, req.Speed, req.Steps); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		if err := b.MouseDown(btn); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		time.Sleep(40 * time.Millisecond)
		moveErr := smoothMove(b, req.EndX, req.EndY, req.Speed, req.Steps)
		upErr := b.MouseUp(btn)
		if moveErr != nil {
			return Response{ID: req.ID, OK: false, Error: moveErr.Error()}
		}
		if upErr != nil {
			return Response{ID: req.ID, OK: false, Error: upErr.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "scroll":
		if req.X != 0 || req.Y != 0 {
			if err := smoothMove(b, req.X, req.Y, "fast", 2); err != nil {
				return Response{ID: req.ID, OK: false, Error: err.Error()}
			}
		}
		if err := b.MouseWheel(req.DeltaX, req.DeltaY); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "type":
		if err := b.TypeText(req.Text); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "key":
		if len(req.Keys) == 0 {
			return Response{ID: req.ID, OK: false, Error: "keys array is empty"}
		}
		if err := b.SendKeys(req.Keys); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "key_down":
		if len(req.Keys) == 0 {
			return Response{ID: req.ID, OK: false, Error: "keys array is empty"}
		}
		if err := b.KeyDown(req.Keys[0]); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	case "key_up":
		if len(req.Keys) == 0 {
			return Response{ID: req.ID, OK: false, Error: "keys array is empty"}
		}
		if err := b.KeyUp(req.Keys[0]); err != nil {
			return Response{ID: req.ID, OK: false, Error: err.Error()}
		}
		return Response{ID: req.ID, OK: true}
	default:
		return Response{ID: req.ID, OK: false, Error: fmt.Sprintf("unknown command: %s", req.Cmd)}
	}
}

func startSafetyWatcher(b DesktopBackend, stopCh <-chan struct{}) {
	go func() {
		detector := NewDoubleEscDetector(1000 * time.Millisecond)
		ticker := time.NewTicker(35 * time.Millisecond)
		defer ticker.Stop()

		var lastTakeover time.Time
		for {
			select {
			case <-stopCh:
				return
			case now := <-ticker.C:
				if detector.Update(b.IsEscapePressed(), now) {
					emit(Response{Event: "kill_switch", OK: true, Data: map[string]string{"reason": "double_escape"}})
				}
				agentMu.Lock()
				acting := agentActing
				last := lastAgentCursor
				agentMu.Unlock()
				if acting {
					continue
				}
				if pos, err := b.GetCursorPos(); err == nil && (last.X != 0 || last.Y != 0) {
					dist := math.Hypot(float64(pos.X-last.X), float64(pos.Y-last.Y))
					if dist > 18 && now.Sub(lastTakeover) > 500*time.Millisecond {
						lastTakeover = now
						setAgentCursor(pos.X, pos.Y)
						emit(Response{Event: "user_takeover", OK: true, Data: pos})
					}
				}
			}
		}
	}()
}

func main() {
	backend := newPlatformBackend()
	if err := backend.Init(); err != nil {
		fmt.Fprintf(os.Stderr, "init error: %v\n", err)
		os.Exit(1)
	}

	stopCh := make(chan struct{})
	defer close(stopCh)
	startSafetyWatcher(backend, stopCh)

	emit(Response{Event: "ready", OK: true, Data: map[string]any{"arch": runtimeArch(), "os": runtimeOS(), "monitors": backend.GetMonitors()}})

	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req Request
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			emit(Response{OK: false, Error: "invalid json: " + err.Error()})
			continue
		}
		emit(handleRequest(backend, req))
	}
	if err := scanner.Err(); err != nil {
		fmt.Fprintf(os.Stderr, "stdin read error: %v\n", err)
	}
}
