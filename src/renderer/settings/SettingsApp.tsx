import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Cpu,
  Eye,
  Globe,
  KeyRound,
  Lock,
  Palette,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
  Webhook,
} from 'lucide-react';
import { getLanguageOption, getUIStrings, SUPPORTED_LANGUAGES } from '../../shared/i18n';
import { CUSTOM_CONNECTOR_TEMPLATES, PROVIDER_PRESETS } from '../../shared/providers';
import type {
  ActionSpeed,
  AgentSnapshot,
  AppSettings,
  ConnectionTestResult,
  ConnectorProtocol,
  CustomAIConnector,
  DiscoveredModel,
  ProviderId,
  ToolConnector,
} from '../../shared/types';

type Tab = 'providers' | 'connectors' | 'controls' | 'overlay' | 'safety' | 'activity';

const PROVIDER_ORDER: ProviderId[] = ['openai', 'gemini', 'anthropic', 'custom'];

function genId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function SettingsApp() {
  const [tab, setTab] = useState<Tab>('providers');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [encAvailable, setEncAvailable] = useState(true);
  const [snap, setSnap] = useState<AgentSnapshot | null>(null);
  const [keyDrafts, setKeyDrafts] = useState<Partial<Record<ProviderId, string>>>({});
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModel[]>([]);
  const [busy, setBusy] = useState(false);
  const [savedToast, setSavedToast] = useState('');

  // Custom AI Connector editor state
  const [connDraft, setConnDraft] = useState<{
    id: string;
    name: string;
    protocol: ConnectorProtocol;
    baseUrl: string;
    model: string;
    apiKey: string;
    authHeaderName: string;
    customHeadersJson: string;
    voice: string;
  }>({
    id: '',
    name: '',
    protocol: 'openai-chat',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-6.2-sol',
    apiKey: '',
    authHeaderName: 'Authorization',
    customHeadersJson: '',
    voice: '',
  });
  const [connStatus, setConnStatus] = useState<ConnectionTestResult | null>(null);

  // External HTTP / Webhook Tool Connector editor state
  const [toolDraft, setToolDraft] = useState<{
    id: string;
    name: string;
    description: string;
    method: ToolConnector['method'];
    url: string;
    apiKey: string;
    authHeaderName: string;
    bodyTemplate: string;
    requiresApproval: boolean;
  }>({
    id: '',
    name: '',
    description: '',
    method: 'POST',
    url: '',
    apiKey: '',
    authHeaderName: 'Authorization',
    bodyTemplate: '',
    requiresApproval: true,
  });
  const [toolTestMsg, setToolTestMsg] = useState('');

  useEffect(() => {
    void window.skydesk.getSettings().then(({ settings: s, encryptionAvailable }) => {
      setSettings(s);
      setEncAvailable(encryptionAvailable);
    });
    void window.skydesk.getSnapshot().then(setSnap);
    return window.skydesk.onSnapshot(setSnap);
  }, []);

  useEffect(() => {
    if (!settings) return;
    document.documentElement.dir = getLanguageOption(settings.uiLanguage).dir;
  }, [settings?.uiLanguage]);

  const flashSaved = (msg = 'Saved locally') => {
    setSavedToast(msg);
    setTimeout(() => setSavedToast(''), 2200);
  };

  const patch = async (partial: Partial<AppSettings>, toastMsg?: string) => {
    const updated = await window.skydesk.updateSettings(partial);
    setSettings(updated);
    if (toastMsg) flashSaved(toastMsg);
  };

  if (!settings || !snap) {
    return (
      <div style={{ padding: 40, color: 'var(--text-secondary)', fontSize: 14 }}>
        Loading SkyDesk settings…
      </div>
    );
  }

  const strings = getUIStrings(settings.uiLanguage);
  const activeId = settings.activeProvider;
  const preset = PROVIDER_PRESETS[activeId];
  const cfg = settings.providers[activeId];

  const updateActiveProvider = async (changes: Partial<typeof cfg>, toastMsg?: string) => {
    await patch(
      {
        providers: {
          ...settings.providers,
          [activeId]: { ...cfg, ...changes },
        },
      },
      toastMsg
    );
  };

  const saveApiKey = async () => {
    const draft = (keyDrafts[activeId] ?? '').trim();
    if (!draft) return;
    await updateActiveProvider({ apiKey: draft }, `${preset.name} API key encrypted & saved`);
    setKeyDrafts((prev) => ({ ...prev, [activeId]: '' }));
  };

  const clearApiKey = async () => {
    await updateActiveProvider({ apiKey: '' }, `${preset.name} API key removed`);
  };

  const runTest = async () => {
    setBusy(true);
    setTestResult(null);
    try {
      const res = await window.skydesk.testProvider(activeId, {
        baseUrl: cfg.baseUrl,
        model: cfg.model,
        apiKey: keyDrafts[activeId]?.trim() || undefined,
      });
      setTestResult(res);
    } finally {
      setBusy(false);
    }
  };

  const fetchModels = async () => {
    setBusy(true);
    setTestResult(null);
    try {
      const models = await window.skydesk.listProviderModels(activeId, {
        baseUrl: cfg.baseUrl,
        apiKey: keyDrafts[activeId]?.trim() || undefined,
      });
      setDiscoveredModels(models);
      setTestResult({ ok: true, latencyMs: 0, message: `Loaded ${models.length} live models from ${preset.name}` });
    } catch (err) {
      setTestResult({ ok: false, latencyMs: 0, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const parseCustomHeaders = (): Record<string, string> | undefined => {
    const raw = connDraft.customHeadersJson.trim();
    if (!raw) return undefined;
    return JSON.parse(raw) as Record<string, string>;
  };

  const saveCustomConnector = async () => {
    setConnStatus(null);
    try {
      const customHeaders = parseCustomHeaders();
      const id = connDraft.id || genId('conn');
      const payload: CustomAIConnector = {
        id,
        name: connDraft.name || 'Custom API',
        protocol: connDraft.protocol,
        baseUrl: connDraft.baseUrl,
        model: connDraft.model,
        apiKey: connDraft.apiKey.trim() || undefined,
        authHeaderName: connDraft.authHeaderName || 'Authorization',
        customHeaders,
        voice: connDraft.voice || undefined,
        createdAt: Date.now(),
      };
      const updated = await window.skydesk.upsertCustomConnector(payload);
      setSettings(updated);
      setConnDraft((d) => ({ ...d, id: '', name: '', apiKey: '', customHeadersJson: '' }));
      flashSaved(`Connector "${payload.name}" saved`);
    } catch (err) {
      setConnStatus({ ok: false, latencyMs: 0, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const testDraftConnector = async () => {
    setBusy(true);
    setConnStatus(null);
    try {
      const customHeaders = parseCustomHeaders();
      const res = await window.skydesk.testCustomConnector({
        id: connDraft.id || 'temp_test',
        name: connDraft.name || 'Custom API',
        protocol: connDraft.protocol,
        baseUrl: connDraft.baseUrl,
        model: connDraft.model,
        apiKey: connDraft.apiKey.trim() || undefined,
        authHeaderName: connDraft.authHeaderName || 'Authorization',
        customHeaders,
        createdAt: Date.now(),
      });
      setConnStatus(res);
    } catch (err) {
      setConnStatus({ ok: false, latencyMs: 0, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const saveToolConnector = async () => {
    setToolTestMsg('');
    try {
      const id = toolDraft.id || genId('tool');
      const payload: ToolConnector = {
        id,
        name: toolDraft.name,
        description: toolDraft.description,
        method: toolDraft.method,
        url: toolDraft.url,
        apiKey: toolDraft.apiKey.trim() || undefined,
        authHeaderName: toolDraft.authHeaderName || 'Authorization',
        bodyTemplate: toolDraft.bodyTemplate || undefined,
        requiresApproval: toolDraft.requiresApproval,
        enabled: true,
      };
      const updated = await window.skydesk.upsertToolConnector(payload);
      setSettings(updated);
      setToolDraft({
        id: '',
        name: '',
        description: '',
        method: 'POST',
        url: '',
        apiKey: '',
        authHeaderName: 'Authorization',
        bodyTemplate: '',
        requiresApproval: true,
      });
      flashSaved(`Tool connector "${payload.name}" saved`);
    } catch (err) {
      setToolTestMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="settings-layout">
      <aside className="settings-sidebar">
        <div className="settings-brand">
          <div className="settings-logo">
            <Sparkles size={16} />
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15, letterSpacing: '-0.02em' }}>SkyDesk</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>BYOK Desktop Control</div>
          </div>
        </div>

        <button className={`settings-nav-btn ${tab === 'providers' ? 'active' : ''}`} onClick={() => setTab('providers')}>
          <KeyRound size={16} /> {strings.navProviders}
        </button>
        <button className={`settings-nav-btn ${tab === 'connectors' ? 'active' : ''}`} onClick={() => setTab('connectors')}>
          <Plug size={16} /> {strings.navConnectors}
        </button>
        <button className={`settings-nav-btn ${tab === 'controls' ? 'active' : ''}`} onClick={() => setTab('controls')}>
          <Sliders size={16} /> {strings.navControls}
        </button>
        <button className={`settings-nav-btn ${tab === 'overlay' ? 'active' : ''}`} onClick={() => setTab('overlay')}>
          <Palette size={16} /> {strings.navOverlay}
        </button>
        <button className={`settings-nav-btn ${tab === 'safety' ? 'active' : ''}`} onClick={() => setTab('safety')}>
          <Shield size={16} /> {strings.navSafety}
        </button>
        <button className={`settings-nav-btn ${tab === 'activity' ? 'active' : ''}`} onClick={() => setTab('activity')}>
          <Activity size={16} /> {strings.navActivity}
        </button>

        <div className="settings-sidebar-footer">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-primary)', fontWeight: 600 }}>
            <Cpu size={13} /> {snap.nativeArch}
          </div>
          <div>
            Native Win32:{' '}
            <span style={{ color: snap.nativeBridgeAvailable ? '#6ee7b7' : '#fcd34d' }}>
              {snap.nativeBridgeAvailable ? 'Active' : 'Simulator mode'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <Globe size={11} /> {getLanguageOption(settings.language).nativeName}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <Lock size={11} /> {encAvailable ? 'DPAPI / Keychain On' : 'Dev Plain Store'}
          </div>
        </div>
      </aside>

      <main className="settings-main">
        {savedToast && (
          <div
            className="status-banner ok"
            style={{ position: 'fixed', top: 18, insetInlineEnd: 24, zIndex: 50, boxShadow: 'var(--shadow-float)' }}
          >
            <CheckCircle2 size={15} /> {savedToast}
          </div>
        )}

        {tab === 'providers' && (
          <>
            <div className="settings-header">
              <div>
                <h1>{strings.titleProviders}</h1>
                <p>No backend server. Connect your own API key directly — or add any other provider in Custom Connectors.</p>
              </div>
              <button className="btn btn-secondary" onClick={() => void window.skydesk.runDemo()}>
                <Play size={14} /> {strings.runDemo}
              </button>
            </div>

            <div className="provider-grid">
              {PROVIDER_ORDER.map((id) => {
                const p = PROVIDER_PRESETS[id];
                const pc = settings.providers[id];
                const selected = id === activeId && !settings.activeConnectorId;
                return (
                  <button
                    key={id}
                    className={`provider-card ${selected ? 'selected' : ''}`}
                    onClick={() => {
                      setTestResult(null);
                      setDiscoveredModels([]);
                      void patch({ activeProvider: id, activeConnectorId: null }, `Switched to ${p.name}`);
                    }}
                  >
                    <div className="provider-card-top">
                      <strong style={{ fontSize: 14.5 }}>{p.name}</strong>
                      <div style={{ display: 'flex', gap: 5 }}>
                        {p.supportsRealtimeVoice && <span className="badge sky">Realtime Voice</span>}
                        <span className={`badge ${pc.hasKey ? 'ok' : 'neutral'}`}>
                          {pc.hasKey ? 'Key saved' : id === 'custom' ? 'Local / Optional' : 'Needs key'}
                        </span>
                      </div>
                    </div>
                    <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>{p.tagline}</span>
                  </button>
                );
              })}
            </div>

            <section className="card">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <h2>Configure {preset.name}</h2>
                <a
                  href={preset.apiKeyHelpUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{ fontSize: 12, color: 'var(--accent)', textDecoration: 'none' }}
                >
                  Get API Key ↗
                </a>
              </div>

              <div className="field">
                <label>
                  <span>API Key</span>
                  {cfg.hasKey && <span className="mono" style={{ color: '#6ee7b7' }}>Saved: {cfg.maskedKey}</span>}
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="input mono"
                    type="password"
                    value={keyDrafts[activeId] ?? ''}
                    onChange={(e) => setKeyDrafts((prev) => ({ ...prev, [activeId]: e.target.value }))}
                    placeholder={cfg.hasKey ? 'Paste a new key to replace saved key' : preset.apiKeyPlaceholder}
                  />
                  <button className="btn btn-primary" disabled={!(keyDrafts[activeId] ?? '').trim()} onClick={() => void saveApiKey()}>
                    {strings.saveKey}
                  </button>
                  {cfg.hasKey && (
                    <button className="btn btn-danger" onClick={() => void clearApiKey()} title="Remove saved key">
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label>API Base URL</label>
                  <input className="input mono" value={cfg.baseUrl} onChange={(e) => void updateActiveProvider({ baseUrl: e.target.value })} />
                </div>
                <div className="field">
                  <label>Interaction Mode</label>
                  <select
                    className="select"
                    value={cfg.transportMode}
                    onChange={(e) =>
                      void updateActiveProvider({ transportMode: e.target.value as 'realtime' | 'turn-based' }, 'Mode updated')
                    }
                  >
                    {preset.supportsRealtimeVoice && <option value="realtime">Realtime Voice + Live Video (WebSocket)</option>}
                    <option value="turn-based">Vision + Tools Loop (Turn-based)</option>
                  </select>
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label>Model ID (editable for future releases)</label>
                  <input
                    className="input mono"
                    value={cfg.model}
                    onChange={(e) => void updateActiveProvider({ model: e.target.value })}
                    placeholder={preset.recommendedVisionModel}
                  />
                </div>
                <div className="field">
                  <label>Voice (Realtime models)</label>
                  <input
                    className="input"
                    value={cfg.voice ?? ''}
                    disabled={!preset.supportsRealtimeVoice}
                    onChange={(e) => void updateActiveProvider({ voice: e.target.value })}
                    placeholder={activeId === 'gemini' ? 'Aoede / Puck / Charon' : 'alloy / echo / shimmer'}
                  />
                </div>
              </div>

              <div className="field">
                <label>Recommended presets</label>
                <div className="model-chips">
                  {preset.models.map((m) => (
                    <button
                      key={m.id}
                      className={`model-chip ${cfg.model === m.id ? 'active' : ''}`}
                      onClick={() => void updateActiveProvider({ model: m.id, transportMode: m.mode }, `Selected ${m.label}`)}
                      title={m.note}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {discoveredModels.length > 0 && (
                <div className="field">
                  <label>Live models from account ({discoveredModels.length})</label>
                  <select
                    className="select mono"
                    value={cfg.model}
                    onChange={(e) => void updateActiveProvider({ model: e.target.value }, 'Model updated')}
                  >
                    {discoveredModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <button className="btn btn-secondary" disabled={busy} onClick={() => void runTest()}>
                  <CheckCircle2 size={14} /> {busy ? 'Testing…' : strings.testConnection}
                </button>
                <button className="btn btn-secondary" disabled={busy} onClick={() => void fetchModels()}>
                  <RefreshCw size={14} /> {strings.fetchModels}
                </button>
              </div>

              {testResult && (
                <div className={`status-banner ${testResult.ok ? 'ok' : 'err'}`}>
                  {testResult.ok ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
                  <span>
                    {testResult.message}
                    {testResult.latencyMs > 0 ? ` (${testResult.latencyMs}ms)` : ''}
                  </span>
                </div>
              )}
            </section>
          </>
        )}

        {tab === 'connectors' && (
          <>
            <div className="settings-header">
              <div>
                <h1>{strings.titleConnectors}</h1>
                <p>Plug in ANY AI API key (OpenRouter, Groq, xAI, DeepSeek, Azure, Ollama, gateways) AND external REST/Webhook tools.</p>
              </div>
            </div>

            <section className="card">
              <h2>1-Click AI Connector Templates</h2>
              <div className="model-chips">
                {CUSTOM_CONNECTOR_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    className="model-chip"
                    onClick={() => {
                      setConnStatus(null);
                      setConnDraft({
                        id: '',
                        name: tpl.name,
                        protocol: tpl.protocol,
                        baseUrl: tpl.baseUrl,
                        model: tpl.model,
                        apiKey: '',
                        authHeaderName: tpl.authHeaderName || 'Authorization',
                        customHeadersJson: '',
                        voice: '',
                      });
                    }}
                    title={tpl.note}
                  >
                    + {tpl.name}
                  </button>
                ))}
              </div>

              <div className="field-row">
                <div className="field">
                  <label>Connector Name</label>
                  <input
                    className="input"
                    value={connDraft.name}
                    onChange={(e) => setConnDraft((d) => ({ ...d, name: e.target.value }))}
                    placeholder="My OpenRouter / Company AI Gateway"
                  />
                </div>
                <div className="field">
                  <label>Protocol Format</label>
                  <select
                    className="select"
                    value={connDraft.protocol}
                    onChange={(e) => setConnDraft((d) => ({ ...d, protocol: e.target.value as ConnectorProtocol }))}
                  >
                    <option value="openai-chat">OpenAI Chat Completions (Compatible)</option>
                    <option value="openai-realtime">OpenAI Realtime Voice WebSocket</option>
                    <option value="gemini-generate">Google Gemini generateContent</option>
                    <option value="gemini-live">Google Gemini Live WebSocket</option>
                    <option value="anthropic-messages">Anthropic Messages API</option>
                  </select>
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label>Base URL (HTTPS or localhost HTTP)</label>
                  <input
                    className="input mono"
                    value={connDraft.baseUrl}
                    onChange={(e) => setConnDraft((d) => ({ ...d, baseUrl: e.target.value }))}
                    placeholder="https://openrouter.ai/api/v1"
                  />
                </div>
                <div className="field">
                  <label>Model ID</label>
                  <input
                    className="input mono"
                    value={connDraft.model}
                    onChange={(e) => setConnDraft((d) => ({ ...d, model: e.target.value }))}
                    placeholder="openai/gpt-6.2-sol"
                  />
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label>API Key (Encrypted locally with DPAPI)</label>
                  <input
                    className="input mono"
                    type="password"
                    value={connDraft.apiKey}
                    onChange={(e) => setConnDraft((d) => ({ ...d, apiKey: e.target.value }))}
                    placeholder="sk-..."
                  />
                </div>
                <div className="field">
                  <label>Auth Header Name</label>
                  <input
                    className="input mono"
                    value={connDraft.authHeaderName}
                    onChange={(e) => setConnDraft((d) => ({ ...d, authHeaderName: e.target.value }))}
                    placeholder="Authorization (or api-key / x-api-key)"
                  />
                </div>
              </div>

              <div className="field">
                <label>Custom Headers JSON (optional, encrypted)</label>
                <input
                  className="input mono"
                  value={connDraft.customHeadersJson}
                  onChange={(e) => setConnDraft((d) => ({ ...d, customHeadersJson: e.target.value }))}
                  placeholder='{"HTTP-Referer": "https://skydesk.local", "X-Title": "SkyDesk"}'
                />
              </div>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button className="btn btn-primary" disabled={!connDraft.name || !connDraft.baseUrl || !connDraft.model} onClick={() => void saveCustomConnector()}>
                  <Plus size={14} /> Save AI Connector
                </button>
                <button className="btn btn-secondary" disabled={busy || !connDraft.baseUrl} onClick={() => void testDraftConnector()}>
                  <CheckCircle2 size={14} /> {strings.testConnection}
                </button>
              </div>

              {connStatus && (
                <div className={`status-banner ${connStatus.ok ? 'ok' : 'err'}`}>
                  {connStatus.ok ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
                  <span>{connStatus.message}</span>
                </div>
              )}

              {settings.customConnectors.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
                  {settings.customConnectors.map((c) => {
                    const isActive = settings.activeConnectorId === c.id;
                    return (
                      <div
                        key={c.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          padding: '10px 12px',
                          borderRadius: 10,
                          background: isActive ? 'rgba(56,189,248,0.09)' : 'rgba(255,255,255,0.03)',
                          border: `1px solid ${isActive ? 'var(--accent)' : 'var(--border-hairline)'}`,
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                            {c.name}{' '}
                            <span className="badge neutral mono" style={{ marginLeft: 6 }}>
                              {c.protocol}
                            </span>
                          </div>
                          <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                            {c.model} · {c.baseUrl} · {c.hasKey ? c.maskedKey : 'no key'}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            className={`btn ${isActive ? 'btn-primary' : 'btn-secondary'}`}
                            onClick={() => void patch({ activeConnectorId: c.id }, `Activated ${c.name}`)}
                          >
                            {isActive ? 'Active' : 'Use'}
                          </button>
                          <button
                            className="btn btn-danger"
                            onClick={async () => {
                              const next = await window.skydesk.deleteCustomConnector(c.id);
                              setSettings(next);
                              flashSaved('Connector deleted');
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="card">
              <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Webhook size={16} /> External Tool &amp; Webhook Connectors
              </h2>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                Connect Slack, Notion, Zapier, n8n, Home Assistant, or any REST API so the AI can call them directly alongside desktop clicks.
              </p>

              <div className="field-row">
                <div className="field">
                  <label>Tool Name (no spaces)</label>
                  <input
                    className="input mono"
                    value={toolDraft.name}
                    onChange={(e) => setToolDraft((t) => ({ ...t, name: e.target.value }))}
                    placeholder="slack_notify"
                  />
                </div>
                <div className="field">
                  <label>HTTP Method</label>
                  <select
                    className="select mono"
                    value={toolDraft.method}
                    onChange={(e) => setToolDraft((t) => ({ ...t, method: e.target.value as ToolConnector['method'] }))}
                  >
                    <option value="POST">POST</option>
                    <option value="GET">GET</option>
                    <option value="PUT">PUT</option>
                    <option value="PATCH">PATCH</option>
                    <option value="DELETE">DELETE</option>
                  </select>
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label>Endpoint URL</label>
                  <input
                    className="input mono"
                    value={toolDraft.url}
                    onChange={(e) => setToolDraft((t) => ({ ...t, url: e.target.value }))}
                    placeholder="https://hooks.slack.com/services/..."
                  />
                </div>
                <div className="field">
                  <label>Bearer / API Key (optional, encrypted)</label>
                  <input
                    className="input mono"
                    type="password"
                    value={toolDraft.apiKey}
                    onChange={(e) => setToolDraft((t) => ({ ...t, apiKey: e.target.value }))}
                    placeholder="xoxb-..."
                  />
                </div>
              </div>

              <div className="field">
                <label>Description (helps the AI know when to call it)</label>
                <input
                  className="input"
                  value={toolDraft.description}
                  onChange={(e) => setToolDraft((t) => ({ ...t, description: e.target.value }))}
                  placeholder="Send a notification message to my team Slack channel"
                />
              </div>

              <div className="toggle-row">
                <div>
                  <div className="toggle-title">Require human approval before calling</div>
                  <div className="toggle-desc">Recommended for webhooks that post messages or modify external data.</div>
                </div>
                <input
                  type="checkbox"
                  checked={toolDraft.requiresApproval}
                  onChange={(e) => setToolDraft((t) => ({ ...t, requiresApproval: e.target.checked }))}
                />
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button className="btn btn-primary" disabled={!toolDraft.name || !toolDraft.url} onClick={() => void saveToolConnector()}>
                  <Plus size={14} /> Add Tool Connector
                </button>
              </div>
              {toolTestMsg && <div className="status-banner err">{toolTestMsg}</div>}

              {settings.toolConnectors.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {settings.toolConnectors.map((t) => (
                    <div
                      key={t.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: 'rgba(255,255,255,0.03)',
                        border: '1px solid var(--border-hairline)',
                      }}
                    >
                      <div>
                        <div className="mono" style={{ fontWeight: 600, fontSize: 13 }}>
                          {t.method} · {t.name}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{t.description || t.url}</div>
                      </div>
                      <button
                        className="btn btn-danger"
                        onClick={async () => {
                          const next = await window.skydesk.deleteToolConnector(t.id);
                          setSettings(next);
                          flashSaved('Tool removed');
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {tab === 'controls' && (
          <>
            <div className="settings-header">
              <div>
                <h1>{strings.titleControls}</h1>
                <p>Tune speed, multi-monitor capture, smart frame-diff, and support 40 languages worldwide (including RTL).</p>
              </div>
            </div>

            <section className="card">
              <div className="field-row">
                <div className="field">
                  <label>AI Voice &amp; Response Language (40 World Languages)</label>
                  <select
                    className="select"
                    value={settings.language}
                    onChange={(e) => void patch({ language: e.target.value }, 'AI language updated')}
                  >
                    {SUPPORTED_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name} ({l.nativeName}) {l.dir === 'rtl' ? '· RTL' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>App Interface (UI) Language</label>
                  <select
                    className="select"
                    value={settings.uiLanguage}
                    onChange={(e) => void patch({ uiLanguage: e.target.value }, 'UI language updated')}
                  >
                    {SUPPORTED_LANGUAGES.filter((l) =>
                      ['en', 'te', 'hi', 'ta', 'es', 'fr', 'de', 'ar', 'zh-CN', 'ja', 'ko', 'pt', 'ru'].includes(l.code)
                    ).map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name} ({l.nativeName}) {l.dir === 'rtl' ? '· RTL' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label>Action / Mouse Speed</label>
                  <select
                    className="select"
                    value={settings.actionSpeed}
                    onChange={(e) => void patch({ actionSpeed: e.target.value as ActionSpeed }, 'Speed updated')}
                  >
                    <option value="deliberate">Deliberate — easy to watch &amp; steer</option>
                    <option value="balanced">Balanced (Default)</option>
                    <option value="fast">Fast — rapid execution</option>
                  </select>
                </div>
                <div className="field">
                  <label>Global HUD Shortcut</label>
                  <input
                    className="input mono"
                    value={settings.shortcut}
                    onChange={(e) => void patch({ shortcut: e.target.value })}
                    placeholder="CommandOrControl+Shift+Space"
                  />
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label>Target Monitor</label>
                  <select
                    className="select"
                    value={settings.selectedDisplayIndex}
                    onChange={(e) => void patch({ selectedDisplayIndex: Number(e.target.value) }, 'Monitor changed')}
                  >
                    <option value={-1}>Primary Monitor (Auto)</option>
                    {snap.monitors.map((m) => (
                      <option key={m.index} value={m.index}>
                        {m.name} — {m.width}×{m.height} ({m.dpi} DPI){m.primary ? ' · Primary' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>
                    <span>Live Frame Interval</span>
                    <span className="mono">{settings.frameIntervalMs} ms</span>
                  </label>
                  <input
                    type="range"
                    min={400}
                    max={3000}
                    step={100}
                    value={settings.frameIntervalMs}
                    onChange={(e) => void patch({ frameIntervalMs: Number(e.target.value) })}
                  />
                </div>
              </div>

              <div className="toggle-row">
                <div>
                  <div className="toggle-title">Smart Frame-Diff Deduplication</div>
                  <div className="toggle-desc">Skip sending duplicate screenshots when the screen hasn&apos;t changed (saves API tokens).</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.smartFrameDiff}
                  onChange={(e) => void patch({ smartFrameDiff: e.target.checked })}
                />
              </div>

              <div className="toggle-row">
                <div>
                  <div className="toggle-title">Keep focus in SkyDesk HUD</div>
                  <div className="toggle-desc">Type follow-up instructions continuously while watching actions run.</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.keepFocusInHud}
                  onChange={(e) => void patch({ keepFocusInHud: e.target.checked })}
                />
              </div>

              <div className="field">
                <label>Custom Instructions (persistent rules)</label>
                <textarea
                  className="textarea"
                  value={settings.customInstructions}
                  onChange={(e) => void patch({ customInstructions: e.target.value })}
                  placeholder='Example: "Prefer Edge for browsing, speak concisely in Telugu, and confirm before sending emails."'
                />
              </div>
            </section>
          </>
        )}

        {tab === 'overlay' && (
          <>
            <div className="settings-header">
              <div>
                <h1>{strings.titleOverlay}</h1>
                <p>Customize the colors used when SkyDesk circles controls, draws arrows, or places floating notes.</p>
              </div>
              <button className="btn btn-secondary" onClick={() => void window.skydesk.clearAnnotations()}>
                {strings.clearMarks} ({snap.annotations.length})
              </button>
            </div>

            <section className="card">
              <div className="overlay-preview">
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    border: settings.overlay.showScreenBorder ? `2px solid ${settings.overlay.accentColor}` : 'none',
                    borderRadius: 12,
                    pointerEvents: 'none',
                  }}
                />
                <div
                  style={{
                    padding: '10px 16px',
                    borderRadius: 11,
                    color: settings.overlay.textColor,
                    background: settings.overlay.backgroundColor,
                    border: `1px solid ${settings.overlay.accentColor}`,
                    fontSize: 13.5,
                    boxShadow: '0 10px 26px rgba(0,0,0,0.4)',
                  }}
                >
                  Click “Export” here to save as PDF
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label>Accent / Drawing Color</label>
                  <input
                    className="input mono"
                    type="color"
                    style={{ height: 42, padding: 4 }}
                    value={settings.overlay.accentColor}
                    onChange={(e) =>
                      void patch({
                        overlay: { ...settings.overlay, accentColor: e.target.value, cursorColor: e.target.value },
                      })
                    }
                  />
                </div>
                <div className="field">
                  <label>Note Text Color</label>
                  <input
                    className="input mono"
                    type="color"
                    style={{ height: 42, padding: 4 }}
                    value={settings.overlay.textColor}
                    onChange={(e) => void patch({ overlay: { ...settings.overlay, textColor: e.target.value } })}
                  />
                </div>
              </div>

              <div className="field">
                <label>Note Background (CSS color or rgba)</label>
                <input
                  className="input mono"
                  value={settings.overlay.backgroundColor}
                  onChange={(e) => void patch({ overlay: { ...settings.overlay, backgroundColor: e.target.value } })}
                />
              </div>

              <div className="toggle-row">
                <div>
                  <div className="toggle-title">Active screen-watch border</div>
                  <div className="toggle-desc">Show a colored border around the shared monitor while live.</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.overlay.showScreenBorder}
                  onChange={(e) => void patch({ overlay: { ...settings.overlay, showScreenBorder: e.target.checked } })}
                />
              </div>
            </section>
          </>
        )}

        {tab === 'safety' && (
          <>
            <div className="settings-header">
              <div>
                <h1>{strings.titleSafety}</h1>
                <p>User input always takes priority. Screenshots, video frames, and mic audio are never saved to disk.</p>
              </div>
            </div>

            <section className="card">
              <div className="status-banner ok">
                <Eye size={15} /> Zero local media retention: frames stay strictly in RAM and go directly to your chosen API connector.
              </div>

              <div className="toggle-row">
                <div>
                  <div className="toggle-title">Pause before sensitive actions</div>
                  <div className="toggle-desc">Confirm before sending messages, deleting files, payments, or closing windows.</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.safety.requireApprovalForSensitiveActions}
                  onChange={(e) =>
                    void patch({ safety: { ...settings.safety, requireApprovalForSensitiveActions: e.target.checked } })
                  }
                />
              </div>

              <div className="toggle-row">
                <div>
                  <div className="toggle-title">Pause before shell commands &amp; app launches</div>
                  <div className="toggle-desc">Review PowerShell/CMD commands and local app paths before execution.</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.safety.requireApprovalForCommands}
                  onChange={(e) =>
                    void patch({ safety: { ...settings.safety, requireApprovalForCommands: e.target.checked } })
                  }
                />
              </div>

              <div className="toggle-row">
                <div>
                  <div className="toggle-title">Pause before multi-key shortcuts</div>
                  <div className="toggle-desc">Ask before pressing combos like Ctrl+Shift+... or Alt+...</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.safety.requireApprovalForHotkeys}
                  onChange={(e) => void patch({ safety: { ...settings.safety, requireApprovalForHotkeys: e.target.checked } })}
                />
              </div>

              <div className="toggle-row">
                <div>
                  <div className="toggle-title">Yield immediately on mouse movement</div>
                  <div className="toggle-desc">Moving your physical mouse pauses SkyDesk automatically.</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.safety.pauseOnUserMouseMove}
                  onChange={(e) => void patch({ safety: { ...settings.safety, pauseOnUserMouseMove: e.target.checked } })}
                />
              </div>

              <div className="field-row">
                <div className="field">
                  <label>Approval auto-deny timeout (seconds)</label>
                  <input
                    className="input mono"
                    type="number"
                    min={0}
                    max={120}
                    value={settings.safety.approvalAutoDenySeconds}
                    onChange={(e) =>
                      void patch({ safety: { ...settings.safety, approvalAutoDenySeconds: Number(e.target.value) || 0 } })
                    }
                  />
                </div>
                <div className="field">
                  <label>Blocked sensitive app title filters</label>
                  <input
                    className="input"
                    value={settings.safety.blockedWindowTitlePatterns.join(', ')}
                    onChange={(e) =>
                      void patch({
                        safety: {
                          ...settings.safety,
                          blockedWindowTitlePatterns: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        },
                      })
                    }
                  />
                </div>
              </div>
            </section>
          </>
        )}

        {tab === 'activity' && (
          <>
            <div className="settings-header">
              <div>
                <h1>{strings.titleActivity}</h1>
                <p>Inspect session tokens, test overlay annotations safely without API charges, or reset memory.</p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-primary" onClick={() => void window.skydesk.runDemo()}>
                  <Play size={14} /> {strings.runDemo}
                </button>
                <button className="btn btn-danger" onClick={() => void window.skydesk.resetMemory()}>
                  <Trash2 size={14} /> {strings.resetMemory}
                </button>
              </div>
            </div>

            <section className="card">
              <div className="field-row">
                <div style={{ padding: 14, borderRadius: 12, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-hairline)' }}>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Estimated Tokens (Session)</div>
                  <div className="mono" style={{ fontSize: 20, fontWeight: 650, marginTop: 4 }}>
                    {(snap.estimatedTokens.input + snap.estimatedTokens.output).toLocaleString()}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                    In: {snap.estimatedTokens.input.toLocaleString()} · Out: {snap.estimatedTokens.output.toLocaleString()}
                  </div>
                </div>
                <div style={{ padding: 14, borderRadius: 12, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-hairline)' }}>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>OS Control Runtime</div>
                  <div className="mono" style={{ fontSize: 20, fontWeight: 650, marginTop: 4 }}>
                    {snap.nativeArch}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                    {snap.actionCount} actions · Active: {snap.activeConnectorName} · Esc×2 stop
                  </div>
                </div>
              </div>

              <div className="toggle-row">
                <div>
                  <div className="toggle-title">Simulator Mode (Safe dry run)</div>
                  <div className="toggle-desc">Draw overlay marks and cursor ring without sending real OS clicks/keys.</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.simulatorMode}
                  onChange={(e) => void patch({ simulatorMode: e.target.checked })}
                />
              </div>

              <div className="field">
                <label>Text-Only Action Timeline ({snap.logs.length})</label>
                <div className="log-list">
                  {snap.logs.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: 'var(--text-muted)', padding: 10 }}>
                      No activity yet. Click “{strings.runDemo}” or send a command in the HUD.
                    </div>
                  ) : (
                    [...snap.logs].reverse().map((l) => (
                      <div key={l.id} className="log-item">
                        <span className="mono" style={{ color: 'var(--text-muted)' }}>
                          {new Date(l.timestamp).toLocaleTimeString()}
                        </span>
                        <span className={`badge ${l.kind === 'error' || l.kind === 'safety' ? 'warn' : l.kind === 'action' ? 'sky' : 'neutral'}`}>
                          {l.kind}
                        </span>
                        <span style={{ color: 'var(--text-primary)' }}>{l.summary}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
