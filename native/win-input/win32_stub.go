//go:build !windows

package main

import (
	"fmt"
	"runtime"
	"strings"
	"sync"
)

func runtimeArch() string { return runtime.GOARCH }
func runtimeOS() string   { return runtime.GOOS }

type stubBackend struct {
	mu        sync.Mutex
	cursor    CursorPos
	clipboard string
	windows   []WindowInfo
	events    []string
}

func newPlatformBackend() DesktopBackend {
	return &stubBackend{
		windows: []WindowInfo{
			{HWND: "0x1001", Title: "Simulator Desktop", Class: "SimClass", X: 0, Y: 0, Width: 1920, Height: 1080, Active: true},
			{HWND: "0x1002", Title: "Notepad — draft.txt", Class: "Notepad", X: 120, Y: 80, Width: 900, Height: 640},
		},
	}
}

func (s *stubBackend) Init() error { return nil }

func (s *stubBackend) GetMonitors() []MonitorInfo {
	return []MonitorInfo{{Index: 0, Name: "SIM-DISPLAY1", X: 0, Y: 0, Width: 1920, Height: 1080, Primary: true, DPI: 96}}
}

func (s *stubBackend) GetCursorPos() (CursorPos, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cursor, nil
}

func (s *stubBackend) SetCursorPos(x, y int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cursor = CursorPos{X: x, Y: y}
	return nil
}

func (s *stubBackend) MouseClick(button string, clicks int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, "click:"+button)
	return nil
}

func (s *stubBackend) MouseDown(button string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, "down:"+button)
	return nil
}

func (s *stubBackend) MouseUp(button string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, "up:"+button)
	return nil
}

func (s *stubBackend) MouseWheel(deltaX, deltaY int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, "wheel")
	return nil
}

func (s *stubBackend) TypeText(text string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, "type:"+text)
	return nil
}

func (s *stubBackend) SendKeys(keys []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, "key")
	return nil
}

func (s *stubBackend) KeyDown(key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, "keydown:"+key)
	return nil
}

func (s *stubBackend) KeyUp(key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, "keyup:"+key)
	return nil
}

func (s *stubBackend) GetActiveWindow() (ActiveWindowInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, w := range s.windows {
		if w.Active {
			return ActiveWindowInfo{Title: w.Title, Class: w.Class}, nil
		}
	}
	return ActiveWindowInfo{Title: "Simulator Desktop", Class: "SimClass"}, nil
}

func (s *stubBackend) ListWindows() []WindowInfo {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]WindowInfo, len(s.windows))
	copy(out, s.windows)
	return out
}

func (s *stubBackend) FocusWindow(query string) (WindowInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	q := strings.ToLower(query)
	idx := -1
	for i, w := range s.windows {
		if strings.EqualFold(w.HWND, query) || strings.Contains(strings.ToLower(w.Title), q) {
			idx = i
			break
		}
	}
	if idx < 0 {
		return WindowInfo{}, fmt.Errorf("window not found matching %q", query)
	}
	for i := range s.windows {
		s.windows[i].Active = i == idx
		if i == idx {
			s.windows[i].Minimized = false
		}
	}
	return s.windows[idx], nil
}

func (s *stubBackend) WindowAction(query string, action string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	q := strings.ToLower(query)
	for i, w := range s.windows {
		if strings.EqualFold(w.HWND, query) || strings.Contains(strings.ToLower(w.Title), q) {
			switch strings.ToLower(action) {
			case "minimize":
				s.windows[i].Minimized = true
			case "maximize", "restore":
				s.windows[i].Minimized = false
			case "close":
				s.windows = append(s.windows[:i], s.windows[i+1:]...)
			default:
				return fmt.Errorf("unsupported window action: %s", action)
			}
			return nil
		}
	}
	return fmt.Errorf("window not found matching %q", query)
}

func (s *stubBackend) GetClipboardText() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.clipboard, nil
}

func (s *stubBackend) SetClipboardText(text string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.clipboard = text
	return nil
}

func (s *stubBackend) IsEscapePressed() bool         { return false }
func (s *stubBackend) IsAnyModifierKeyPressed() bool { return false }
