import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, validateBaseUrl } from '../shared/providers';
import type { AppSettings, CustomAIConnector, ProviderConfig, ProviderId, ToolConnector } from '../shared/types';

interface StoredFile {
  version: 2;
  settings: AppSettings;
  encryptedKeys: Partial<Record<ProviderId, string>>;
  encryptedConnectorKeys: Record<string, string>;
  encryptedConnectorHeaders: Record<string, string>;
  encryptedToolKeys: Record<string, string>;
  encryptedToolHeaders: Record<string, string>;
  fallbackSecrets?: Record<string, string>;
}

const PROVIDER_IDS: ProviderId[] = ['openai', 'gemini', 'anthropic', 'custom'];
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);

function assertSafeId(id: string): string {
  const clean = id.trim();
  if (!clean || FORBIDDEN_IDS.has(clean) || !/^[A-Za-z0-9_-]{1,80}$/.test(clean)) {
    throw new Error(`Invalid connector ID: ${id}`);
  }
  return clean;
}

function assertSafeHeaderName(name?: string): string {
  const clean = (name || 'Authorization').trim();
  if (!/^[A-Za-z0-9-]+$/.test(clean)) {
    throw new Error(`Invalid HTTP header name: ${clean}`);
  }
  return clean;
}

function maskKey(key?: string): string {
  if (!key) return '';
  if (key.length <= 6) return '••••••';
  return `••••${key.slice(-4)}`;
}

export class SettingsStore {
  private filePath: string;
  private data: StoredFile;

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'skydesk-config.json');
    this.data = this.load();
  }

  private emptyStore(): StoredFile {
    return {
      version: 2,
      settings: structuredClone(DEFAULT_SETTINGS),
      encryptedKeys: {},
      encryptedConnectorKeys: {},
      encryptedConnectorHeaders: {},
      encryptedToolKeys: {},
      encryptedToolHeaders: {},
    };
  }

  private load(): StoredFile {
    const empty = this.emptyStore();
    try {
      if (!fs.existsSync(this.filePath)) return empty;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<StoredFile>;
      const merged = structuredClone(DEFAULT_SETTINGS);
      if (raw.settings) {
        Object.assign(merged, {
          activeProvider: raw.settings.activeProvider ?? merged.activeProvider,
          activeConnectorId: raw.settings.activeConnectorId ?? null,
          shortcut: raw.settings.shortcut ?? merged.shortcut,
          actionSpeed: raw.settings.actionSpeed ?? merged.actionSpeed,
          keepFocusInHud: raw.settings.keepFocusInHud ?? merged.keepFocusInHud,
          customInstructions: raw.settings.customInstructions ?? merged.customInstructions,
          selectedDisplayIndex: raw.settings.selectedDisplayIndex ?? merged.selectedDisplayIndex,
          frameIntervalMs: raw.settings.frameIntervalMs ?? merged.frameIntervalMs,
          frameMaxWidth: raw.settings.frameMaxWidth ?? merged.frameMaxWidth,
          jpegQuality: raw.settings.jpegQuality ?? merged.jpegQuality,
          smartFrameDiff: raw.settings.smartFrameDiff ?? merged.smartFrameDiff,
          micMuted: raw.settings.micMuted ?? merged.micMuted,
          speakerMuted: raw.settings.speakerMuted ?? merged.speakerMuted,
          language: raw.settings.language ?? merged.language,
          uiLanguage: raw.settings.uiLanguage ?? merged.uiLanguage,
          simulatorMode: raw.settings.simulatorMode ?? merged.simulatorMode,
          overlay: { ...merged.overlay, ...raw.settings.overlay },
          safety: { ...merged.safety, ...raw.settings.safety },
          customConnectors: Array.isArray(raw.settings.customConnectors)
            ? raw.settings.customConnectors.map((c) => ({ ...c, apiKey: undefined, customHeaders: undefined }))
            : [],
          toolConnectors: Array.isArray(raw.settings.toolConnectors)
            ? raw.settings.toolConnectors.map((t) => ({ ...t, apiKey: undefined, headers: undefined }))
            : [],
        });
        for (const id of PROVIDER_IDS) {
          if (raw.settings.providers?.[id]) {
            const p = { ...merged.providers[id], ...raw.settings.providers[id] };
            delete p.apiKey;
            delete p.hasKey;
            delete p.maskedKey;
            merged.providers[id] = p;
          }
        }
      }
      return {
        version: 2,
        settings: merged,
        encryptedKeys: raw.encryptedKeys ?? {},
        encryptedConnectorKeys: raw.encryptedConnectorKeys ?? {},
        encryptedConnectorHeaders: raw.encryptedConnectorHeaders ?? {},
        encryptedToolKeys: raw.encryptedToolKeys ?? {},
        encryptedToolHeaders: raw.encryptedToolHeaders ?? {},
        fallbackSecrets: raw.fallbackSecrets,
      };
    } catch {
      // Preserve corrupted file as backup instead of silently wiping user keys.
      try {
        if (fs.existsSync(this.filePath)) {
          fs.copyFileSync(this.filePath, `${this.filePath}.bak-${Date.now()}`);
        }
      } catch {
        // ignore backup failure
      }
      return empty;
    }
  }

  private encryptSecret(bucket: Record<string, string>, slot: string, value: string, fallbackKey: string): void {
    const trimmed = value.trim();
    if (!trimmed) {
      delete bucket[slot];
      if (this.data.fallbackSecrets) delete this.data.fallbackSecrets[fallbackKey];
      return;
    }
    if (safeStorage.isEncryptionAvailable()) {
      bucket[slot] = safeStorage.encryptString(trimmed).toString('base64');
      if (this.data.fallbackSecrets) delete this.data.fallbackSecrets[fallbackKey];
    } else {
      // Clear stale ciphertext so subsequent decrypts read the newly updated fallback secret.
      delete bucket[slot];
      this.data.fallbackSecrets = this.data.fallbackSecrets ?? {};
      this.data.fallbackSecrets[fallbackKey] = trimmed;
    }
  }

  private decryptSecret(bucket: Record<string, string>, slot: string, fallbackKey: string): string {
    const enc = bucket[slot];
    if (enc && safeStorage.isEncryptionAvailable()) {
      try {
        return safeStorage.decryptString(Buffer.from(enc, 'base64'));
      } catch {
        return '';
      }
    }
    return this.data.fallbackSecrets?.[fallbackKey] ?? '';
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const clean = structuredClone(this.data.settings);
    for (const id of PROVIDER_IDS) {
      delete clean.providers[id].apiKey;
      delete clean.providers[id].hasKey;
      delete clean.providers[id].maskedKey;
    }
    clean.customConnectors = clean.customConnectors.map((c) => ({
      ...c,
      apiKey: undefined,
      hasKey: undefined,
      maskedKey: undefined,
      customHeaders: undefined,
      hasCustomHeaders: undefined,
    }));
    clean.toolConnectors = clean.toolConnectors.map((t) => ({
      ...t,
      apiKey: undefined,
      hasKey: undefined,
      maskedKey: undefined,
      headers: undefined,
    }));
    // Atomic write-then-rename avoids truncated config files on crash/power loss.
    const tmpPath = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify({ ...this.data, settings: clean }, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
  }

  public getApiKey(id: ProviderId): string {
    return this.decryptSecret(this.data.encryptedKeys as Record<string, string>, id, `provider:${id}`);
  }

  public setApiKey(id: ProviderId, key: string): void {
    this.encryptSecret(this.data.encryptedKeys as Record<string, string>, id, key, `provider:${id}`);
    this.persist();
  }

  public getInternalConnector(id: string): CustomAIConnector | null {
    const found = this.data.settings.customConnectors.find((c) => c.id === id);
    if (!found) return null;
    const rawHeaders = this.decryptSecret(this.data.encryptedConnectorHeaders, id, `conn_hdr:${id}`);
    let customHeaders: Record<string, string> | undefined;
    if (rawHeaders) {
      try {
        customHeaders = JSON.parse(rawHeaders) as Record<string, string>;
      } catch {
        customHeaders = undefined;
      }
    }
    return {
      ...found,
      apiKey: this.decryptSecret(this.data.encryptedConnectorKeys, id, `conn:${id}`),
      customHeaders,
    };
  }

  public getInternalToolConnectors(): ToolConnector[] {
    return this.data.settings.toolConnectors.map((t) => {
      const rawHeaders = this.decryptSecret(this.data.encryptedToolHeaders, t.id, `tool_hdr:${t.id}`);
      let headers: Record<string, string> | undefined;
      if (rawHeaders) {
        try {
          headers = JSON.parse(rawHeaders) as Record<string, string>;
        } catch {
          headers = undefined;
        }
      }
      return {
        ...t,
        apiKey: this.decryptSecret(this.data.encryptedToolKeys, t.id, `tool:${t.id}`),
        headers,
      };
    });
  }

  public getPublicSettings(): AppSettings {
    const out = structuredClone(this.data.settings);
    for (const id of PROVIDER_IDS) {
      const raw = this.getApiKey(id);
      out.providers[id] = { ...out.providers[id], apiKey: undefined, hasKey: Boolean(raw), maskedKey: maskKey(raw) };
    }
    out.customConnectors = out.customConnectors.map((c) => {
      const raw = this.decryptSecret(this.data.encryptedConnectorKeys, c.id, `conn:${c.id}`);
      const hdr = this.decryptSecret(this.data.encryptedConnectorHeaders, c.id, `conn_hdr:${c.id}`);
      return {
        ...c,
        apiKey: undefined,
        hasKey: Boolean(raw),
        maskedKey: maskKey(raw),
        customHeaders: undefined,
        hasCustomHeaders: Boolean(hdr),
      };
    });
    out.toolConnectors = out.toolConnectors.map((t) => {
      const raw = this.decryptSecret(this.data.encryptedToolKeys, t.id, `tool:${t.id}`);
      return { ...t, apiKey: undefined, hasKey: Boolean(raw), maskedKey: maskKey(raw), headers: undefined };
    });
    return out;
  }

  public getInternalSettings(): AppSettings {
    const out = structuredClone(this.data.settings);
    for (const id of PROVIDER_IDS) out.providers[id].apiKey = this.getApiKey(id);
    out.customConnectors = out.customConnectors.map((c) => this.getInternalConnector(c.id) ?? c);
    out.toolConnectors = this.getInternalToolConnectors();
    return out;
  }

  public getProviderConfig(id: ProviderId): ProviderConfig {
    return { ...this.data.settings.providers[id], apiKey: this.getApiKey(id) };
  }

  public upsertCustomConnector(incoming: CustomAIConnector): AppSettings {
    const id = assertSafeId(incoming.id);
    const checked = validateBaseUrl(incoming.baseUrl, true, false);
    if (!checked.ok || !checked.normalized) throw new Error(`Connector URL invalid: ${checked.error}`);
    const authHeaderName = assertSafeHeaderName(incoming.authHeaderName);

    if (typeof incoming.apiKey === 'string') {
      this.encryptSecret(this.data.encryptedConnectorKeys, id, incoming.apiKey, `conn:${id}`);
    }
    if (incoming.customHeaders !== undefined) {
      const serialized = Object.keys(incoming.customHeaders).length ? JSON.stringify(incoming.customHeaders) : '';
      this.encryptSecret(this.data.encryptedConnectorHeaders, id, serialized, `conn_hdr:${id}`);
    }
    const clean: CustomAIConnector = {
      id,
      name: incoming.name.trim() || 'Custom AI',
      protocol: incoming.protocol,
      baseUrl: checked.normalized,
      model: incoming.model.trim(),
      authHeaderName,
      voice: incoming.voice?.trim() || undefined,
      createdAt: incoming.createdAt || Date.now(),
    };
    const idx = this.data.settings.customConnectors.findIndex((c) => c.id === clean.id);
    if (idx >= 0) this.data.settings.customConnectors[idx] = clean;
    else this.data.settings.customConnectors.push(clean);
    this.persist();
    return this.getPublicSettings();
  }

  public deleteCustomConnector(id: string): AppSettings {
    this.data.settings.customConnectors = this.data.settings.customConnectors.filter((c) => c.id !== id);
    delete this.data.encryptedConnectorKeys[id];
    delete this.data.encryptedConnectorHeaders[id];
    if (this.data.fallbackSecrets) {
      delete this.data.fallbackSecrets[`conn:${id}`];
      delete this.data.fallbackSecrets[`conn_hdr:${id}`];
    }
    if (this.data.settings.activeConnectorId === id) this.data.settings.activeConnectorId = null;
    this.persist();
    return this.getPublicSettings();
  }

  public upsertToolConnector(incoming: ToolConnector): AppSettings {
    const id = assertSafeId(incoming.id);
    const checked = validateBaseUrl(incoming.url, true, true);
    if (!checked.ok || !checked.normalized) throw new Error(`Tool Connector URL invalid: ${checked.error}`);
    const safeName = incoming.name.trim().replace(/[^A-Za-z0-9_-]/g, '_');
    if (!safeName) throw new Error('Connector name is required');
    const authHeaderName = assertSafeHeaderName(incoming.authHeaderName);

    if (typeof incoming.apiKey === 'string') {
      this.encryptSecret(this.data.encryptedToolKeys, id, incoming.apiKey, `tool:${id}`);
    }
    if (incoming.headers !== undefined) {
      const serialized = Object.keys(incoming.headers).length ? JSON.stringify(incoming.headers) : '';
      this.encryptSecret(this.data.encryptedToolHeaders, id, serialized, `tool_hdr:${id}`);
    }
    const clean: ToolConnector = {
      id,
      name: safeName,
      description: incoming.description.trim(),
      method: incoming.method,
      url: checked.normalized,
      authHeaderName,
      bodyTemplate: incoming.bodyTemplate,
      requiresApproval: Boolean(incoming.requiresApproval),
      enabled: incoming.enabled !== false,
    };
    const idx = this.data.settings.toolConnectors.findIndex((t) => t.id === clean.id);
    if (idx >= 0) this.data.settings.toolConnectors[idx] = clean;
    else this.data.settings.toolConnectors.push(clean);
    this.persist();
    return this.getPublicSettings();
  }

  public deleteToolConnector(id: string): AppSettings {
    this.data.settings.toolConnectors = this.data.settings.toolConnectors.filter((t) => t.id !== id);
    delete this.data.encryptedToolKeys[id];
    delete this.data.encryptedToolHeaders[id];
    if (this.data.fallbackSecrets) {
      delete this.data.fallbackSecrets[`tool:${id}`];
      delete this.data.fallbackSecrets[`tool_hdr:${id}`];
    }
    this.persist();
    return this.getPublicSettings();
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    // Validate ALL provider URLs before mutating or saving any API keys.
    if (patch.providers) {
      for (const id of PROVIDER_IDS) {
        const incoming = patch.providers[id];
        if (!incoming) continue;
        const candidateUrl = incoming.baseUrl ?? this.data.settings.providers[id].baseUrl;
        const checked = validateBaseUrl(candidateUrl, id === 'custom', false);
        if (!checked.ok) throw new Error(`${id} Base URL invalid: ${checked.error}`);
        if (incoming.whisperBaseUrl) {
          const wCheck = validateBaseUrl(incoming.whisperBaseUrl, true, false);
          if (!wCheck.ok) throw new Error(`${id} Whisper URL invalid: ${wCheck.error}`);
        }
      }
      for (const id of PROVIDER_IDS) {
        const incoming = patch.providers[id];
        if (!incoming) continue;
        if (typeof incoming.apiKey === 'string') this.setApiKey(id, incoming.apiKey);
        const candidateUrl = incoming.baseUrl ?? this.data.settings.providers[id].baseUrl;
        const checked = validateBaseUrl(candidateUrl, id === 'custom', false);
        this.data.settings.providers[id] = {
          ...this.data.settings.providers[id],
          ...incoming,
          baseUrl: checked.normalized!,
          apiKey: undefined,
          hasKey: undefined,
          maskedKey: undefined,
        };
      }
    }
    if (patch.activeProvider !== undefined) this.data.settings.activeProvider = patch.activeProvider;
    if (patch.activeConnectorId !== undefined) this.data.settings.activeConnectorId = patch.activeConnectorId;
    if (typeof patch.shortcut === 'string') this.data.settings.shortcut = patch.shortcut;
    if (patch.actionSpeed) this.data.settings.actionSpeed = patch.actionSpeed;
    if (typeof patch.keepFocusInHud === 'boolean') this.data.settings.keepFocusInHud = patch.keepFocusInHud;
    if (typeof patch.customInstructions === 'string') this.data.settings.customInstructions = patch.customInstructions;
    if (typeof patch.selectedDisplayIndex === 'number') this.data.settings.selectedDisplayIndex = patch.selectedDisplayIndex;
    if (typeof patch.frameIntervalMs === 'number') this.data.settings.frameIntervalMs = Math.max(300, Math.min(5000, Math.round(patch.frameIntervalMs)));
    if (typeof patch.frameMaxWidth === 'number') this.data.settings.frameMaxWidth = Math.max(640, Math.min(1920, Math.round(patch.frameMaxWidth)));
    if (typeof patch.jpegQuality === 'number') this.data.settings.jpegQuality = Math.max(35, Math.min(92, Math.round(patch.jpegQuality)));
    if (typeof patch.smartFrameDiff === 'boolean') this.data.settings.smartFrameDiff = patch.smartFrameDiff;
    if (typeof patch.micMuted === 'boolean') this.data.settings.micMuted = patch.micMuted;
    if (typeof patch.speakerMuted === 'boolean') this.data.settings.speakerMuted = patch.speakerMuted;
    if (typeof patch.language === 'string') this.data.settings.language = patch.language;
    if (typeof patch.uiLanguage === 'string') this.data.settings.uiLanguage = patch.uiLanguage;
    if (typeof patch.simulatorMode === 'boolean') this.data.settings.simulatorMode = patch.simulatorMode;
    if (patch.overlay) this.data.settings.overlay = { ...this.data.settings.overlay, ...patch.overlay };
    if (patch.safety) {
      const autoDeny =
        typeof patch.safety.approvalAutoDenySeconds === 'number'
          ? Math.max(0, Math.min(300, Math.round(patch.safety.approvalAutoDenySeconds)))
          : this.data.settings.safety.approvalAutoDenySeconds;
      this.data.settings.safety = { ...this.data.settings.safety, ...patch.safety, approvalAutoDenySeconds: autoDeny };
    }
    this.persist();
    return this.getPublicSettings();
  }

  public isEncryptionAvailable(): boolean {
    return safeStorage.isEncryptionAvailable();
  }
}
