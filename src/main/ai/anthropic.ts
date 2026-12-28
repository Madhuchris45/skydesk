import { validateBaseUrl } from '../../shared/providers';
import { parseToolCallToAction, toAnthropicTools } from '../../shared/tools';
import type { ConnectionTestResult, DiscoveredModel, ProviderConfig } from '../../shared/types';
import {
  buildSafeHeaders,
  trimAnthropicMessagesSafe,
  type AgentSessionHandle,
  type AIProviderAdapter,
  type ExtraRequestOptions,
  type ProviderCallbacks,
} from './base';

const ANTHROPIC_VERSION = '2023-06-01';

export class AnthropicAdapter implements AIProviderAdapter {
  public readonly id = 'anthropic' as const;

  public async listModels(config: ProviderConfig, extra?: ExtraRequestOptions): Promise<DiscoveredModel[]> {
    if (!config.apiKey) throw new Error('Anthropic API key is required.');
    const checked = validateBaseUrl(config.baseUrl, true, false);
    if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid Anthropic Base URL');

    const headers = buildSafeHeaders(config.apiKey, {
      authHeaderName: extra?.authHeaderName || 'x-api-key',
      customHeaders: { 'anthropic-version': ANTHROPIC_VERSION, ...(extra?.customHeaders ?? {}) },
    });
    const res = await fetch(`${checked.normalized}/v1/models`, {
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
    const json = (await res.json()) as { data?: Array<{ id?: string; display_name?: string }> };
    return (json.data ?? [])
      .filter((m) => typeof m.id === 'string')
      .map((m) => ({ id: m.id!, label: m.display_name || m.id! }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  public async testConnection(config: ProviderConfig, extra?: ExtraRequestOptions): Promise<ConnectionTestResult> {
    const start = Date.now();
    try {
      const models = await this.listModels(config, extra);
      return {
        ok: true,
        latencyMs: Date.now() - start,
        modelCount: models.length,
        message: `Connected (${models.length} Claude models visible)`,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async startSession(
    config: ProviderConfig,
    systemPrompt: string,
    _frameIntervalMs: number,
    callbacks: ProviderCallbacks,
    extra?: ExtraRequestOptions
  ): Promise<AgentSessionHandle> {
    if (!config.apiKey) throw new Error('Anthropic API key is required.');
    const checked = validateBaseUrl(config.baseUrl, true, false);
    if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid Anthropic Base URL');

    const safeHeaders = buildSafeHeaders(config.apiKey, {
      authHeaderName: extra?.authHeaderName || 'x-api-key',
      customHeaders: { 'anthropic-version': ANTHROPIC_VERSION, ...(extra?.customHeaders ?? {}) },
    });
    const messages: Array<Record<string, any>> = [];
    let closed = false;
    let interrupted = false;
    let endedEmitted = false;
    let loopRunning = false;
    let queuedText: string | null = null;
    let abortCtrl: AbortController | null = null;

    const notifyEnded = () => {
      if (!endedEmitted) {
        endedEmitted = true;
        callbacks.onSessionEnded();
      }
    };

    const runLoop = async () => {
      if (loopRunning || closed) return;
      loopRunning = true;
      try {
        while (!closed) {
          interrupted = false;
          for (let step = 0; step < 30 && !closed && !interrupted; step++) {
            if (queuedText) {
              const steer = queuedText;
              queuedText = null;
              const frame = await callbacks.captureFrame();
              const content: Array<Record<string, any>> = [{ type: 'text', text: steer }];
              if (frame) {
                content.push({
                  type: 'image',
                  source: { type: 'base64', media_type: frame.mimeType, data: frame.base64 },
                });
              }
              messages.push({ role: 'user', content });
            }

            callbacks.onStatusText('Claude analyzing screen…');
            abortCtrl = new AbortController();
            const signal = AbortSignal.any([abortCtrl.signal, AbortSignal.timeout(45000)]);
            const res = await fetch(`${checked.normalized}/v1/messages`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...safeHeaders },
              redirect: 'manual',
              signal,
              body: JSON.stringify({
                model: config.model,
                max_tokens: 1024,
                system: systemPrompt,
                tools: toAnthropicTools(),
                messages,
              }),
            });
            if (res.status >= 300 && res.status < 400) {
              throw new Error(`Unexpected redirect (${res.status}) blocked for security`);
            }
            if (!res.ok) {
              const body = await res.text().catch(() => '');
              throw new Error(`HTTP ${res.status}: ${body.slice(0, 260)}`);
            }

            const json = (await res.json()) as Record<string, any>;
            if (json.usage && callbacks.onTokenUsage) {
              callbacks.onTokenUsage(
                Number(json.usage.input_tokens || 0),
                Number(json.usage.output_tokens || 0)
              );
            }
            const blocks: Array<Record<string, any>> = Array.isArray(json.content) ? json.content : [];
            messages.push({ role: 'assistant', content: blocks });

            const toolUses = blocks.filter((b) => b.type === 'tool_use');
            for (const b of blocks) {
              if (b.type === 'text' && b.text) callbacks.onAssistantText(String(b.text));
            }
            if (toolUses.length === 0) break;

            const toolResults: Array<Record<string, any>> = [];
            let finished = false;
            for (const tu of toolUses) {
              if (closed || interrupted) break;
              const name = String(tu.name || '');
              const action = parseToolCallToAction(name, (tu.input ?? {}) as Record<string, unknown>);
              const result = action ? await callbacks.onAction(action) : `Unknown tool: ${name}`;
              if (action?.type === 'finish') finished = true;
              toolResults.push({
                type: 'tool_result',
                tool_use_id: tu.id,
                content: [{ type: 'text', text: result }],
              });
            }

            // Capture a fresh screenshot only if another turn will actually run.
            if (!finished && !closed && !interrupted && toolResults.length > 0) {
              const fresh = await callbacks.captureFrame();
              if (fresh) {
                toolResults[toolResults.length - 1].content.push({
                  type: 'image',
                  source: { type: 'base64', media_type: fresh.mimeType, data: fresh.base64 },
                });
              }
            }

            messages.push({ role: 'user', content: toolResults });
            if (finished || closed || interrupted) break;
            trimAnthropicMessagesSafe(messages, 18);
          }

          if (!queuedText || closed) break;
        }
      } catch (err) {
        if (!closed && (err as Error)?.name !== 'AbortError') {
          callbacks.onError(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        loopRunning = false;
        abortCtrl = null;
        if (!closed) callbacks.onStatusText('Ready — type or speak next step');
      }
    };

    callbacks.onStatusText('Claude connected (Vision + Tools)');
    return {
      isRealtime: false,
      async sendUserText(text: string) {
        callbacks.onTranscript(text);
        queuedText = text;
        if (!loopRunning) void runLoop();
      },
      sendAudioChunk() {},
      sendFrame() {},
      interrupt() {
        interrupted = true;
        queuedText = null;
        abortCtrl?.abort();
      },
      close() {
        closed = true;
        interrupted = true;
        queuedText = null;
        abortCtrl?.abort();
        notifyEnded();
      },
    };
  }
}
