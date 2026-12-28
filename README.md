# SkyDesk v2 — Skydive-Class BYOK Desktop Automation (Windows x64 & ARM64)

SkyDesk is a **zero-backend**, Skydive-style desktop AI agent and screen-guidance app for **Windows x64 & ARM64**. Connect **OpenAI**, **Google Gemini**, **Anthropic Claude**, OR **any custom API key** (OpenRouter, Groq, xAI Grok, Mistral, Together, DeepSeek, Azure OpenAI, Ollama, LM Studio, private gateways) — plus **external HTTP/Webhook tool connectors** — with **40 world languages** (including RTL layout support).

---

## Core Architecture

| Layer | Technology | Why it works on both x64 & ARM64 |
| --- | --- | --- |
| **Desktop Shell & UI** | Electron + React + TypeScript + Vite | First-class Windows `x64` & `ARM64` installers (`electron-builder`) with custom `build/icon.ico` |
| **Native Win32 Daemon** | Pure Go (`user32.dll`, `kernel32.dll`, `shcore.dll`, **zero CGO**) | Zero `node-gyp` errors; pre-built `skydesk-input-x64.exe` (2.1 MB) & `skydesk-input-arm64.exe` (2.0 MB) |
| **Encrypted Key Vault** | Electron `safeStorage` (**Windows DPAPI**) | Keys, custom headers & webhook tokens encrypted locally on disk; atomic writes |
| **Live Screen Capture** | Electron `desktopCapturer` (in-memory JPEG) | Zero disk retention, **Smart Frame-Diff** dedupe, high-res `zoom_region` crops |
| **Universal AI & Voice** | WebSockets (`OpenAI Realtime`, `Gemini Live`) + Vision Tool Loops (`Anthropic`, `OpenAI /responses`, `OpenAI-compatible`) | Bidirectional PCM audio, **Whisper STT** + Web Speech STT/TTS in 40 languages |

---

## Capabilities (Skydive Parity + Extensions)

- **Unlimited Custom AI Connectors** — 11 one-click templates (`OpenRouter`, `Groq`, `xAI Grok`, `Mistral`, `Together`, `DeepSeek`, `Azure OpenAI`, `Ollama`, `LM Studio`, `Anthropic Proxy`, `Gemini Custom`), editable protocol, encrypted `authHeaderName` & custom JSON headers, quick-switch dropdown inside the HUD.
- **External Tool / Webhook Connectors** — Connect Slack, Notion, Zapier, n8n, Home Assistant, or any REST API (callable directly by the AI via `call_connector` with approval gates).
- **40 Worldwide Languages & RTL** — Full localized UI dictionaries (including English, Telugu `తెలుగు`, Hindi, Tamil, Spanish, French, German, Arabic `العربية` RTL, Chinese, Japanese, Korean, Portuguese, Russian) + BCP-47 speech tags for STT/TTS + AI response language hint + Unicode typing/clipboard for every script.
- **Complete Windows Control** — Smooth cursor motion (`Deliberate`/`Balanced`/`Fast`), click/double/triple/drag/scroll, Unicode typing, shortcuts & `key_hold`, `list_windows`, `focus_window`, `window_action` (minimize/maximize/restore/close), native `CF_UNICODETEXT` clipboard, `zoom_region`, `open_app_or_url` (hard-blocked against unsafe schemes/UNC/shell injection), and safety-gated `run_command` (PowerShell/CMD).
- **Overlay & Safety Stack** — Transparent click-through circles/boxes/arrows/pointers/zoom frames/notes with inline `×` buttons, animated AI cursor ripple, double-`Esc` global kill-switch, instant physical mouse takeover pause, and pre-action safety countdown approvals (blocks password managers, destructive/financial/messaging/command actions).
- **Security Hardened** — Strict origin pinning on test/list/tool IPC (prevents stored secret exfiltration), `redirect: 'manual'` SSRF protection, CSP headers + navigation locks, `sync.Once` Win32 callbacks (zero handle/callback leak), strict 8-byte aligned `INPUT` structs verified at compile time on both `amd64` and `arm64`, and `GlobalSize`-bounded clipboard reads.

---

## Verification Status

- **Go Win32 Daemon:** `go test` **3/3 pass**, `go vet` `windows/amd64` & `windows/arm64` **pass** (with compile-time 40/32/24-byte ABI assertions).
- **TypeScript & Vite Build:** `npm run typecheck` **0 errors**, `npm run build` **pass** (`hud`, `overlay`, `settings`, `dist-main`).
- **Node Test Suite:** **34/34 pass** (`tests/core.test.ts` 5, `tests/security.test.ts` 20, `tests/integration.test.ts` 9).
- **Visual Browser QA:** Verified Settings, Custom Connectors, Telugu & Arabic RTL, HUD drawer, and Overlay rendering.

---

## Building Windows Installers (`x64` & `ARM64`)

### Option A: GitHub Actions (Recommended — zero local toolchain needed)
Push this repository to GitHub and run **`Build Windows (x64 & ARM64)`** ([build-windows.yml](.github/workflows/build-windows.yml)) to automatically build and upload:
- `SkyDesk-1.0.0-win-x64-setup.exe` & `SkyDesk-1.0.0-portable-win-x64.exe`
- `SkyDesk-1.0.0-win-arm64-setup.exe` & `SkyDesk-1.0.0-portable-win-arm64.exe`

### Option B: Locally on your Windows Laptop
```bash
npm install
npm run build
npm run dist:win:x64     # Intel / AMD 64-bit Windows
npm run dist:win:arm64   # Snapdragon / ARM64 Windows
```

*(Note: `bin/skydesk-input-x64.exe` and `bin/skydesk-input-arm64.exe` are pre-built. Rebuild anytime with `bash scripts/build-win-input.sh`.)*
