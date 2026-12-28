//go:build windows

package main

import (
	"fmt"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

func runtimeArch() string { return runtime.GOARCH }
func runtimeOS() string   { return runtime.GOOS }

var (
	user32                   = syscall.NewLazyDLL("user32.dll")
	kernel32                 = syscall.NewLazyDLL("kernel32.dll")
	shcore                   = syscall.NewLazyDLL("shcore.dll")
	procSetProcessDpiContext = user32.NewProc("SetProcessDpiAwarenessContext")
	procSetProcessDPIAware   = user32.NewProc("SetProcessDPIAware")
	procGetCursorPos         = user32.NewProc("GetCursorPos")
	procSetCursorPos         = user32.NewProc("SetCursorPos")
	procSendInput            = user32.NewProc("SendInput")
	procGetAsyncKeyState     = user32.NewProc("GetAsyncKeyState")
	procGetSystemMetrics     = user32.NewProc("GetSystemMetrics")
	procEnumDisplayMonitors  = user32.NewProc("EnumDisplayMonitors")
	procGetMonitorInfoW      = user32.NewProc("GetMonitorInfoW")
	procGetDpiForMonitor     = shcore.NewProc("GetDpiForMonitor")
	procGetForegroundWindow  = user32.NewProc("GetForegroundWindow")
	procSetForegroundWindow  = user32.NewProc("SetForegroundWindow")
	procEnumWindows          = user32.NewProc("EnumWindows")
	procIsWindow             = user32.NewProc("IsWindow")
	procIsWindowVisible      = user32.NewProc("IsWindowVisible")
	procIsIconic             = user32.NewProc("IsIconic")
	procGetWindowRect        = user32.NewProc("GetWindowRect")
	procGetWindowTextW       = user32.NewProc("GetWindowTextW")
	procGetWindowTextLengthW = user32.NewProc("GetWindowTextLengthW")
	procGetClassNameW        = user32.NewProc("GetClassNameW")
	procShowWindow           = user32.NewProc("ShowWindow")
	procPostMessageW         = user32.NewProc("PostMessageW")
	procOpenClipboard        = user32.NewProc("OpenClipboard")
	procCloseClipboard       = user32.NewProc("CloseClipboard")
	procEmptyClipboard       = user32.NewProc("EmptyClipboard")
	procGetClipboardData     = user32.NewProc("GetClipboardData")
	procSetClipboardData     = user32.NewProc("SetClipboardData")
	procGlobalAlloc          = kernel32.NewProc("GlobalAlloc")
	procGlobalLock           = kernel32.NewProc("GlobalLock")
	procGlobalUnlock         = kernel32.NewProc("GlobalUnlock")
	procGlobalFree           = kernel32.NewProc("GlobalFree")
	procGlobalSize           = kernel32.NewProc("GlobalSize")
	procLstrlenW             = kernel32.NewProc("lstrlenW")
	procRtlMoveMemory        = kernel32.NewProc("RtlMoveMemory")
)

const (
	inputMouse    = 0
	inputKeyboard = 1

	mouseEventLeftDown   = 0x0002
	mouseEventLeftUp     = 0x0004
	mouseEventRightDown  = 0x0008
	mouseEventRightUp    = 0x0010
	mouseEventMiddleDown = 0x0020
	mouseEventMiddleUp   = 0x0040
	mouseEventWheel      = 0x0800
	mouseEventHWheel     = 0x1000

	keyEventExtendedKey = 0x0001
	keyEventKeyUp       = 0x0002
	keyEventUnicode     = 0x0004

	vkEscape  = 0x1B
	vkShift   = 0x10
	vkControl = 0x11
	vkMenu    = 0x12
	vkLWin    = 0x5B
	vkRWin    = 0x5C

	monitorInfoFPrimary = 0x00000001
	smCXScreen          = 0
	smCYScreen          = 1
	wheelDelta          = 120
	mdtEffectiveDPI     = 0

	swMinimize = 6
	swMaximize = 3
	swRestore  = 9
	wmClose    = 0x0010

	cfUnicodeText = 13
	gmemMoveable  = 0x0002
)

type point struct {
	X int32
	Y int32
}

type rect struct {
	Left   int32
	Top    int32
	Right  int32
	Bottom int32
}

type monitorInfoEx struct {
	cbSize    uint32
	rcMonitor rect
	rcWork    rect
	dwFlags   uint32
	szDevice  [32]uint16
}

// Win32 INPUT struct ABI layout (40 bytes, 8-byte aligned on both windows/amd64 and windows/arm64).
type mouseInput struct {
	dx          int32
	dy          int32
	mouseData   uint32
	dwFlags     uint32
	time        uint32
	_pad        uint32
	dwExtraInfo uintptr
}

type keybdInput struct {
	wVk         uint16
	wScan       uint16
	dwFlags     uint32
	time        uint32
	_pad        uint32
	dwExtraInfo uintptr
}

type rawInput struct {
	inputType uint32
	_pad      uint32
	union     [4]uintptr // 32 bytes with strict 8-byte alignment on x64 and ARM64
}

// Compile-time ABI assertions verifying Win32 64-bit struct sizes on both x64 and ARM64.
const (
	_ = uint(40 - unsafe.Sizeof(rawInput{}))
	_ = uint(unsafe.Sizeof(rawInput{}) - 40)
	_ = uint(32 - unsafe.Sizeof(mouseInput{}))
	_ = uint(unsafe.Sizeof(mouseInput{}) - 32)
	_ = uint(24 - unsafe.Sizeof(keybdInput{}))
	_ = uint(unsafe.Sizeof(keybdInput{}) - 24)
)

var (
	monCbOnce  sync.Once
	monCb      uintptr
	monEnumMu  sync.Mutex
	monEnumRes []MonitorInfo

	winCbOnce  sync.Once
	winCb      uintptr
	winEnumMu  sync.Mutex
	winEnumFG  uintptr
	winEnumRes []WindowInfo
)

func getMonitorEnumCallback() uintptr {
	monCbOnce.Do(func() {
		monCb = syscall.NewCallback(func(hMon uintptr, _ uintptr, _ *rect, _ uintptr) uintptr {
			var mi monitorInfoEx
			mi.cbSize = uint32(unsafe.Sizeof(mi))
			r, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi)))
			if r == 0 {
				return 1
			}
			dpiX, dpiY := uint32(96), uint32(96)
			if procGetDpiForMonitor.Find() == nil {
				_, _, _ = procGetDpiForMonitor.Call(
					hMon,
					uintptr(mdtEffectiveDPI),
					uintptr(unsafe.Pointer(&dpiX)),
					uintptr(unsafe.Pointer(&dpiY)),
				)
			}
			monEnumRes = append(monEnumRes, MonitorInfo{
				Index:   len(monEnumRes),
				Name:    syscall.UTF16ToString(mi.szDevice[:]),
				X:       int(mi.rcMonitor.Left),
				Y:       int(mi.rcMonitor.Top),
				Width:   int(mi.rcMonitor.Right - mi.rcMonitor.Left),
				Height:  int(mi.rcMonitor.Bottom - mi.rcMonitor.Top),
				Primary: (mi.dwFlags & monitorInfoFPrimary) != 0,
				DPI:     int(dpiX),
			})
			return 1
		})
	})
	return monCb
}

func getWindowEnumCallback() uintptr {
	winCbOnce.Do(func() {
		winCb = syscall.NewCallback(func(hwnd uintptr, _ uintptr) uintptr {
			vis, _, _ := procIsWindowVisible.Call(hwnd)
			if vis == 0 {
				return 1
			}
			title := strings.TrimSpace(windowTitle(hwnd))
			if title == "" {
				return 1
			}
			var rc rect
			_, _, _ = procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&rc)))
			minState, _, _ := procIsIconic.Call(hwnd)
			winEnumRes = append(winEnumRes, WindowInfo{
				HWND:      fmt.Sprintf("0x%X", hwnd),
				Title:     title,
				Class:     windowClass(hwnd),
				X:         int(rc.Left),
				Y:         int(rc.Top),
				Width:     int(rc.Right - rc.Left),
				Height:    int(rc.Bottom - rc.Top),
				Minimized: minState != 0,
				Active:    hwnd == winEnumFG,
			})
			return 1
		})
	})
	return winCb
}

type win32Backend struct{}

func newPlatformBackend() DesktopBackend { return &win32Backend{} }

func (w *win32Backend) Init() error {
	dpiAwareV2 := ^uintptr(3)
	if procSetProcessDpiContext.Find() == nil {
		r, _, _ := procSetProcessDpiContext.Call(dpiAwareV2)
		if r != 0 {
			return nil
		}
	}
	if procSetProcessDPIAware.Find() == nil {
		_, _, _ = procSetProcessDPIAware.Call()
	}
	return nil
}

func (w *win32Backend) GetMonitors() []MonitorInfo {
	monEnumMu.Lock()
	monEnumRes = nil
	_, _, _ = procEnumDisplayMonitors.Call(0, 0, getMonitorEnumCallback(), 0)
	monitors := make([]MonitorInfo, len(monEnumRes))
	copy(monitors, monEnumRes)
	monEnumMu.Unlock()
	if len(monitors) == 0 {
		cx, _, _ := procGetSystemMetrics.Call(smCXScreen)
		cy, _, _ := procGetSystemMetrics.Call(smCYScreen)
		monitors = append(monitors, MonitorInfo{
			Index:   0,
			Name:    "DISPLAY1",
			X:       0,
			Y:       0,
			Width:   int(cx),
			Height:  int(cy),
			Primary: true,
			DPI:     96,
		})
	}
	return monitors
}

func (w *win32Backend) GetCursorPos() (CursorPos, error) {
	var p point
	r, _, err := procGetCursorPos.Call(uintptr(unsafe.Pointer(&p)))
	if r == 0 {
		return CursorPos{}, fmt.Errorf("GetCursorPos failed: %v", err)
	}
	return CursorPos{X: int(p.X), Y: int(p.Y)}, nil
}

func (w *win32Backend) SetCursorPos(x, y int) error {
	r, _, err := procSetCursorPos.Call(uintptr(int32(x)), uintptr(int32(y)))
	if r == 0 {
		return fmt.Errorf("SetCursorPos failed: %v", err)
	}
	return nil
}

func sendInputs(inputs []rawInput) error {
	if len(inputs) == 0 {
		return nil
	}
	sent, _, err := procSendInput.Call(
		uintptr(len(inputs)),
		uintptr(unsafe.Pointer(&inputs[0])),
		unsafe.Sizeof(inputs[0]),
	)
	if int(sent) != len(inputs) {
		return fmt.Errorf("SendInput sent %d/%d events: %v", sent, len(inputs), err)
	}
	return nil
}

func makeMouseInput(flags uint32, mouseData uint32) rawInput {
	var in rawInput
	in.inputType = inputMouse
	mi := (*mouseInput)(unsafe.Pointer(&in.union[0]))
	mi.dwFlags = flags
	mi.mouseData = mouseData
	return in
}

func makeKeyInput(vk uint16, scan uint16, flags uint32) rawInput {
	var in rawInput
	in.inputType = inputKeyboard
	ki := (*keybdInput)(unsafe.Pointer(&in.union[0]))
	ki.wVk = vk
	ki.wScan = scan
	ki.dwFlags = flags
	return in
}

func buttonFlags(button string) (down, up uint32, err error) {
	switch strings.ToLower(button) {
	case "left", "":
		return mouseEventLeftDown, mouseEventLeftUp, nil
	case "right":
		return mouseEventRightDown, mouseEventRightUp, nil
	case "middle":
		return mouseEventMiddleDown, mouseEventMiddleUp, nil
	default:
		return 0, 0, fmt.Errorf("unsupported mouse button: %s", button)
	}
}

func (w *win32Backend) MouseClick(button string, clicks int) error {
	down, up, err := buttonFlags(button)
	if err != nil {
		return err
	}
	for i := 0; i < clicks; i++ {
		if err := sendInputs([]rawInput{makeMouseInput(down, 0), makeMouseInput(up, 0)}); err != nil {
			return err
		}
		if i+1 < clicks {
			time.Sleep(45 * time.Millisecond)
		}
	}
	return nil
}

func (w *win32Backend) MouseDown(button string) error {
	down, _, err := buttonFlags(button)
	if err != nil {
		return err
	}
	return sendInputs([]rawInput{makeMouseInput(down, 0)})
}

func (w *win32Backend) MouseUp(button string) error {
	_, up, err := buttonFlags(button)
	if err != nil {
		return err
	}
	return sendInputs([]rawInput{makeMouseInput(up, 0)})
}

func (w *win32Backend) MouseWheel(deltaX, deltaY int) error {
	var inputs []rawInput
	if deltaY != 0 {
		inputs = append(inputs, makeMouseInput(mouseEventWheel, uint32(int32(deltaY*wheelDelta))))
	}
	if deltaX != 0 {
		inputs = append(inputs, makeMouseInput(mouseEventHWheel, uint32(int32(deltaX*wheelDelta))))
	}
	return sendInputs(inputs)
}

func (w *win32Backend) TypeText(text string) error {
	runes := []rune(text)
	var batch []rawInput
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		err := sendInputs(batch)
		batch = batch[:0]
		return err
	}

	for _, r := range runes {
		switch r {
		case '\r':
			continue
		case '\n':
			batch = append(batch, makeKeyInput(0x0D, 0, 0), makeKeyInput(0x0D, 0, keyEventKeyUp))
		case '\t':
			batch = append(batch, makeKeyInput(0x09, 0, 0), makeKeyInput(0x09, 0, keyEventKeyUp))
		default:
			encoded := utf16.Encode([]rune{r})
			for _, u := range encoded {
				batch = append(batch, makeKeyInput(0, u, keyEventUnicode), makeKeyInput(0, u, keyEventUnicode|keyEventKeyUp))
			}
		}
		if len(batch) >= 64 {
			if err := flush(); err != nil {
				return err
			}
			time.Sleep(6 * time.Millisecond)
		}
	}
	return flush()
}

func mapKeyName(name string) (vk uint16, extended bool, ok bool) {
	k := strings.ToLower(strings.TrimSpace(name))
	if len(k) == 1 {
		ch := k[0]
		if ch >= 'a' && ch <= 'z' {
			return uint16(ch - 'a' + 'A'), false, true
		}
		if ch >= '0' && ch <= '9' {
			return uint16(ch), false, true
		}
	}
	switch k {
	case "ctrl", "control", "lctrl":
		return 0xA2, false, true
	case "rctrl":
		return 0xA3, true, true
	case "shift", "lshift":
		return 0xA0, false, true
	case "rshift":
		return 0xA1, false, true
	case "alt", "lalt", "option":
		return 0xA4, false, true
	case "ralt":
		return 0xA5, true, true
	case "win", "meta", "super", "cmd", "lwin":
		return 0x5B, true, true
	case "rwin":
		return 0x5C, true, true
	case "enter", "return":
		return 0x0D, false, true
	case "esc", "escape":
		return 0x1B, false, true
	case "tab":
		return 0x09, false, true
	case "space":
		return 0x20, false, true
	case "backspace", "bksp":
		return 0x08, false, true
	case "delete", "del":
		return 0x2E, true, true
	case "insert", "ins":
		return 0x2D, true, true
	case "home":
		return 0x24, true, true
	case "end":
		return 0x23, true, true
	case "pageup", "pgup":
		return 0x21, true, true
	case "pagedown", "pgdn":
		return 0x22, true, true
	case "left", "arrowleft":
		return 0x25, true, true
	case "up", "arrowup":
		return 0x26, true, true
	case "right", "arrowright":
		return 0x27, true, true
	case "down", "arrowdown":
		return 0x28, true, true
	case "printscreen", "prtsc":
		return 0x2C, true, true
	case "capslock":
		return 0x14, false, true
	case "f1":
		return 0x70, false, true
	case "f2":
		return 0x71, false, true
	case "f3":
		return 0x72, false, true
	case "f4":
		return 0x73, false, true
	case "f5":
		return 0x74, false, true
	case "f6":
		return 0x75, false, true
	case "f7":
		return 0x76, false, true
	case "f8":
		return 0x77, false, true
	case "f9":
		return 0x78, false, true
	case "f10":
		return 0x79, false, true
	case "f11":
		return 0x7A, false, true
	case "f12":
		return 0x7B, false, true
	case "-":
		return 0xBD, false, true
	case "=", "plus":
		return 0xBB, false, true
	case ",":
		return 0xBC, false, true
	case ".":
		return 0xBE, false, true
	case "/":
		return 0xBF, false, true
	case ";":
		return 0xBA, false, true
	case "[":
		return 0xDB, false, true
	case "]":
		return 0xDD, false, true
	case "\\":
		return 0xDC, false, true
	case "`":
		return 0xC0, false, true
	case "'":
		return 0xDE, false, true
	}
	return 0, false, false
}

func (w *win32Backend) SendKeys(keys []string) error {
	type resolved struct {
		vk  uint16
		ext bool
	}
	var seq []resolved
	for _, k := range keys {
		vk, ext, ok := mapKeyName(k)
		if !ok {
			return fmt.Errorf("unknown key name: %s", k)
		}
		seq = append(seq, resolved{vk: vk, ext: ext})
	}
	var inputs []rawInput
	for _, item := range seq {
		flags := uint32(0)
		if item.ext {
			flags |= keyEventExtendedKey
		}
		inputs = append(inputs, makeKeyInput(item.vk, 0, flags))
	}
	for i := len(seq) - 1; i >= 0; i-- {
		flags := uint32(keyEventKeyUp)
		if seq[i].ext {
			flags |= keyEventExtendedKey
		}
		inputs = append(inputs, makeKeyInput(seq[i].vk, 0, flags))
	}
	return sendInputs(inputs)
}

func (w *win32Backend) KeyDown(key string) error {
	vk, ext, ok := mapKeyName(key)
	if !ok {
		return fmt.Errorf("unknown key name: %s", key)
	}
	flags := uint32(0)
	if ext {
		flags |= keyEventExtendedKey
	}
	return sendInputs([]rawInput{makeKeyInput(vk, 0, flags)})
}

func (w *win32Backend) KeyUp(key string) error {
	vk, ext, ok := mapKeyName(key)
	if !ok {
		return fmt.Errorf("unknown key name: %s", key)
	}
	flags := uint32(keyEventKeyUp)
	if ext {
		flags |= keyEventExtendedKey
	}
	return sendInputs([]rawInput{makeKeyInput(vk, 0, flags)})
}

func windowTitle(hwnd uintptr) string {
	length, _, _ := procGetWindowTextLengthW.Call(hwnd)
	if length == 0 {
		return ""
	}
	buf := make([]uint16, length+2)
	_, _, _ = procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	return syscall.UTF16ToString(buf)
}

func windowClass(hwnd uintptr) string {
	buf := make([]uint16, 256)
	_, _, _ = procGetClassNameW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	return syscall.UTF16ToString(buf)
}

func (w *win32Backend) GetActiveWindow() (ActiveWindowInfo, error) {
	hwnd, _, _ := procGetForegroundWindow.Call()
	if hwnd == 0 {
		return ActiveWindowInfo{}, nil
	}
	return ActiveWindowInfo{
		Title: windowTitle(hwnd),
		Class: windowClass(hwnd),
	}, nil
}

func (w *win32Backend) ListWindows() []WindowInfo {
	winEnumMu.Lock()
	winEnumFG, _, _ = procGetForegroundWindow.Call()
	winEnumRes = nil
	_, _, _ = procEnumWindows.Call(getWindowEnumCallback(), 0)
	list := make([]WindowInfo, len(winEnumRes))
	copy(list, winEnumRes)
	winEnumMu.Unlock()
	return list
}

func (w *win32Backend) findWindow(query string) (uintptr, WindowInfo, error) {
	q := strings.TrimSpace(query)
	if strings.HasPrefix(strings.ToLower(q), "0x") {
		if val, err := strconv.ParseUint(q[2:], 16, 64); err == nil {
			hwnd := uintptr(val)
			valid, _, _ := procIsWindow.Call(hwnd)
			if valid == 0 {
				return 0, WindowInfo{}, fmt.Errorf("window handle %s is no longer valid", query)
			}
			return hwnd, WindowInfo{HWND: fmt.Sprintf("0x%X", hwnd), Title: windowTitle(hwnd), Class: windowClass(hwnd)}, nil
		}
	}
	qLower := strings.ToLower(q)
	for _, info := range w.ListWindows() {
		if strings.Contains(strings.ToLower(info.Title), qLower) || strings.Contains(strings.ToLower(info.Class), qLower) {
			val, _ := strconv.ParseUint(strings.TrimPrefix(info.HWND, "0x"), 16, 64)
			return uintptr(val), info, nil
		}
	}
	return 0, WindowInfo{}, fmt.Errorf("window not found matching %q", query)
}

func (w *win32Backend) FocusWindow(query string) (WindowInfo, error) {
	hwnd, info, err := w.findWindow(query)
	if err != nil {
		return WindowInfo{}, err
	}
	minState, _, _ := procIsIconic.Call(hwnd)
	if minState != 0 {
		_, _, _ = procShowWindow.Call(hwnd, swRestore)
	}
	_, _, _ = procSetForegroundWindow.Call(hwnd)
	info.Active = true
	return info, nil
}

func (w *win32Backend) WindowAction(query string, action string) error {
	hwnd, _, err := w.findWindow(query)
	if err != nil {
		return err
	}
	switch strings.ToLower(action) {
	case "minimize":
		_, _, _ = procShowWindow.Call(hwnd, swMinimize)
	case "maximize":
		_, _, _ = procShowWindow.Call(hwnd, swMaximize)
	case "restore":
		_, _, _ = procShowWindow.Call(hwnd, swRestore)
	case "close":
		_, _, _ = procPostMessageW.Call(hwnd, wmClose, 0, 0)
	default:
		return fmt.Errorf("unsupported window action: %s", action)
	}
	return nil
}

func (w *win32Backend) GetClipboardText() (string, error) {
	r, _, err := procOpenClipboard.Call(0)
	if r == 0 {
		return "", fmt.Errorf("OpenClipboard failed: %v", err)
	}
	defer procCloseClipboard.Call()
	hData, _, _ := procGetClipboardData.Call(cfUnicodeText)
	if hData == 0 {
		return "", nil
	}
	sizeBytes, _, _ := procGlobalSize.Call(hData)
	if sizeBytes < 2 {
		return "", nil
	}
	ptr, _, _ := procGlobalLock.Call(hData)
	if ptr == 0 {
		return "", nil
	}
	defer procGlobalUnlock.Call(hData)

	const maxBytes = 4 * 1024 * 1024
	if sizeBytes > maxBytes {
		sizeBytes = maxBytes
	}
	maxUnits := sizeBytes / 2
	u16 := make([]uint16, maxUnits)
	_, _, _ = procRtlMoveMemory.Call(uintptr(unsafe.Pointer(&u16[0])), ptr, maxUnits*2)
	// Stop at first NUL terminator safely inside the GlobalSize-bounded Go slice.
	n := 0
	for n < len(u16) && u16[n] != 0 {
		n++
	}
	return syscall.UTF16ToString(u16[:n]), nil
}

func (w *win32Backend) SetClipboardText(text string) error {
	// Convert BEFORE EmptyClipboard so embedded NUL characters never wipe the clipboard.
	utf16Data, err := syscall.UTF16FromString(text)
	if err != nil {
		return err
	}
	byteLen := uintptr(len(utf16Data) * 2)
	hMem, _, err := procGlobalAlloc.Call(gmemMoveable, byteLen)
	if hMem == 0 {
		return fmt.Errorf("GlobalAlloc failed: %v", err)
	}
	ptr, _, _ := procGlobalLock.Call(hMem)
	if ptr == 0 {
		_, _, _ = procGlobalFree.Call(hMem)
		return fmt.Errorf("GlobalLock failed")
	}
	_, _, _ = procRtlMoveMemory.Call(ptr, uintptr(unsafe.Pointer(&utf16Data[0])), byteLen)
	_, _, _ = procGlobalUnlock.Call(hMem)

	r, _, err := procOpenClipboard.Call(0)
	if r == 0 {
		_, _, _ = procGlobalFree.Call(hMem)
		return fmt.Errorf("OpenClipboard failed: %v", err)
	}
	defer procCloseClipboard.Call()
	_, _, _ = procEmptyClipboard.Call()
	res, _, err := procSetClipboardData.Call(cfUnicodeText, hMem)
	if res == 0 {
		_, _, _ = procGlobalFree.Call(hMem)
		return fmt.Errorf("SetClipboardData failed: %v", err)
	}
	return nil
}

func isVKDown(vk int) bool {
	state, _, _ := procGetAsyncKeyState.Call(uintptr(vk))
	return (uint16(state) & 0x8000) != 0
}

func (w *win32Backend) IsEscapePressed() bool {
	return isVKDown(vkEscape)
}

func (w *win32Backend) IsAnyModifierKeyPressed() bool {
	return isVKDown(vkControl) || isVKDown(vkShift) || isVKDown(vkMenu) || isVKDown(vkLWin) || isVKDown(vkRWin)
}
