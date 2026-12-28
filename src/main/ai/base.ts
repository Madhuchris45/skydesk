import { validateBaseUrl } from '../../shared/providers';
import type {
  ConnectionTestResult,
  DesktopAction,
  DiscoveredModel,
  ProviderConfig,
  ProviderId,
} from '../../shared/types';
import type { CapturedFrame } from '../screenCapture';

export interface ProviderCallbacks {
  onStatusText: (text: string) => void;
  onTranscript: (text: string) => void;
  onAssistantText: (text: string) => void;
  onAudioChunk?: (base64Pcm24k: string, sampleRate: number) => void;
  onTokenUsage?: (inputDelta: number, outputDelta: number) => void;
  onAction: (action: DesktopAction) => Promise<string>;
  captureFrame: () => Promise<CapturedFrame | null>;
  onError: (err: Error) => void;
  onSessionEnded: () => void;
}

export interface AgentSessionHandle {
  sendUserText: (text: string) => Promise<void>;
  sendAudioChunk: (base64Pcm16: string, sampleRate: number) => void;
  sendFrame: (frame: CapturedFrame) => void;
  interrupt: () => void;
  close: () => void;
  readonly isRealtime: boolean;
}

export interface ExtraRequestOptions {
  authHeaderName?: string;
  customHeaders?: Record<string, string>;
}

export interface AIProviderAdapter {
  readonly id: ProviderId;
  startSession(
    config: ProviderConfig,
    systemPrompt: string,
    frameIntervalMs: number,
    callbacks: ProviderCallbacks,
    extra?: ExtraRequestOptions
  ): Promise<AgentSessionHandle>;
  listModels(config: ProviderConfig, extra?: ExtraRequestOptions): Promise<DiscoveredModel[]>;
  testConnection(config: ProviderConfig, extra?: ExtraRequestOptions): Promise<ConnectionTestResult>;
}

const BLOCKED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);

export function buildSafeHeaders(apiKey?: string, extra?: ExtraRequestOptions): Record<string, string> {
  const out: Record<string, string> = {};
  if (extra?.customHeaders) {
    for (const [k, v] of Object.entries(extra.customHeaders)) {
      const clean = k.trim();
      if (/^[A-Za-z0-9-]+$/.test(clean) && !BLOCKED_HEADERS.has(clean.toLowerCase()) && !/[\r\n]/.test(String(v))) {
        out[clean] = String(v);
      }
    }
  }
  if (apiKey && !/[\r\n]/.test(apiKey)) {
    const authName = (extra?.authHeaderName || 'Authorization').trim();
    if (/^[A-Za-z0-9-]+$/.test(authName) && !BLOCKED_HEADERS.has(authName.toLowerCase())) {
      out[authName] =
        authName.toLowerCase() === 'authorization' && !/^Bearer\s+/i.test(apiKey) ? `Bearer ${apiKey}` : apiKey;
    }
  }
  return out;
}

export async function fetchOpenAICompatibleModels(
  config: ProviderConfig,
  extra?: ExtraRequestOptions
): Promise<DiscoveredModel[]> {
  const checked = validateBaseUrl(config.baseUrl, true, false);
  if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid URL');

  const headers = buildSafeHeaders(config.apiKey, extra);
  const res = await fetch(`${checked.normalized}/models`, {
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(12000),
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`Unexpected redirect (${res.status}) blocked for security`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${body.slice(0, 180)}`);
  }
  const json = (await res.json()) as { data?: Array<{ id?: string }> };
  return (json.data ?? [])
    .filter((m) => typeof m.id === 'string' && m.id.length > 0)
    .map((m) => ({ id: m.id!, label: m.id! }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function testOpenAICompatibleConnection(
  config: ProviderConfig,
  extra?: ExtraRequestOptions
): Promise<ConnectionTestResult> {
  const start = Date.now();
  try {
    const models = await fetchOpenAICompatibleModels(config, extra);
    return {
      ok: true,
      latencyMs: Date.now() - start,
      modelCount: models.length,
      message: `Connected (${models.length} models visible)`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Trim OpenAI Chat messages without orphaning tool results from their assistant tool_calls turn. */
export function trimOpenAIMessagesSafe(messages: Array<Record<string, any>>, maxKeep = 20): void {
  if (messages.length <= maxKeep + 1) return;
  let cut = messages.length - maxKeep;
  while (cut < messages.length && messages[cut]?.role === 'tool') cut++;
  if (cut > 1 && cut < messages.length) {
    messages.splice(1, cut - 1);
  }
}

/** Trim Anthropic Messages starting strictly on a plain user text turn (never tool_result or assistant). */
export function trimAnthropicMessagesSafe(messages: Array<Record<string, any>>, maxKeep = 18): void {
  if (messages.length <= maxKeep) return;
  let cut = messages.length - maxKeep;
  while (cut < messages.length) {
    const m = messages[cut];
    const isPlainUser =
      m?.role === 'user' && Array.isArray(m.content) && m.content.every((b: any) => b?.type !== 'tool_result');
    if (isPlainUser) break;
    cut++;
  }
  if (cut > 0 && cut < messages.length) messages.splice(0, cut);
}

/** Trim Gemini contents starting strictly on a plain user text turn (never functionResponse or model). */
export function trimGeminiContentsSafe(contents: Array<Record<string, any>>, maxKeep = 18): void {
  if (contents.length <= maxKeep) return;
  let cut = contents.length - maxKeep;
  while (cut < contents.length) {
    const c = contents[cut];
    const isPlainUser =
      c?.role === 'user' && Array.isArray(c.parts) && c.parts.every((p: any) => !p?.functionResponse);
    if (isPlainUser) break;
    cut++;
  }
  if (cut > 0 && cut < contents.length) contents.splice(0, cut);
}
