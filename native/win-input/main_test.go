package main

import (
	"testing"
	"time"
)

func TestDoubleEscDetector(t *testing.T) {
	d := NewDoubleEscDetector(1000 * time.Millisecond)
	base := time.Now()

	if d.Update(true, base) {
		t.Fatal("expected false on first press")
	}
	if d.Update(true, base.Add(200*time.Millisecond)) {
		t.Fatal("expected false while key held")
	}
	if d.Update(false, base.Add(300*time.Millisecond)) {
		t.Fatal("expected false on release")
	}
	if !d.Update(true, base.Add(600*time.Millisecond)) {
		t.Fatal("expected kill switch trigger on double escape within window")
	}
	_ = d.Update(false, base.Add(700*time.Millisecond))
	if d.Update(true, base.Add(850*time.Millisecond)) {
		t.Fatal("expected detector reset after firing")
	}
	_ = d.Update(false, base.Add(900*time.Millisecond))
	if d.Update(true, base.Add(2500*time.Millisecond)) {
		t.Fatal("expected false after window expired")
	}
}

func TestClampToVirtualBounds(t *testing.T) {
	monitors := []MonitorInfo{
		{X: -1920, Y: 0, Width: 1920, Height: 1080},
		{X: 0, Y: 0, Width: 2560, Height: 1440, Primary: true},
	}
	x, y := clampToVirtualBounds(-5000, -50, monitors)
	if x != -1920 || y != 0 {
		t.Fatalf("got (%d,%d), want (-1920,0)", x, y)
	}
	x, y = clampToVirtualBounds(9000, 9000, monitors)
	if x != 2559 || y != 1439 {
		t.Fatalf("got (%d,%d), want (2559,1439)", x, y)
	}
}

func TestHandleRequestFullPrimitives(t *testing.T) {
	b := newPlatformBackend()
	resp := handleRequest(b, Request{ID: 1, Cmd: "click", X: 400, Y: 300, Button: "left", Speed: "fast"})
	if !resp.OK {
		t.Fatalf("click failed: %s", resp.Error)
	}
	posResp := handleRequest(b, Request{ID: 2, Cmd: "cursor"})
	pos, ok := posResp.Data.(CursorPos)
	if !ok || pos.X != 400 || pos.Y != 300 {
		t.Fatalf("unexpected cursor pos: %#v", posResp.Data)
	}

	if r := handleRequest(b, Request{ID: 3, Cmd: "set_clipboard", Text: "హలో SkyDesk"}); !r.OK {
		t.Fatalf("set_clipboard failed: %s", r.Error)
	}
	clip := handleRequest(b, Request{ID: 4, Cmd: "get_clipboard"})
	if m, ok := clip.Data.(map[string]string); !ok || m["text"] != "హలో SkyDesk" {
		t.Fatalf("clipboard mismatch: %#v", clip.Data)
	}

	if r := handleRequest(b, Request{ID: 5, Cmd: "focus_window", Query: "notepad"}); !r.OK {
		t.Fatalf("focus_window failed: %s", r.Error)
	}
	if r := handleRequest(b, Request{ID: 6, Cmd: "window_action", Query: "notepad", Action: "minimize"}); !r.OK {
		t.Fatalf("window_action minimize failed: %s", r.Error)
	}
	if r := handleRequest(b, Request{ID: 7, Cmd: "key_down", Keys: []string{"shift"}}); !r.OK {
		t.Fatalf("key_down failed: %s", r.Error)
	}
	if r := handleRequest(b, Request{ID: 8, Cmd: "key_up", Keys: []string{"shift"}}); !r.OK {
		t.Fatalf("key_up failed: %s", r.Error)
	}
	if bad := handleRequest(b, Request{ID: 9, Cmd: "nope"}); bad.OK {
		t.Fatal("expected error for unknown command")
	}
}
