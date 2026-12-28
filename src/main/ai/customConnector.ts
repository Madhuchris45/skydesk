import { validateBaseUrl } from '../../shared/providers';
import { parseToolCallToAction, toOpenAIChatTools, toOpenAITools } from '../../shared/tools';
import type {
  ConnectionTestResult,
  CustomAIConnector,
  DiscoveredModel,
  ProviderConfig,
} from '../../shared/types';
import { AnthropicAdapter } from './anthropic';
import {
  buildSafeHeaders,
  fetchOpenAICompatibleModels,
  trimOpenAIMessagesSafe,
  type AgentSessionHandle,
  type ExtraRequestOptions,
  type ProviderCallbacks,
} from './base';
import { GeminiAdapter } from './gemini';
import { OpenAIAdapter } from './openai';

export class CustomConnectorAdapter {
  private openai = new OpenAIAdapter('custom');
  private gemini = new GeminiAdapter();
  private anthropic = new AnthropicAdapter();

  private toExtra(connector: CustomAIConnector): ExtraRequestOptions {
    return {
      authHeaderName: connector.authHeaderName,
      customHeaders: connector.customHeaders,
    };
  }

  public async listModels(connector: CustomAIConnector): Promise<DiscoveredModel[]> {
    const checked = validateBaseUrl(connector.baseUrl, true, false);
    if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid Base URL');
    const extra = this.toExtra(connector);

    if (connector.protocol === 'gemini-generate' || connector.protocol === 'gemini-live') {
      return this.gemini.listModels(
        {
          baseUrl: checked.normalized,
          model: connector.model,
          apiKey: connector.apiKey,
          transportMode: connector.protocol === 'gemini-live' ? 'realtime' : 'turn-based',
          enableTtsReply: true,
        },
        extra
      );
    }
    if (connector.protocol === 'anthropic-messages') {
      return this.anthropic.listModels(
        {
          baseUrl: checked.normalized,
          model: connector.model,
          apiKey: connector.apiKey,
          transportMode: 'turn-based',
          enableTtsReply: true,
        },
        extra
      );
    }
    return fetchOpenAICompatibleModels(
      {
        baseUrl: checked.normalized,
        model: connector.model,
        apiKey: connector.apiKey,
        transportMode: 'turn-based',
        enableTtsReply: true,
      },
      extra
    );
  }

  public async testConnection(connector: CustomAIConnector): Promise<ConnectionTestResult> {
    const start = Date.now();
    try {
      const models = await this.listModels(connector);
      return {
        ok: true,
        latencyMs: Date.now() - start,
        modelCount: models.length,
        message: `Connected to ${connector.name} (${models.length} models visible)`,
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
    connector: CustomAIConnector,
    systemPrompt: string,
    frameIntervalMs: number,
    callbacks: ProviderCallbacks
  ): Promise<AgentSessionHandle> {
    const checked = validateBaseUrl(connector.baseUrl, true, false);
    if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid Base URL');
    const extra = this.toExtra(connector);

    const baseCfg: ProviderConfig = {
      baseUrl: checked.normalized,
      model: connector.model,
      apiKey: connector.apiKey,
      voice: connector.voice,
      transportMode:
        connector.protocol === 'openai-realtime' || connector.protocol === 'gemini-live'
          ? 'realtime'
          : 'turn-based',
      enableTtsReply: true,
    };

    if (connector.protocol === 'gemini-generate' || connector.protocol === 'gemini-live') {
      return this.gemini.startSession(baseCfg, systemPrompt, frameIntervalMs, callbacks, extra);
    }
    if (connector.protocol === 'anthropic-messages') {
      return this.anthropic.startSession(baseCfg, systemPrompt, frameIntervalMs, callbacks, extra);
    }
    if (connector.protocol === 'openai-realtime') {
      const rtAdapter = new OpenAIAdapter('openai');
      return rtAdapter.startSession(baseCfg, systemPrompt, frameIntervalMs, callbacks, extra);
    }
    if (connector.protocol === 'openai-responses') {
      return this.startResponsesSession(connector, checked.normalized, systemPrompt, extra, callbacks);
    }
    return this.openai.startSession(baseCfg, systemPrompt, frameIntervalMs, callbacks, extra);
  }

  private async startResponsesSession(
    connector: CustomAIConnector,
    baseUrl: string,
    systemPrompt: string,
    extra: ExtraRequestOptions,
    callbacks: ProviderCallbacks
  ): Promise<AgentSessionHandle> {
    const safeHeaders = buildSafeHeaders(connector.apiKey, extra);
    let previousResponseId: string | undefined;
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
          let pendingInput: Array<Record<string, any>> | null = null;
          for (let step = 0; step < 30 && !closed && !interrupted; step++) {
            if (queuedText) {
              const steer = queuedText;
              queuedText = null;
              const frame = await callbacks.captureFrame();
              const content: Array<Record<string, any>> = [{ type: 'input_text', text: steer }];
              if (frame) content.push({ type: 'input_image', image_url: `data:${frame.mimeType};base64,${frame.base64}` });
              pendingInput = [{ role: 'user', content }];
            }
            if (!pendingInput) break;

            callbacks.onStatusText(`${connector.name} analyzing screen…`);
            abortCtrl = new AbortController();
            const res = await fetch(`${baseUrl}/responses`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...safeHeaders },
              redirect: 'manual',
              signal: AbortSignal.any([abortCtrl.signal, AbortSignal.timeout(45000)]),
              body: JSON.stringify({
                model: connector.model,
                instructions: systemPrompt,
                previous_response_id: previousResponseId,
                input: pendingInput,
                tools: toOpenAITools(),
              }),
            });
            pendingInput = null;
            if (res.status >= 300 && res.status < 400) {
              throw new Error(`Unexpected redirect (${res.status}) blocked for security`);
            }
            if (!res.ok) {
              const body = await res.text().catch(() => '');
              throw new Error(`HTTP ${res.status}: ${body.slice(0, 260)}`);
            }
            const json = (await res.json()) as Record<string, any>;
            if (json.id) previousResponseId = String(json.id);
            if (json.usage && callbacks.onTokenUsage) {
              callbacks.onTokenUsage(Number(json.usage.input_tokens || 0), Number(json.usage.output_tokens || 0));
            }
            const outputs: Array<Record<string, any>> = Array.isArray(json.output) ? json.output : [];
            const fnOutputs: Array<Record<string, any>> = [];
            let finished = false;
            for (const item of outputs) {
              if (item.type === 'message' && Array.isArray(item.content)) {
                for (const c of item.content) {
                  if (c.text) callbacks.onAssistantText(String(c.text));
                }
              }
              if (item.type === 'function_call') {
                if (closed || interrupted) break;
                let args: Record<string, unknown> = {};
                try {
                  args = JSON.parse(String(item.arguments || '{}'));
                } catch {
                  args = {};
                }
                const action = parseToolCallToAction(String(item.name || ''), args);
                const result = action ? await callbacks.onAction(action) : `Unknown tool: ${item.name}`;
                if (action?.type === 'finish') finished = true;
                fnOutputs.push({ type: 'function_call_output', call_id: item.call_id, output: result });
              }
            }
            if (!fnOutputs.length || finished || closed || interrupted) break;
            const fresh = await callbacks.captureFrame();
            pendingInput = fresh
              ? [
                  ...fnOutputs,
                  {
                    role: 'user',
                    content: [
                      { type: 'input_text', text: 'Updated screen after tool execution.' },
                      { type: 'input_image', image_url: `data:${fresh.mimeType};base64,${fresh.base64}` },
                    ],
                  },
                ]
              : fnOutputs;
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

    callbacks.onStatusText(`Connected to ${connector.name} (/responses)`);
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

export { toOpenAIChatTools, trimOpenAIMessagesSafe };
