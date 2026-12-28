import WebSocket from 'ws';
import { validateBaseUrl } from '../../shared/providers';
import { parseToolCallToAction, toGeminiFunctionDeclarations } from '../../shared/tools';
import type { ConnectionTestResult, DiscoveredModel, ProviderConfig } from '../../shared/types';
import type { CapturedFrame } from '../screenCapture';
import {
  buildSafeHeaders,
  trimGeminiContentsSafe,
  type AgentSessionHandle,
  type AIProviderAdapter,
  type ExtraRequestOptions,
  type ProviderCallbacks,
} from './base';

function normalizeGeminiModel(model: string): string {
  return model.startsWith('models/') ? model : `models/${model}`;
}

export class GeminiAdapter implements AIProviderAdapter {
  public readonly id = 'gemini' as const;

  public async listModels(config: ProviderConfig, extra?: ExtraRequestOptions): Promise<DiscoveredModel[]> {
    if (!config.apiKey) throw new Error('Google Gemini API key is required.');
    const checked = validateBaseUrl(config.baseUrl, true, false);
    if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid Gemini Base URL');

    const headers = buildSafeHeaders(config.apiKey, {
      authHeaderName: extra?.authHeaderName || 'x-goog-api-key',
      customHeaders: extra?.customHeaders,
    });
    const res = await fetch(`${checked.normalized}/v1beta/models`, {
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
    const json = (await res.json()) as { models?: Array<{ name?: string; displayName?: string }> };
    return (json.models ?? [])
      .filter((m) => typeof m.name === 'string')
      .map((m) => {
        const id = m.name!.replace(/^models\//, '');
        return { id, label: m.displayName || id };
      })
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
        message: `Connected (${models.length} Gemini models visible)`,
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
    frameIntervalMs: number,
    callbacks: ProviderCallbacks,
    extra?: ExtraRequestOptions
  ): Promise<AgentSessionHandle> {
    if (config.transportMode === 'realtime') {
      return this.startLiveSession(config, systemPrompt, frameIntervalMs, callbacks, extra);
    }
    return this.startTurnBasedSession(config, systemPrompt, callbacks, extra);
  }

  private async startLiveSession(
    config: ProviderConfig,
    systemPrompt: string,
    frameIntervalMs: number,
    callbacks: ProviderCallbacks,
    extra?: ExtraRequestOptions
  ): Promise<AgentSessionHandle> {
    if (!config.apiKey) throw new Error('Google Gemini API key is required.');
    const checked = validateBaseUrl(config.baseUrl, true, false);
    if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid Gemini Base URL');

    const host = checked.normalized.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    const wsUrl = `${host}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(config.apiKey)}`;
    const wsHeaders = buildSafeHeaders(undefined, extra);
    const ws = new WebSocket(wsUrl, { headers: wsHeaders });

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
        reject(new Error('Gemini Live WebSocket connection timed out'));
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
      setup: {
        model: normalizeGeminiModel(config.model),
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: config.voice || 'Aoede' } },
          },
        },
        systemInstruction: { parts: [{ text: systemPrompt }] },
        tools: [{ functionDeclarations: toGeminiFunctionDeclarations() }],
      },
    });

    callbacks.onStatusText('Gemini Live connected — watching screen');

    ws.on('message', async (raw) => {
      if (closed) return;
      try {
        const msg = JSON.parse(raw.toString('utf8')) as Record<string, any>;

        if (msg.serverContent?.modelTurn?.parts) {
          for (const part of msg.serverContent.modelTurn.parts) {
            if (part.text) callbacks.onAssistantText(String(part.text));
            if (part.inlineData?.data && String(part.inlineData.mimeType || '').startsWith('audio/')) {
              callbacks.onAudioChunk?.(String(part.inlineData.data), 24000);
            }
          }
        }
        if (msg.serverContent?.inputTranscription?.text) {
          callbacks.onTranscript(String(msg.serverContent.inputTranscription.text));
        }
        if (msg.serverContent?.outputTranscription?.text) {
          callbacks.onAssistantText(String(msg.serverContent.outputTranscription.text));
        }
        if (msg.usageMetadata && callbacks.onTokenUsage) {
          callbacks.onTokenUsage(
            Number(msg.usageMetadata.promptTokenCount || 0),
            Number(msg.usageMetadata.responseTokenCount || 0)
          );
        }

        if (Array.isArray(msg.toolCall?.functionCalls)) {
          const functionResponses: Array<Record<string, unknown>> = [];
          let finished = false;
          for (const fc of msg.toolCall.functionCalls) {
            const name = String(fc.name || '');
            const id = String(fc.id || name);
            const action = parseToolCallToAction(name, (fc.args ?? {}) as Record<string, unknown>);
            const result = action ? await callbacks.onAction(action) : `Unknown tool: ${name}`;
            functionResponses.push({ id, name, response: { result } });
            if (action?.type === 'finish') finished = true;
          }
          if (closed) return;
          sendJson({ toolResponse: { functionResponses } });
          if (!finished) {
            const fresh = await callbacks.captureFrame();
            if (fresh) {
              sendJson({ realtimeInput: { mediaChunks: [{ mimeType: fresh.mimeType, data: fresh.base64 }] } });
            }
          }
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
        const parts: Array<Record<string, unknown>> = [{ text }];
        if (frame) parts.push({ inlineData: { mimeType: frame.mimeType, data: frame.base64 } });
        sendJson({ clientContent: { turns: [{ role: 'user', parts }], turnComplete: true } });
      },
      sendAudioChunk(base64Pcm16: string, sampleRate = 16000) {
        sendJson({
          realtimeInput: { mediaChunks: [{ mimeType: `audio/pcm;rate=${sampleRate}`, data: base64Pcm16 }] },
        });
      },
      sendFrame(frame: CapturedFrame) {
        const now = Date.now();
        if (now - lastFrameAt < Math.max(700, frameIntervalMs)) return;
        lastFrameAt = now;
        sendJson({ realtimeInput: { mediaChunks: [{ mimeType: frame.mimeType, data: frame.base64 }] } });
      },
      interrupt() {
        sendJson({ clientContent: { turnComplete: false } });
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
    if (!config.apiKey) throw new Error('Google Gemini API key is required.');
    const checked = validateBaseUrl(config.baseUrl, true, false);
    if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid Gemini Base URL');

    const safeHeaders = buildSafeHeaders(config.apiKey, {
      authHeaderName: extra?.authHeaderName || 'x-goog-api-key',
      customHeaders: extra?.customHeaders,
    });
    const contents: Array<Record<string, any>> = [];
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
              const parts: Array<Record<string, unknown>> = [{ text: steer }];
              if (frame) parts.push({ inlineData: { mimeType: frame.mimeType, data: frame.base64 } });
              contents.push({ role: 'user', parts });
            }

            callbacks.onStatusText('Gemini analyzing screen…');
            abortCtrl = new AbortController();
            const signal = AbortSignal.any([abortCtrl.signal, AbortSignal.timeout(45000)]);
            const url = `${checked.normalized}/v1beta/${normalizeGeminiModel(config.model)}:generateContent`;
            const res = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...safeHeaders },
              redirect: 'manual',
              signal,
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents,
                tools: [{ functionDeclarations: toGeminiFunctionDeclarations() }],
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
            if (json.usageMetadata && callbacks.onTokenUsage) {
              callbacks.onTokenUsage(
                Number(json.usageMetadata.promptTokenCount || 0),
                Number(json.usageMetadata.candidatesTokenCount || 0)
              );
            }
            const parts: Array<Record<string, any>> = json.candidates?.[0]?.content?.parts ?? [];
            if (!parts.length) break;

            contents.push({ role: 'model', parts });
            const fnCalls = parts.filter((p) => p.functionCall);
            for (const p of parts) {
              if (p.text) callbacks.onAssistantText(String(p.text));
            }
            if (fnCalls.length === 0) break;

            const responseParts: Array<Record<string, unknown>> = [];
            let finished = false;
            for (const fcPart of fnCalls) {
              if (closed || interrupted) break;
              const fc = fcPart.functionCall;
              const name = String(fc.name || '');
              const action = parseToolCallToAction(name, (fc.args ?? {}) as Record<string, unknown>);
              const result = action ? await callbacks.onAction(action) : `Unknown tool: ${name}`;
              responseParts.push({ functionResponse: { name, response: { result } } });
              if (action?.type === 'finish') finished = true;
            }

            if (!finished && !closed && !interrupted) {
              const fresh = await callbacks.captureFrame();
              if (fresh) responseParts.push({ inlineData: { mimeType: fresh.mimeType, data: fresh.base64 } });
            }
            contents.push({ role: 'user', parts: responseParts });
            if (finished || closed || interrupted) break;
            trimGeminiContentsSafe(contents, 18);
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

    callbacks.onStatusText('Gemini connected (Vision + Tools)');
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
