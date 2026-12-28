import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray,
} from 'electron';
import path from 'node:path';
import type { AppSettings, CustomAIConnector, ProviderConfig, ProviderId, ToolConnector } from '../shared/types';
import { AgentOrchestrator } from './agentOrchestrator';
import { InputBridge } from './inputBridge';
import { ScreenCaptureService } from './screenCapture';
import { SettingsStore } from './store';

let hudWin: BrowserWindow | null = null;
let overlayWin: BrowserWindow | null = null;
let settingsWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let registeredShortcut = '';

let store: SettingsStore;
let input: InputBridge;
let screenCapture: ScreenCaptureService;
let orchestrator: AgentOrchestrator;

const isDev = !app.isPackaged && Boolean(process.env.VITE_DEV_SERVER_URL);

function rendererUrl(page: 'hud' | 'overlay' | 'settings'): string {
  if (isDev) {
    return `${process.env.VITE_DEV_SERVER_URL}/src/renderer/${page}/${page}.html`;
  }
  return path.join(__dirname, '..', '..', 'dist-renderer', 'src', 'renderer', page, `${page}.html`);
}

function loadPage(win: BrowserWindow, page: 'hud' | 'overlay' | 'settings'): void {
  const target = rendererUrl(page);
  if (isDev) void win.loadURL(target);
  else void win.loadFile(target);
}

function hardenWindow(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (ev, url) => {
    const allowedLocal = isDev && process.env.VITE_DEV_SERVER_URL ? url.startsWith(process.env.VITE_DEV_SERVER_URL) : url.startsWith('file://');
    if (!allowedLocal) ev.preventDefault();
  });
}

function getPreloadPath(): string {
  return path.join(__dirname, 'preload.js');
}

function createHudWindow(): void {
  const primary = screen.getPrimaryDisplay().workArea;
  const width = 520;
  const height = 84;
  hudWin = new BrowserWindow({
    width,
    height,
    x: Math.round(primary.x + (primary.width - width) / 2),
    y: primary.y + 14,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: false,
    hasShadow: false,
    show: true,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  hardenWindow(hudWin);
  hudWin.setAlwaysOnTop(true, 'floating');
  hudWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  loadPage(hudWin, 'hud');
  hudWin.on('closed', () => {
    hudWin = null;
  });
}

function createOverlayWindow(): void {
  const display = screen.getPrimaryDisplay();
  overlayWin = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    enableLargerThanScreen: true,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  hardenWindow(overlayWin);
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setIgnoreMouseEvents(true, { forward: true });
  overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  loadPage(overlayWin, 'overlay');
  overlayWin.on('closed', () => {
    overlayWin = null;
  });
}

function syncOverlayBounds(displayIndex: number): void {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  const displays = screen.getAllDisplays();
  const target = displayIndex >= 0 && displayIndex < displays.length ? displays[displayIndex] : screen.getPrimaryDisplay();
  overlayWin.setBounds(target.bounds);
}

function openSettingsWindow(): void {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  settingsWin = new BrowserWindow({
    width: 1060,
    height: 740,
    minWidth: 800,
    minHeight: 580,
    title: 'SkyDesk — Settings, Custom Connectors & Languages',
    backgroundColor: '#0c0f14',
    autoHideMenuBar: true,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  hardenWindow(settingsWin);
  loadPage(settingsWin, 'settings');
  settingsWin.on('closed', () => {
    settingsWin = null;
  });
}

function toggleHud(): void {
  if (!hudWin) {
    createHudWindow();
    return;
  }
  if (hudWin.isVisible()) hudWin.hide();
  else {
    hudWin.show();
    hudWin.focus();
  }
}

function bindGlobalShortcut(shortcut: string): void {
  if (registeredShortcut) {
    try {
      globalShortcut.unregister(registeredShortcut);
    } catch {
      // ignore
    }
    registeredShortcut = '';
  }
  const clean = shortcut.trim();
  if (!clean) return;
  try {
    if (globalShortcut.register(clean, toggleHud)) registeredShortcut = clean;
  } catch {
    // ignore unsupported accelerator
  }
}

function createTray(): void {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.5" fill="#0E1116" stroke="#38BDF8" stroke-width="1.5"/><path d="M5 10.5L8 4.2L11 10.5L8 8.7Z" fill="#38BDF8"/></svg>`;
  const icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  tray = new Tray(icon);
  tray.setToolTip('SkyDesk — Desktop AI Control');
  const menu = Menu.buildFromTemplate([
    { label: 'Show / Hide HUD', click: () => toggleHud() },
    { label: 'Settings & Connectors', click: () => openSettingsWindow() },
    { label: 'Run Interactive Demo', click: () => void orchestrator.runInteractiveDemo() },
    { type: 'separator' },
    { label: 'Stop Agent (Esc×2)', click: () => orchestrator.stop('Stopped from taskbar tray') },
    { label: 'Clear Screen Annotations', click: () => orchestrator.clearAnnotations() },
    { type: 'separator' },
    { label: 'Quit SkyDesk', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => toggleHud());
}

function broadcastSnapshot(): void {
  const snap = orchestrator.getSnapshot();
  if (overlayWin) {
    if (snap.pendingApproval) overlayWin.setIgnoreMouseEvents(false);
    else overlayWin.setIgnoreMouseEvents(true, { forward: true });
  }
  for (const w of [hudWin, overlayWin, settingsWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('skydesk:snapshot', snap);
  }
}

function wireIpc(): void {
  ipcMain.handle('skydesk:get-settings', () => ({
    settings: store.getPublicSettings(),
    encryptionAvailable: store.isEncryptionAvailable(),
  }));

  ipcMain.handle('skydesk:update-settings', (_e, patch: Partial<AppSettings>) => {
    const updated = store.updateSettings(patch);
    if (patch.shortcut !== undefined) bindGlobalShortcut(updated.shortcut);
    if (patch.selectedDisplayIndex !== undefined) syncOverlayBounds(updated.selectedDisplayIndex);
    broadcastSnapshot();
    return updated;
  });

  ipcMain.handle('skydesk:upsert-custom-connector', (_e, c: CustomAIConnector) => {
    const updated = store.upsertCustomConnector(c);
    broadcastSnapshot();
    return updated;
  });
  ipcMain.handle('skydesk:delete-custom-connector', (_e, id: string) => {
    const updated = store.deleteCustomConnector(id);
    broadcastSnapshot();
    return updated;
  });
  ipcMain.handle('skydesk:upsert-tool-connector', (_e, t: ToolConnector) => {
    const updated = store.upsertToolConnector(t);
    broadcastSnapshot();
    return updated;
  });
  ipcMain.handle('skydesk:delete-tool-connector', (_e, id: string) => {
    const updated = store.deleteToolConnector(id);
    broadcastSnapshot();
    return updated;
  });
  ipcMain.handle('skydesk:test-custom-connector', (_e, c: CustomAIConnector) => orchestrator.testCustomConnector(c));
  ipcMain.handle('skydesk:list-custom-connector-models', (_e, c: CustomAIConnector) =>
    orchestrator.listCustomConnectorModels(c)
  );
  ipcMain.handle('skydesk:test-tool-connector', (_e, p: { connector: ToolConnector; payload: Record<string, unknown> }) =>
    orchestrator.testToolConnector(p.connector, p.payload)
  );
  ipcMain.handle('skydesk:switch-target', (_e, p: { provider: ProviderId; connectorId: string | null }) =>
    orchestrator.switchTarget(p.provider, p.connectorId)
  );
  ipcMain.handle('skydesk:transcribe-audio', (_e, p: { audioBase64: string; mimeType: string }) =>
    orchestrator.transcribeAudio(p.audioBase64, p.mimeType)
  );

  ipcMain.handle('skydesk:get-snapshot', () => orchestrator.getSnapshot());
  ipcMain.handle('skydesk:start-session', () => orchestrator.startSession());
  ipcMain.handle('skydesk:stop-session', (_e, reason?: string) => orchestrator.stop(reason));
  ipcMain.handle('skydesk:resume-session', () => orchestrator.resume());
  ipcMain.handle('skydesk:send-prompt', (_e, text: string) => orchestrator.sendPrompt(text));
  ipcMain.on('skydesk:audio-chunk', (_e, data: { base64Pcm16: string; sampleRate: number }) => {
    orchestrator.pushAudioChunk(data.base64Pcm16, data.sampleRate);
  });
  ipcMain.handle('skydesk:clear-annotations', (_e, id?: string) => orchestrator.clearAnnotations(id));
  ipcMain.handle('skydesk:reset-memory', () => orchestrator.resetMemory());
  ipcMain.handle('skydesk:resolve-approval', (_e, approved: boolean) => orchestrator.resolvePendingApproval(approved));
  ipcMain.handle('skydesk:test-provider', (_e, p: { id: ProviderId; override?: Partial<ProviderConfig> }) =>
    orchestrator.testProvider(p.id, p.override)
  );
  ipcMain.handle('skydesk:list-models', (_e, p: { id: ProviderId; override?: Partial<ProviderConfig> }) =>
    orchestrator.listProviderModels(p.id, p.override)
  );
  ipcMain.handle('skydesk:run-demo', () => orchestrator.runInteractiveDemo());

  ipcMain.on('skydesk:open-settings', () => openSettingsWindow());
  ipcMain.on('skydesk:minimize-hud', () => hudWin?.hide());
  ipcMain.on('skydesk:quit-app', () => app.quit());
  ipcMain.on('skydesk:overlay-interactive', (_e, interactive: boolean) => {
    if (!overlayWin) return;
    const snap = orchestrator.getSnapshot();
    if (interactive || snap.pendingApproval) overlayWin.setIgnoreMouseEvents(false);
    else overlayWin.setIgnoreMouseEvents(true, { forward: true });
  });
  ipcMain.on('skydesk:resize-hud', (_e, height: number) => {
    if (!hudWin) return;
    const bounds = hudWin.getBounds();
    const clamped = Math.max(70, Math.min(480, Math.round(height)));
    if (Math.abs(bounds.height - clamped) > 2) hudWin.setBounds({ ...bounds, height: clamped });
  });
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    hudWin?.show();
    hudWin?.focus();
  });

  void app.whenReady().then(async () => {
    store = new SettingsStore();
    input = new InputBridge();
    screenCapture = new ScreenCaptureService();
    await input.start();

    orchestrator = new AgentOrchestrator(store, input, screenCapture);
    orchestrator.on('snapshot', () => broadcastSnapshot());
    orchestrator.on('audio_out', (chunk) => {
      if (hudWin && !hudWin.isDestroyed()) hudWin.webContents.send('skydesk:audio-out', chunk);
    });

    wireIpc();
    createOverlayWindow();
    createHudWindow();
    createTray();
    bindGlobalShortcut(store.getPublicSettings().shortcut);

    screen.on('display-metrics-changed', () => {
      syncOverlayBounds(store.getPublicSettings().selectedDisplayIndex);
      broadcastSnapshot();
    });
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    input?.stop();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'win32') app.quit();
  });
}
