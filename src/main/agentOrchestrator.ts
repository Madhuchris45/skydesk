import { shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getLanguageOption } from '../shared/i18n';
import { assessActionSafety, formatActionSummary, isUnsafeOpenTarget } from '../shared/safety';
import { buildConnectorCatalogPrompt, normToPixel, SYSTEM_PROMPT_TEMPLATE } from '../shared/tools';
import type {
  ActionLogEntry,
  AgentSnapshot,
  AgentStatus,
  ConnectionTestResult,
  CursorState,
  CustomAIConnector,
  DesktopAction,
  DiscoveredModel,
  OverlayAnnotation,
  PendingApproval,
  ProviderConfig,
  ProviderId,
  ToolConnector,
} from '../shared/types';
import { AnthropicAdapter } from './ai/anthropic';
import type { AgentSessionHandle, AIProviderAdapter } from './ai/base';
import { CustomConnectorAdapter } from './ai/customConnector';
import { GeminiAdapter } from './ai/gemini';
import { OpenAIAdapter } from './ai/openai';
import { transcribeWithWhisper } from './ai/whisper';
import { invokeToolConnector } from './connectors';
import type { InputBridge } from './inputBridge';
import type { ScreenCaptureService } from './screenCapture';
import type { SettingsStore } from './store';

interface ApprovalResolver {
  id: string;
  action: DesktopAction;
  assessment: ReturnType<typeof assessActionSafety>;
  createdAt: number;
  timeoutSeconds: number;
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout | null;
}

function sameOrigin(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

export class AgentOrchestrator extends EventEmitter {
  private adapters: Record<ProviderId, AIProviderAdapter>;
  private customAdapter = new CustomConnectorAdapter();
  private session: AgentSessionHandle | null = null;
  private frameTimer: NodeJS.Timeout | null = null;
  private status: AgentStatus = 'idle';
  private statusText = 'Ready — press Ctrl+Shift+Space or type to start';
  private lastTranscript = '';
  private lastAssistantText = '';
  private annotations: OverlayAnnotation[] = [];
  private cursor: CursorState = { x: 500, y: 500, visible: false, updatedAt: Date.now() };
  private approvalQueue: ApprovalResolver[] = [];
  private actionCount = 0;
  private sessionStartedAt: number | null = null;
  private estimatedTokens = { input: 0, output: 0 };
  private logs: ActionLogEntry[] = [];
  private demoAbort = false;
  private sessionEpoch = 0;

  constructor(
    private store: SettingsStore,
    private input: InputBridge,
    private screen: ScreenCaptureService
  ) {
    super();
    this.adapters = {
      openai: new OpenAIAdapter('openai'),
      gemini: new GeminiAdapter(),
      anthropic: new AnthropicAdapter(),
      custom: new OpenAIAdapter('custom'),
    };

    this.input.on('kill_switch', () => {
      this.stop('Stopped by double-Escape kill switch');
    });

    this.input.on('user_takeover', () => {
      const cfg = this.store.getInternalSettings();
      if (!cfg.safety.pauseOnUserMouseMove) return;
      if (this.status === 'acting' || this.status === 'thinking' || this.status === 'awaiting_approval') {
        this.status = 'paused_user';
        this.statusText = 'Paused — you took control of the mouse';
        this.session?.interrupt();
        this.pushLog('system', 'Paused: user moved mouse and took priority.');
        this.emitSnapshot();
      }
    });
  }

  private getCurrentPendingApproval(): PendingApproval | null {
    const head = this.approvalQueue[0];
    if (!head) return null;
    return {
      id: head.id,
      action: head.action,
      assessment: head.assessment,
      createdAt: head.createdAt,
      timeoutSeconds: head.timeoutSeconds,
    };
  }

  public getSnapshot(): AgentSnapshot {
    const settings = this.store.getPublicSettings();
    const activeConn = settings.activeConnectorId
      ? settings.customConnectors.find((c) => c.id === settings.activeConnectorId) ?? null
      : null;
    const providerCfg = settings.providers[settings.activeProvider];
    const monitors = this.screen.listMonitors();
    const activeMonitor = this.screen.getActiveMonitor(settings.selectedDisplayIndex);

    const availableTargets: AgentSnapshot['availableTargets'] = [
      ...(['openai', 'gemini', 'anthropic', 'custom'] as ProviderId[]).map((p) => ({
        id: `provider:${p}`,
        label: p === 'custom' ? 'Custom/Local' : p.toUpperCase(),
        provider: p,
        connectorId: null,
        model: settings.providers[p].model,
        mode: settings.providers[p].transportMode,
      })),
      ...settings.customConnectors.map((c) => ({
        id: `conn:${c.id}`,
        label: c.name,
        provider: 'custom' as ProviderId,
        connectorId: c.id,
        model: c.model,
        mode:
          c.protocol === 'openai-realtime' || c.protocol === 'gemini-live'
            ? ('realtime' as const)
            : ('turn-based' as const),
      })),
    ];

    const mode = activeConn
      ? activeConn.protocol === 'openai-realtime' || activeConn.protocol === 'gemini-live'
        ? 'realtime'
        : 'turn-based'
      : providerCfg.transportMode;

    return {
      status: this.status,
      activeProvider: settings.activeProvider,
      activeConnectorId: activeConn?.id ?? null,
      activeConnectorName: activeConn ? activeConn.name : settings.activeProvider.toUpperCase(),
      activeModel: activeConn ? activeConn.model : providerCfg.model,
      transportMode: mode,
      statusText: this.statusText,
      lastTranscript: this.lastTranscript,
      lastAssistantText: this.lastAssistantText,
      annotations: this.annotations,
      cursor: this.cursor,
      pendingApproval: this.getCurrentPendingApproval(),
      actionCount: this.actionCount,
      sessionStartedAt: this.sessionStartedAt,
      estimatedTokens: { ...this.estimatedTokens },
      monitors,
      activeMonitor,
      nativeArch: this.input.getArchLabel(),
      nativeBridgeAvailable: this.input.isAvailable(),
      overlayTheme: settings.overlay,
      micMuted: settings.micMuted,
      speakerMuted: settings.speakerMuted,
      keepFocusInHud: settings.keepFocusInHud,
      simulatorMode: settings.simulatorMode || !this.input.isAvailable(),
      language: settings.language,
      uiLanguage: settings.uiLanguage,
      sttProvider: providerCfg.sttProvider ?? 'browser',
      availableTargets,
      logs: this.logs.slice(-80),
    };
  }

  private emitSnapshot(): void {
    this.emit('snapshot', this.getSnapshot());
  }

  private pushLog(kind: ActionLogEntry['kind'], summary: string, detail?: string): void {
    const keepLog = this.store.getPublicSettings().safety.keepLocalTextAuditLog;
    if (!keepLog && kind !== 'error') return;
    this.logs.push({ id: randomUUID(), timestamp: Date.now(), kind, summary, detail });
    if (this.logs.length > 200) this.logs.splice(0, this.logs.length - 200);
  }

  // Never send a stored secret to a different origin than the one it was saved for.
  public async testProvider(id: ProviderId, override?: Partial<ProviderConfig>): Promise<ConnectionTestResult> {
    const saved = this.store.getProviderConfig(id);
    const targetUrl = override?.baseUrl ?? saved.baseUrl;
    const reuseSavedKey = sameOrigin(targetUrl, saved.baseUrl);
    const merged: ProviderConfig = {
      ...saved,
      ...override,
      baseUrl: targetUrl,
      apiKey: override?.apiKey?.trim() ? override.apiKey.trim() : reuseSavedKey ? saved.apiKey : undefined,
    };
    return this.adapters[id].testConnection(merged);
  }

  public async listProviderModels(id: ProviderId, override?: Partial<ProviderConfig>): Promise<DiscoveredModel[]> {
    const saved = this.store.getProviderConfig(id);
    const targetUrl = override?.baseUrl ?? saved.baseUrl;
    const reuseSavedKey = sameOrigin(targetUrl, saved.baseUrl);
    const merged: ProviderConfig = {
      ...saved,
      ...override,
      baseUrl: targetUrl,
      apiKey: override?.apiKey?.trim() ? override.apiKey.trim() : reuseSavedKey ? saved.apiKey : undefined,
    };
    return this.adapters[id].listModels(merged);
  }

  public async testCustomConnector(connector: CustomAIConnector): Promise<ConnectionTestResult> {
    const saved = this.store.getInternalConnector(connector.id);
    const reuse = Boolean(saved && sameOrigin(connector.baseUrl, saved.baseUrl));
    const merged: CustomAIConnector = {
      ...connector,
      apiKey: connector.apiKey?.trim() ? connector.apiKey.trim() : reuse ? saved?.apiKey : undefined,
      customHeaders: connector.customHeaders ?? (reuse ? saved?.customHeaders : undefined),
    };
    return this.customAdapter.testConnection(merged);
  }

  public async listCustomConnectorModels(connector: CustomAIConnector): Promise<DiscoveredModel[]> {
    const saved = this.store.getInternalConnector(connector.id);
    const reuse = Boolean(saved && sameOrigin(connector.baseUrl, saved.baseUrl));
    const merged: CustomAIConnector = {
      ...connector,
      apiKey: connector.apiKey?.trim() ? connector.apiKey.trim() : reuse ? saved?.apiKey : undefined,
      customHeaders: connector.customHeaders ?? (reuse ? saved?.customHeaders : undefined),
    };
    return this.customAdapter.listModels(merged);
  }

  public async testToolConnector(connector: ToolConnector, payload: Record<string, unknown>): Promise<{ ok: boolean; status: number; body: string }> {
    const saved = this.store.getInternalToolConnectors().find((t) => t.id === connector.id);
    const reuse = Boolean(saved && sameOrigin(connector.url, saved.url));
    const merged: ToolConnector = {
      ...connector,
      apiKey: connector.apiKey?.trim() ? connector.apiKey.trim() : reuse ? saved?.apiKey : undefined,
      headers: connector.headers ?? (reuse ? saved?.headers : undefined),
    };
    return invokeToolConnector(merged, payload);
  }

  public async transcribeAudio(audioBase64: string, mimeType: string): Promise<string> {
    const settings = this.store.getInternalSettings();
    const openaiCfg = settings.providers.openai;
    const baseUrl = openaiCfg.whisperBaseUrl || openaiCfg.baseUrl || 'https://api.openai.com/v1';
    const apiKey = sameOrigin(baseUrl, openaiCfg.baseUrl) ? openaiCfg.apiKey ?? '' : '';
    const text = await transcribeWithWhisper({
      baseUrl,
      apiKey,
      model: openaiCfg.whisperModel || 'whisper-1',
      language: settings.language,
      audioBase64,
      mimeType,
    });
    if (text) await this.sendPrompt(text);
    return text;
  }

  public switchTarget(provider: ProviderId, connectorId: string | null): void {
    this.stop('Switched AI connector');
    this.store.updateSettings({ activeProvider: provider, activeConnectorId: connectorId });
    this.emitSnapshot();
  }

  public async startSession(): Promise<void> {
    if (this.session) return;
    const epoch = ++this.sessionEpoch;
    const settings = this.store.getInternalSettings();
    const activeConn = settings.activeConnectorId ? this.store.getInternalConnector(settings.activeConnectorId) : null;
    const providerId = settings.activeProvider;
    const providerCfg = settings.providers[providerId];

    if (!activeConn && providerId !== 'custom' && !providerCfg.apiKey) {
      this.status = 'error';
      this.statusText = `Add your ${providerId.toUpperCase()} API key or select a Custom Connector in Settings`;
      this.pushLog('error', this.statusText);
      this.emitSnapshot();
      return;
    }

    this.screen.resetFrameDiff();
    this.status = 'connecting';
    this.statusText = activeConn
      ? `Connecting to ${activeConn.name} (${activeConn.model})…`
      : `Connecting to ${providerId} (${providerCfg.model})…`;
    this.sessionStartedAt = Date.now();
    this.lastAssistantText = '';
    this.emitSnapshot();

    const promptParts = [SYSTEM_PROMPT_TEMPLATE];
    if (settings.language && settings.language !== 'auto') {
      const lang = getLanguageOption(settings.language);
      promptParts.push(
        `\nUSER LANGUAGE PREFERENCE: Respond and annotate concisely in ${lang.name} (${lang.nativeName}, code "${lang.code}") unless the user explicitly speaks another language.`
      );
    }
    if (settings.customInstructions.trim()) {
      promptParts.push(`\nUSER CUSTOM INSTRUCTIONS:\n${settings.customInstructions.trim()}`);
    }
    const connectorCatalog = buildConnectorCatalogPrompt(settings.toolConnectors);
    if (connectorCatalog) promptParts.push(connectorCatalog);

    const callbacks = {
      onStatusText: (text: string) => {
        if (epoch !== this.sessionEpoch) return;
        if (this.status !== 'awaiting_approval' && this.status !== 'paused_user') this.statusText = text;
        this.emitSnapshot();
      },
      onTranscript: (text: string) => {
        if (epoch !== this.sessionEpoch) return;
        this.lastTranscript = text;
        this.pushLog('user', text);
        this.emitSnapshot();
      },
      onAssistantText: (chunk: string) => {
        if (epoch !== this.sessionEpoch) return;
        this.lastAssistantText = this.session?.isRealtime ? `${this.lastAssistantText}${chunk}`.slice(-600) : chunk;
        this.pushLog('assistant', chunk.trim());
        this.emitSnapshot();
      },
      onAudioChunk: (base64Pcm: string, sampleRate: number) => {
        if (epoch !== this.sessionEpoch) return;
        if (!this.store.getPublicSettings().speakerMuted) {
          this.emit('audio_out', { base64Pcm, sampleRate });
        }
      },
      onTokenUsage: (inTok: number, outTok: number) => {
        if (epoch !== this.sessionEpoch) return;
        this.estimatedTokens.input += inTok;
        this.estimatedTokens.output += outTok;
        this.emitSnapshot();
      },
      captureFrame: async () => {
        const cur = this.store.getPublicSettings();
        return this.screen.captureFrame(cur.selectedDisplayIndex, cur.frameMaxWidth, cur.jpegQuality, false);
      },
      onAction: async (action: DesktopAction) => this.executeAction(action, epoch, false),
      onError: (err: Error) => {
        if (epoch !== this.sessionEpoch) return;
        this.status = 'error';
        this.statusText = err.message;
        this.pushLog('error', err.message);
        this.emitSnapshot();
      },
      onSessionEnded: () => {
        if (epoch === this.sessionEpoch) this.cleanupSession();
      },
    };

    try {
      const handle = activeConn
        ? await this.customAdapter.startSession(activeConn, promptParts.join('\n'), settings.frameIntervalMs, callbacks)
        : await this.adapters[providerId].startSession(providerCfg, promptParts.join('\n'), settings.frameIntervalMs, callbacks);

      // Guard against stop() invoked while connecting.
      if (epoch !== this.sessionEpoch) {
        handle.close();
        return;
      }

      this.session = handle;
      this.status = this.session.isRealtime ? 'listening' : 'idle';
      this.emitSnapshot();
      if (this.session.isRealtime) this.startFrameLoop();
    } catch (err) {
      if (epoch !== this.sessionEpoch) return;
      this.session = null;
      this.status = 'error';
      this.statusText = err instanceof Error ? err.message : String(err);
      this.pushLog('error', this.statusText);
      this.emitSnapshot();
    }
  }

  private startFrameLoop(): void {
    this.stopFrameLoop();
    const tick = async () => {
      if (!this.session || !this.session.isRealtime) return;
      if (this.status === 'paused_user' || this.status === 'awaiting_approval') return;
      const cfg = this.store.getPublicSettings();
      const frame = await this.screen.captureFrame(
        cfg.selectedDisplayIndex,
        cfg.frameMaxWidth,
        cfg.jpegQuality,
        cfg.smartFrameDiff
      );
      if (frame && this.session) this.session.sendFrame(frame);
    };
    const interval = Math.max(400, this.store.getPublicSettings().frameIntervalMs);
    this.frameTimer = setInterval(() => void tick(), interval);
    void tick();
  }

  private stopFrameLoop(): void {
    if (this.frameTimer) {
      clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
  }

  public async sendPrompt(text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    if (!this.session) await this.startSession();
    if (!this.session) return;
    this.lastAssistantText = '';
    this.status = 'thinking';
    this.statusText = 'Thinking…';
    this.emitSnapshot();
    await this.session.sendUserText(clean);
  }

  public pushAudioChunk(base64Pcm16: string, sampleRate: number): void {
    const cfg = this.store.getPublicSettings();
    if (cfg.micMuted || !this.session || !this.session.isRealtime) return;
    if (this.status === 'paused_user') return;
    this.session.sendAudioChunk(base64Pcm16, sampleRate);
  }

  public resume(): void {
    if (this.status === 'paused_user') {
      this.status = this.approvalQueue.length > 0 ? 'awaiting_approval' : this.session?.isRealtime ? 'listening' : 'idle';
      this.statusText = 'Resumed';
      this.pushLog('system', 'Session resumed by user.');
      this.emitSnapshot();
    }
  }

  public stop(reason = 'Stopped by user'): void {
    this.sessionEpoch += 1;
    this.demoAbort = true;
    this.denyAllPendingApprovals(true);
    this.stopFrameLoop();
    if (this.session) {
      const s = this.session;
      this.session = null;
      try {
        s.interrupt();
        s.close();
      } catch {
        // ignore close race
      }
    }
    this.status = 'idle';
    this.statusText = reason;
    this.cursor = { ...this.cursor, visible: false, clicking: false, updatedAt: Date.now() };
    this.pushLog('system', reason);
    this.emitSnapshot();
  }

  private cleanupSession(): void {
    this.stopFrameLoop();
    this.session = null;
    if (this.status !== 'error') {
      this.status = 'idle';
      this.statusText = 'Session ended';
    }
    this.cursor = { ...this.cursor, visible: false, clicking: false, updatedAt: Date.now() };
    this.emitSnapshot();
  }

  public clearAnnotations(id?: string): void {
    this.annotations = id ? this.annotations.filter((a) => a.id !== id) : [];
    this.emitSnapshot();
  }

  public resetMemory(): void {
    this.logs = [];
    this.annotations = [];
    this.lastTranscript = '';
    this.lastAssistantText = '';
    this.estimatedTokens = { input: 0, output: 0 };
    this.actionCount = 0;
    this.stop('Memory & session history cleared');
  }

  private denyAllPendingApprovals(silent = false): void {
    while (this.approvalQueue.length > 0) {
      const entry = this.approvalQueue.shift()!;
      if (entry.timer) clearTimeout(entry.timer);
      entry.resolve(false);
    }
    if (!silent) this.emitSnapshot();
  }

  public resolvePendingApproval(approved: boolean): void {
    const entry = this.approvalQueue.shift();
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this.pushLog('safety', approved ? 'User approved sensitive action.' : 'User denied sensitive action.');
    this.status = this.approvalQueue.length > 0 ? 'awaiting_approval' : this.session?.isRealtime ? 'listening' : 'acting';
    this.statusText = approved ? 'Approved — continuing' : 'Action denied by user';
    this.emitSnapshot();
    entry.resolve(approved);
  }

  private async requestApproval(action: DesktopAction, assessment: ReturnType<typeof assessActionSafety>): Promise<boolean> {
    const cfg = this.store.getPublicSettings();
    const id = randomUUID();
    const timeoutSeconds = cfg.safety.approvalAutoDenySeconds;

    return new Promise<boolean>((resolve) => {
      const entry: ApprovalResolver = {
        id,
        action,
        assessment,
        createdAt: Date.now(),
        timeoutSeconds,
        resolve,
        timer: null,
      };
      if (timeoutSeconds > 0) {
        entry.timer = setTimeout(() => {
          const idx = this.approvalQueue.findIndex((q) => q.id === id);
          if (idx >= 0) {
            this.approvalQueue.splice(idx, 1);
            this.pushLog('safety', 'Approval timed out — auto-denied.');
            this.status = this.approvalQueue.length > 0 ? 'awaiting_approval' : this.session?.isRealtime ? 'listening' : 'idle';
            this.emitSnapshot();
            resolve(false);
          }
        }, timeoutSeconds * 1000);
      }
      this.approvalQueue.push(entry);
      this.status = 'awaiting_approval';
      this.statusText = assessment.reason || 'Approval required before continuing';
      this.pushLog('safety', `Paused for approval: ${formatActionSummary(action)}`, assessment.reason);
      this.emitSnapshot();
    });
  }

  private async runLocalShell(command: string, shellKind: 'powershell' | 'cmd'): Promise<string> {
    const bin = process.platform === 'win32' ? (shellKind === 'cmd' ? 'cmd.exe' : 'powershell.exe') : '/bin/sh';
    const args =
      process.platform === 'win32'
        ? shellKind === 'cmd'
          ? ['/d', '/s', '/c', command]
          : ['-NoProfile', '-NonInteractive', '-Command', command]
        : ['-c', command];

    return new Promise<string>((resolve) => {
      execFile(bin, args, { timeout: 25000, maxBuffer: 512 * 1024, windowsHide: true }, (err, stdout, stderr) => {
        const out = `${stdout || ''}${stderr ? `\nSTDERR:\n${stderr}` : ''}`.trim().slice(0, 3500);
        if (err) resolve(`Command exited with error (${err.message}).\n${out}`);
        else resolve(out || '(Command completed with no output)');
      });
    });
  }

  private async launchSafeLocalTarget(target: string): Promise<string> {
    const check = isUnsafeOpenTarget(target);
    if (check.blocked) return `BLOCKED: ${check.reason}`;
    if (/^https?:\/\//i.test(target)) {
      await shell.openExternal(target);
      return `Opened URL in default browser: ${target}`;
    }
    const errMsg = await shell.openPath(target);
    if (!errMsg) return `Launched: ${target}`;
    // Safe fallback WITHOUT shell interpolation (shell: false).
    return new Promise<string>((resolve) => {
      try {
        const child = spawn(target, [], { shell: false, detached: true, stdio: 'ignore', windowsHide: false });
        child.once('error', (err) => resolve(`Failed to launch "${target}": ${err.message}`));
        child.unref();
        setTimeout(() => resolve(`Launched executable: ${target}`), 150);
      } catch (err) {
        resolve(`Failed to launch "${target}": ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }

  private async executeAction(action: DesktopAction, expectedEpoch: number, forceSimulator: boolean): Promise<string> {
    if (expectedEpoch !== this.sessionEpoch) {
      return 'ABORTED: Session was stopped by user.';
    }

    const cfg = this.store.getPublicSettings();
    const summary = formatActionSummary(action);
    const activeMonitor = this.screen.getActiveMonitor(cfg.selectedDisplayIndex);
    const simulateOnly = forceSimulator || cfg.simulatorMode || !this.input.isAvailable();

    if (action.type === 'annotate') {
      const ann: OverlayAnnotation = {
        id: randomUUID(),
        shape: action.shape,
        x: action.x,
        y: action.y,
        x2: action.x2,
        y2: action.y2,
        width: action.width ?? 90,
        height: action.height ?? 70,
        label: action.label,
        textColor: action.textColor ?? cfg.overlay.textColor,
        bgColor: action.bgColor ?? cfg.overlay.backgroundColor,
        createdAt: Date.now(),
      };
      this.annotations = [...this.annotations.slice(-14), ann];
      this.pushLog('action', summary);
      this.emitSnapshot();
      return `Annotation added (id=${ann.id}).`;
    }

    if (action.type === 'clear_annotations') {
      this.clearAnnotations(action.id);
      this.pushLog('action', summary);
      return 'Annotations cleared.';
    }

    if (action.type === 'set_overlay_style') {
      this.store.updateSettings({
        overlay: {
          ...cfg.overlay,
          textColor: action.textColor ?? cfg.overlay.textColor,
          backgroundColor: action.backgroundColor ?? cfg.overlay.backgroundColor,
          accentColor: action.accentColor ?? cfg.overlay.accentColor,
        },
      });
      this.pushLog('action', summary);
      this.emitSnapshot();
      return 'Overlay theme updated.';
    }

    if (action.type === 'finish') {
      this.lastAssistantText = action.summary;
      this.status = this.session?.isRealtime ? 'listening' : 'idle';
      this.statusText = action.summary;
      this.cursor = { ...this.cursor, visible: false, clicking: false, updatedAt: Date.now() };
      this.pushLog('assistant', summary);
      this.emitSnapshot();
      return 'Finished.';
    }

    if (action.type === 'speak_text') {
      this.lastAssistantText = action.text;
      this.emitSnapshot();
      return 'Spoken.';
    }

    if (action.type === 'wait') {
      this.statusText = summary;
      this.emitSnapshot();
      await new Promise((r) => setTimeout(r, action.ms));
      return `Waited ${action.ms}ms.`;
    }

    // Hard-deny unsafe open targets regardless of approval click.
    if (action.type === 'open_app_or_url') {
      const check = isUnsafeOpenTarget(action.target);
      if (check.blocked) {
        this.pushLog('safety', `Hard-blocked unsafe target: ${action.target}`, check.reason);
        this.emitSnapshot();
        return `BLOCKED: ${check.reason}`;
      }
    }

    const activeTitle = await this.input.getActiveWindowTitle();
    if (expectedEpoch !== this.sessionEpoch) {
      return 'ABORTED: Session was stopped by user.';
    }

    const internalTools = this.store.getInternalToolConnectors();
    const assessment = assessActionSafety(action, activeTitle, cfg.safety, internalTools);
    if (assessment.requiresApproval) {
      const approved = await this.requestApproval(action, assessment);
      if (expectedEpoch !== this.sessionEpoch) return 'ABORTED: Session was stopped by user.';
      if (!approved) return 'BLOCKED: User denied this action. Ask the user how to proceed.';
    }

    if (this.status === 'paused_user' || expectedEpoch !== this.sessionEpoch) {
      return 'PAUSED: User took control or stopped the session.';
    }

    this.status = 'acting';
    this.statusText = summary;
    this.actionCount += 1;
    this.pushLog('action', `${simulateOnly ? '[SIM] ' : ''}${summary}`);

    switch (action.type) {
      case 'list_windows': {
        const wins = await this.input.listWindows();
        this.emitSnapshot();
        return JSON.stringify(wins.slice(0, 30));
      }
      case 'focus_window': {
        if (!simulateOnly) {
          const w = await this.input.focusWindow(action.query);
          this.emitSnapshot();
          return w ? `Focused "${w.title}" (${w.hwnd}).` : `Window matching "${action.query}" not found.`;
        }
        return `[SIM] Focused window matching "${action.query}".`;
      }
      case 'window_action': {
        if (!simulateOnly) await this.input.windowAction(action.query, action.action);
        this.emitSnapshot();
        return `Performed ${action.action} on "${action.query}".`;
      }
      case 'clipboard_read': {
        const text = await this.input.getClipboardText();
        this.emitSnapshot();
        return text.slice(0, 4000);
      }
      case 'clipboard_write': {
        await this.input.setClipboardText(action.text);
        this.emitSnapshot();
        return `Copied ${action.text.length} chars to clipboard.`;
      }
      case 'zoom_region': {
        const tempId = randomUUID();
        this.annotations = [
          ...this.annotations.slice(-14),
          {
            id: tempId,
            shape: 'zoom',
            x: action.x + action.width / 2,
            y: action.y + action.height / 2,
            width: action.width,
            height: action.height,
            label: 'Inspecting',
            createdAt: Date.now(),
          },
        ];
        this.emitSnapshot();
        const cropped = await this.screen.captureRegion(cfg.selectedDisplayIndex, action.x, action.y, action.width, action.height);
        setTimeout(() => this.clearAnnotations(tempId), 1400);
        if (cropped && this.session?.isRealtime) {
          this.session.sendFrame(cropped);
          return `Zoomed region captured (${cropped.width}x${cropped.height}). Sent to live stream.`;
        }
        return cropped
          ? `Zoomed region captured (${cropped.width}x${cropped.height}).`
          : 'Zoom capture unavailable in this environment.';
      }
      case 'open_app_or_url': {
        if (simulateOnly) return `[SIM] Opened "${action.target.trim()}".`;
        return this.launchSafeLocalTarget(action.target.trim());
      }
      case 'run_command': {
        if (simulateOnly) return `[SIM] Would execute (${action.shell ?? 'powershell'}): ${action.command}`;
        return this.runLocalShell(action.command, action.shell ?? 'powershell');
      }
      case 'call_connector': {
        if (simulateOnly) return `[SIM] Would invoke connector "${action.connectorName}".`;
        const conn = internalTools.find((t) => t.name.toLowerCase() === action.connectorName.toLowerCase() && t.enabled);
        if (!conn) return `Connector "${action.connectorName}" not found or disabled.`;
        const res = await invokeToolConnector(conn, action.payload);
        return `Connector "${conn.name}" HTTP ${res.status} (${res.ok ? 'OK' : 'ERR'}): ${res.body}`;
      }
      case 'move': {
        this.cursor = { x: action.x, y: action.y, visible: true, clicking: false, updatedAt: Date.now() };
        this.emitSnapshot();
        if (!simulateOnly) {
          const px = normToPixel(action.x, action.y, activeMonitor);
          await this.input.move(px.x, px.y, cfg.actionSpeed);
        }
        return `Moved cursor to (${Math.round(action.x)}, ${Math.round(action.y)}).`;
      }
      case 'click': {
        this.cursor = {
          x: action.x,
          y: action.y,
          visible: true,
          clicking: true,
          button: action.button ?? 'left',
          label: action.reason,
          updatedAt: Date.now(),
        };
        this.emitSnapshot();
        if (!simulateOnly) {
          const px = normToPixel(action.x, action.y, activeMonitor);
          await this.input.click(px.x, px.y, action.button ?? 'left', action.clicks ?? 1, cfg.actionSpeed);
        } else {
          await new Promise((r) => setTimeout(r, 240));
        }
        this.cursor = { ...this.cursor, clicking: false, updatedAt: Date.now() };
        this.emitSnapshot();
        return `Clicked (${action.button ?? 'left'}) at (${Math.round(action.x)}, ${Math.round(action.y)}).`;
      }
      case 'drag': {
        this.cursor = { x: action.x, y: action.y, visible: true, clicking: true, label: action.reason, updatedAt: Date.now() };
        this.emitSnapshot();
        if (!simulateOnly) {
          const p1 = normToPixel(action.x, action.y, activeMonitor);
          const p2 = normToPixel(action.endX, action.endY, activeMonitor);
          await this.input.drag(p1.x, p1.y, p2.x, p2.y, action.button ?? 'left', cfg.actionSpeed);
        } else {
          await new Promise((r) => setTimeout(r, 320));
        }
        this.cursor = { x: action.endX, y: action.endY, visible: true, clicking: false, updatedAt: Date.now() };
        this.emitSnapshot();
        return `Dragged to (${Math.round(action.endX)}, ${Math.round(action.endY)}).`;
      }
      case 'scroll': {
        if (typeof action.x === 'number' && typeof action.y === 'number') {
          this.cursor = { x: action.x, y: action.y, visible: true, updatedAt: Date.now() };
        }
        this.emitSnapshot();
        if (!simulateOnly) {
          const px =
            typeof action.x === 'number' && typeof action.y === 'number'
              ? normToPixel(action.x, action.y, activeMonitor)
              : undefined;
          await this.input.scroll(px?.x, px?.y, action.deltaX ?? 0, action.deltaY);
        }
        return `Scrolled deltaY=${action.deltaY}.`;
      }
      case 'type_text': {
        this.emitSnapshot();
        if (!simulateOnly) await this.input.typeText(action.text);
        return `Typed ${action.text.length} characters.`;
      }
      case 'press_keys': {
        this.emitSnapshot();
        if (!simulateOnly) await this.input.pressKeys(action.keys);
        return `Pressed ${action.keys.join('+')}.`;
      }
      case 'key_hold': {
        this.emitSnapshot();
        if (!simulateOnly) await this.input.keyHold(action.key, action.state);
        return `Key ${action.key} ${action.state}.`;
      }
    }
  }

  public async runInteractiveDemo(): Promise<void> {
    this.stop('Starting interactive demo…');
    const epoch = this.sessionEpoch;
    this.demoAbort = false;
    const lang = this.store.getPublicSettings().language;
    this.lastTranscript =
      lang === 'te'
        ? 'ఎగుమతి మెను ఎక్కడ ఉందో చూపించు, తర్వాత ఇమెయిల్ పంపే ముందు ఆగు.'
        : 'Show me where to export this file, zoom in to check details, then pause before sending it.';
    this.pushLog('user', this.lastTranscript);
    this.status = 'acting';
    this.statusText = 'Demo: Guiding on screen…';
    this.emitSnapshot();

    const step = async (ms: number) => {
      await new Promise((r) => setTimeout(r, ms));
      return !this.demoAbort && epoch === this.sessionEpoch;
    };

    if (!(await step(350))) return;
    await this.executeAction({ type: 'annotate', shape: 'circle', x: 240, y: 220, width: 140, height: 85, label: lang === 'te' ? 'ఎక్స్‌పోర్ట్ మెను' : 'Export Menu' }, epoch, true);
    if (!(await step(650))) return;
    await this.executeAction({ type: 'annotate', shape: 'arrow', x: 370, y: 310, x2: 270, y2: 250, label: lang === 'te' ? 'ఇక్కడ క్లిక్ చేయి' : 'Click here' }, epoch, true);
    if (!(await step(600))) return;
    await this.executeAction({ type: 'move', x: 245, y: 225 }, epoch, true);
    if (!(await step(500))) return;
    await this.executeAction({ type: 'annotate', shape: 'note', x: 640, y: 310, label: 'SkyDesk works with OpenAI, Gemini, Claude, or any Custom API Key.' }, epoch, true);
    if (!(await step(800))) return;
    const res = await this.executeAction({ type: 'click', x: 680, y: 680, reason: 'Send email report to team' }, epoch, true);
    if (this.demoAbort || epoch !== this.sessionEpoch) return;
    await this.executeAction({ type: 'finish', summary: `Demo complete — ${res}` }, epoch, true);
  }
}
