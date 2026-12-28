import WebSocket from 'ws';
import { validateBaseUrl } from '../../shared/providers';
import { parseToolCallToAction, toOpenAIChatTools, toOpenAITools } from '../../shared/tools';
import type { ConnectionTestResult, DiscoveredModel, ProviderConfig, ProviderId } from '../../shared/types';
import type { CapturedFrame } from '../screenCapture';
import {
  buildSafeHeaders,
  fetchOpenAICompatibleModels,
  testOpenAICompatibleConnection,
  trimOpenAIMessagesSafe,
  type AgentSessionHandle,
  type AIProviderAdapter,
  type ExtraRequestOptions,
  type ProviderCallbacks,
} from './base';

function toWebSocketBase(httpBase: string): string {
  return httpBase.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:').replace(/\/v1\/?$/i, '');
}

export class OpenAIAdapter implements AIProviderAdapter {
  public readonly id: ProviderId;

  constructor(id: ProviderId = 'openai') {
    this.id = id;
  }

  public async listModels(config: ProviderConfig, extra?: ExtraRequestOptions): Promise<DiscoveredModel[]> {
    return fetchOpenAICompatibleModels(config, extra);
  }

  public async testConnection(config: ProviderConfig, extra?: ExtraRequestOptions): Promise<ConnectionTestResult> {
    return testOpenAICompatibleConnection(config, extra);
  }

  public async startSession(
    config: ProviderConfig,
    systemPrompt: string,
    frameIntervalMs: number,
    callbacks: ProviderCallbacks,
    extra?: ExtraRequestOptions
  ): Promise<AgentSessionHandle> {
    if (this.id === 'openai' && config.transportMode === 'realtime') {
      return this.startRealtimeSession(config, systemPrompt, frameIntervalMs, callbacks, extra);
    }
    return this.startTurnBasedSession(config, systemPrompt, callbacks, extra);
  }

  private async startRealtimeSession(
    config: ProviderConfig,
    systemPrompt: string,
    frameIntervalMs: number,
    callbacks: ProviderCallbacks,
    extra?: ExtraRequestOptions
  ): Promise<AgentSessionHandle> {
    if (!config.apiKey) throw new Error('OpenAI API key is required for Realtime mode.');
    const checked = validateBaseUrl(config.baseUrl, true, false);
    if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid OpenAI Base URL');

    const wsUrl = `${toWebSocketBase(checked.normalized)}/v1/realtime?model=${encodeURIComponent(config.model)}`;
    const ws = new WebSocket(wsUrl, { headers: buildSafeHeaders(config.apiKey, extra) });

    let closed = false;
    let endedEmitted = false;
    let lastFrameAt = 0;

    const notifyEnded = () => {
      if (!endedEmitted) {
        endedEmitted = true;
        callbacks.onSessionEnded();
      }
    };

    const sendJson = (payload: unknown) => {
      if (!closed && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
    };

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.terminate();
        reject(new Error('OpenAI Realtime connection timed out'));
      }, 15000);
      ws.once('open', () => {
        clearTimeout(timeout);
        resolve();
      });
      ws.once('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    sendJson({
      type: 'session.update',
      session: {
        type: 'realtime',
        instructions: systemPrompt,
        audio: {
          input: {
            transcription: { model: 'gpt-4o-mini-transcribe' },
            turn_detection: { type: 'server_vad', threshold: 0.5, silence_duration_ms: 450, create_response: true },
          },
          output: { voice: config.voice || 'alloy' },
        },
        tools: toOpenAITools(),
        tool_choice: 'auto',
      },
    });

    callbacks.onStatusText('Realtime connected — watching screen');

    const sendFrameInternal = (frame: CapturedFrame, force = false) => {
      const now = Date.now();
      if (!force && now - lastFrameAt < Math.max(300, frameIntervalMs * 0.6)) return;
      lastFrameAt = now;
      sendJson({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_image', image_url: `data:${frame.mimeType};base64,${frame.base64}` }],
        },
      });
    };

    ws.on('message', async (raw) => {
      if (closed) return;
      try {
        const event = JSON.parse(raw.toString('utf8')) as Record<string, any>;
        switch (event.type) {
          case 'conversation.item.input_audio_transcription.completed':
            if (event.transcript) callbacks.onTranscript(String(event.transcript));
            break;
          case 'response.output_audio_transcript.delta':
          case 'response.text.delta':
            if (event.delta) callbacks.onAssistantText(String(event.delta));
            break;
          case 'response.output_audio.delta':
            if (event.delta && callbacks.onAudioChunk) callbacks.onAudioChunk(String(event.delta), 24000);
            break;
          case 'response.function_call_arguments.done': {
            const name = String(event.name || '');
            const callId = String(event.call_id || '');
            let args: Record<string, unknown> = {};
            try {
              args = JSON.parse(String(event.arguments || '{}'));
            } catch {
              args = {};
            }
            const action = parseToolCallToAction(name, args);
            const output = action ? await callbacks.onAction(action) : `Unknown tool: ${name}`;
            if (closed) return;
            sendJson({
              type: 'conversation.item.create',
              item: { type: 'function_call_output', call_id: callId, output },
            });
            if (action?.type !== 'finish') {
              const fresh = await callbacks.captureFrame();
              if (fresh) sendFrameInternal(fresh, true); // Force post-action frame past throttle.
            }
            sendJson({ type: 'response.create' });
            break;
          }
          case 'response.done': {
            const usage = event.response?.usage;
            if (usage && callbacks.onTokenUsage) {
              callbacks.onTokenUsage(Number(usage.input_tokens || 0), Number(usage.output_tokens || 0));
            }
            break;
          }
          case 'error':
            callbacks.onError(new Error(event.error?.message || 'OpenAI Realtime error'));
            break;
        }
      } catch {
        // ignore malformed frame
      }
    });

    ws.on('close', () => {
      closed = true;
      notifyEnded();
    });
    ws.on('error', (err) => {
      if (!closed) callbacks.onError(err);
    });

    return {
      isRealtime: true,
      async sendUserText(text: string) {
        callbacks.onTranscript(text);
        const frame = await callbacks.captureFrame();
        const content: Array<Record<string, string>> = [{ type: 'input_text', text }];
        if (frame) content.push({ type: 'input_image', image_url: `data:${frame.mimeType};base64,${frame.base64}` });
        sendJson({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content } });
        sendJson({ type: 'response.create' });
      },
      sendAudioChunk(base64Pcm16: string) {
        sendJson({ type: 'input_audio_buffer.append', audio: base64Pcm16 });
      },
      sendFrame: (frame) => sendFrameInternal(frame, false),
      interrupt() {
        sendJson({ type: 'response.cancel' });
      },
      close() {
        closed = true;
        try {
          ws.close();
        } catch {
          ws.terminate();
        }
        notifyEnded();
      },
    };
  }

  private async startTurnBasedSession(
    config: ProviderConfig,
    systemPrompt: string,
    callbacks: ProviderCallbacks,
    extra?: ExtraRequestOptions
  ): Promise<AgentSessionHandle> {
    const checked = validateBaseUrl(config.baseUrl, true, false);
    if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid Base URL');

    const safeHeaders = buildSafeHeaders(config.apiKey, extra);
    const messages: Array<Record<string, any>> = [{ role: 'system', content: systemPrompt }];
    let closed = false;
    let interrupted = false;
    let endedEmitted = false;
    let currentAbort: AbortController | null = null;
    let loopRunning = false;
    let queuedUserText: string | null = null;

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
            if (queuedUserText) {
              const steer = queuedUserText;
              queuedUserText = null;
              const frame = await callbacks.captureFrame();
              const content: Array<Record<string, any>> = [{ type: 'text', text: steer }];
              if (frame) {
                content.push({
                  type: 'image_url',
                  image_url: { url: `data:${frame.mimeType};base64,${frame.base64}`, detail: 'high' },
                });
              }
              messages.push({ role: 'user', content });
            }

            callbacks.onStatusText('Analyzing screen…');
            currentAbort = new AbortController();
            const signal = AbortSignal.any([currentAbort.signal, AbortSignal.timeout(45000)]);

            const res = await fetch(`${checked.normalized}/chat/completions`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...safeHeaders },
              redirect: 'manual',
              signal,
              body: JSON.stringify({
                model: config.model,
                messages,
                tools: toOpenAIChatTools(),
                tool_choice: 'auto',
                max_tokens: 1024,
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
              callbacks.onTokenUsage(Number(json.usage.prompt_tokens || 0), Number(json.usage.completion_tokens || 0));
            }
            const msg = json.choices?.[0]?.message;
            if (!msg) break;

            messages.push(msg);
            if (msg.content) callbacks.onAssistantText(String(msg.content));

            const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
            if (toolCalls.length === 0) break;

            let finished = false;
            for (const tc of toolCalls) {
              if (closed || interrupted) break;
              const name = String(tc.function?.name || '');
              let args: Record<string, unknown> = {};
              try {
                args = JSON.parse(String(tc.function?.arguments || '{}'));
              } catch {
                args = {};
              }
              const action = parseToolCallToAction(name, args);
              const result = action ? await callbacks.onAction(action) : `Unknown tool: ${name}`;
              messages.push({ role: 'tool', tool_call_id: tc.id, content: result });
              if (action?.type === 'finish') finished = true;
            }

            if (finished || closed || interrupted) break;

            const nextFrame = await callbacks.captureFrame();
            if (nextFrame && !closed && !interrupted) {
              messages.push({
                role: 'user',
                content: [
                  { type: 'text', text: 'Updated screen after executing tool action(s).' },
                  {
                    type: 'image_url',
                    image_url: { url: `data:${nextFrame.mimeType};base64,${nextFrame.base64}`, detail: 'high' },
                  },
                ],
              });
            }
            trimOpenAIMessagesSafe(messages, 20);
          }

          if (!queuedUserText || closed) break;
        }
      } catch (err) {
        if (!closed && (err as Error)?.name !== 'AbortError') {
          callbacks.onError(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        loopRunning = false;
        currentAbort = null;
        if (!closed) callbacks.onStatusText('Ready — type or speak next step');
      }
    };

    callbacks.onStatusText('Connected (Vision + Tools)');
    return {
      isRealtime: false,
      async sendUserText(text: string) {
        callbacks.onTranscript(text);
        queuedUserText = text;
        if (!loopRunning) void runLoop();
      },
      sendAudioChunk() {},
      sendFrame() {},
      interrupt() {
        interrupted = true;
        queuedUserText = null;
        currentAbort?.abort();
      },
      close() {
        closed = true;
        interrupted = true;
        queuedUserText = null;
        currentAbort?.abort();
        notifyEnded();
      },
    };
  }
}
