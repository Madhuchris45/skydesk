import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import type {
  CustomAIConnector,
  DesktopAction,
  ProviderConfig,
  ToolConnector,
} from '../src/shared/types.ts';
import type { CapturedFrame } from '../src/main/screenCapture.ts';
import type {
  AgentSessionHandle,
  AIProviderAdapter,
  ProviderCallbacks,
} from '../src/main/ai/base.ts';
import type { WhisperTranscribeOptions } from '../src/main/ai/whisper.ts';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

// Load the REAL compiled CommonJS modules from dist-main/.
const { OpenAIAdapter } = require(path.join(REPO_ROOT, 'dist-main/main/ai/openai.js')) as {
  OpenAIAdapter: new (id?: 'openai' | 'custom') => AIProviderAdapter;
};
const { GeminiAdapter } = require(path.join(REPO_ROOT, 'dist-main/main/ai/gemini.js')) as {
  GeminiAdapter: new () => AIProviderAdapter;
};
const { AnthropicAdapter } = require(path.join(REPO_ROOT, 'dist-main/main/ai/anthropic.js')) as {
  AnthropicAdapter: new () => AIProviderAdapter;
};
const { CustomConnectorAdapter } = require(path.join(REPO_ROOT, 'dist-main/main/ai/customConnector.js')) as {
  CustomConnectorAdapter: new () => {
    listModels(connector: CustomAIConnector): Promise<{ id: string; label: string }[]>;
    testConnection(connector: CustomAIConnector): Promise<{ ok: boolean; latencyMs: number; message: string; modelCount?: number }>;
    startSession(
      connector: CustomAIConnector,
      systemPrompt: string,
      frameIntervalMs: number,
      callbacks: ProviderCallbacks
    ): Promise<AgentSessionHandle>;
  };
};
const { invokeToolConnector } = require(path.join(REPO_ROOT, 'dist-main/main/connectors.js')) as {
  invokeToolConnector: (
    connector: ToolConnector,
    payload: Record<string, unknown>
  ) => Promise<{ ok: boolean; status: number; body: string }>;
};
const { transcribeWithWhisper } = require(path.join(REPO_ROOT, 'dist-main/main/ai/whisper.js')) as {
  transcribeWithWhisper: (opts: WhisperTranscribeOptions) => Promise<string>;
};
const { SKYDESK_TOOLS } = require(path.join(REPO_ROOT, 'dist-main/shared/tools.js')) as {
  SKYDESK_TOOLS: Array<{ name: string }>;
};

const TEST_MONITOR = {
  index: 0,
  name: 'DISPLAY1',
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
  primary: true,
  dpi: 96,
};

function makeFrame(seq: number): CapturedFrame {
  return {
    base64: Buffer.from(`fake-jpeg-frame-${seq}`).toString('base64'),
    mimeType: 'image/jpeg',
    width: 1280,
    height: 720,
    monitor: TEST_MONITOR,
    capturedAt: Date.now(),
    signature: `sig-${seq}`,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms waiting for: ${label}`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  const raw = await readBody(req);
  return JSON.parse(raw.toString('utf8'));
}

async function startHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
      }
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const url = `http://127.0.0.1:${addr.port}`;
  return {
    url,
    server,
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startWsServer(
  onConnection: (ws: WebSocket, req: http.IncomingMessage) => void
) {
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  const sockets = new Set<WebSocket>();
  wss.on('connection', (ws, req) => {
    sockets.add(ws);
    ws.on('close', () => sockets.delete(ws));
    onConnection(ws, req);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const url = `http://127.0.0.1:${addr.port}`;
  return {
    url,
    async close() {
      for (const s of sockets) {
        try {
          s.terminate();
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface RecordedCallbacks {
  callbacks: ProviderCallbacks;
  statuses: string[];
  transcripts: string[];
  assistantTexts: string[];
  audioChunks: Array<{ data: string; sampleRate: number }>;
  tokenUsage: { input: number; output: number };
  actions: DesktopAction[];
  errors: Error[];
  captureCount: () => number;
  ended: Promise<void>;
  finished: Promise<void>;
  readyAfterRun: Promise<void>;
}

function makeCallbacks(
  actionResult: (action: DesktopAction) => string = (a) => `ok:${a.type}`
): RecordedCallbacks {
  const statuses: string[] = [];
  const transcripts: string[] = [];
  const assistantTexts: string[] = [];
  const audioChunks: Array<{ data: string; sampleRate: number }> = [];
  const tokenUsage = { input: 0, output: 0 };
  const actions: DesktopAction[] = [];
  const errors: Error[] = [];
  let captures = 0;
  const endedDef = createDeferred<void>();
  const finishedDef = createDeferred<void>();
  const readyAfterRunDef = createDeferred<void>();

  const callbacks: ProviderCallbacks = {
    onStatusText(text) {
      statuses.push(text);
      if (text.startsWith('Ready')) readyAfterRunDef.resolve();
    },
    onTranscript(text) {
      transcripts.push(text);
    },
    onAssistantText(text) {
      assistantTexts.push(text);
    },
    onAudioChunk(base64Pcm24k, sampleRate) {
      audioChunks.push({ data: base64Pcm24k, sampleRate });
    },
    onTokenUsage(inputDelta, outputDelta) {
      tokenUsage.input += inputDelta;
      tokenUsage.output += outputDelta;
    },
    async onAction(action) {
      actions.push(action);
      const result = actionResult(action);
      if (action.type === 'finish') finishedDef.resolve();
      return result;
    },
    async captureFrame() {
      captures += 1;
      return makeFrame(captures);
    },
    onError(err) {
      errors.push(err);
    },
    onSessionEnded() {
      endedDef.resolve();
    },
  };

  return {
    callbacks,
    statuses,
    transcripts,
    assistantTexts,
    audioChunks,
    tokenUsage,
    actions,
    errors,
    captureCount: () => captures,
    ended: endedDef.promise,
    finished: finishedDef.promise,
    readyAfterRun: readyAfterRunDef.promise,
  };
}

function parseMultipart(contentType: string, body: Buffer) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  assert.ok(match, `Missing multipart boundary in Content-Type: ${contentType}`);
  const boundary = match[1] || match[2];
  const delimiter = Buffer.from(`--${boundary}`);
  const parts: Array<{ name: string; filename?: string; contentType?: string; data: Buffer }> = [];

  let offset = body.indexOf(delimiter);
  while (offset !== -1) {
    offset += delimiter.length;
    if (body.subarray(offset, offset + 2).toString('latin1') === '--') break;
    if (body.subarray(offset, offset + 2).toString('latin1') === '\r\n') offset += 2;

    const next = body.indexOf(delimiter, offset);
    if (next === -1) break;
    let partBuf = body.subarray(offset, next);
    if (partBuf.subarray(partBuf.length - 2).toString('latin1') === '\r\n') {
      partBuf = partBuf.subarray(0, partBuf.length - 2);
    }

    const headerEnd = partBuf.indexOf('\r\n\r\n');
    assert.ok(headerEnd !== -1, 'Malformed multipart part headers');
    const headerText = partBuf.subarray(0, headerEnd).toString('utf8');
    const data = partBuf.subarray(headerEnd + 4);

    const dispMatch = /content-disposition:[^\r\n]*;\s*name="([^"]+)"(?:;\s*filename="([^"]+)")?/i.exec(headerText);
    assert.ok(dispMatch, `Missing Content-Disposition in part: ${headerText}`);
    const ctMatch = /content-type:\s*([^\r\n]+)/i.exec(headerText);
    parts.push({
      name: dispMatch[1],
      filename: dispMatch[2],
      contentType: ctMatch?.[1]?.trim(),
      data,
    });
    offset = next;
  }
  return parts;
}

test('OpenAIAdapter turn-based Chat Completions vision + tool call round-trip (mouse_click -> finish)', async () => {
  const requests: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body: any }> = [];
  const srv = await startHttpServer(async (req, res) => {
    const body = await readJson(req);
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    res.writeHead(200, { 'Content-Type': 'application/json' });

    if (requests.length === 1) {
      res.end(
        JSON.stringify({
          usage: { prompt_tokens: 120, completion_tokens: 25 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Clicking the Save button.',
                tool_calls: [
                  {
                    id: 'call_click_1',
                    type: 'function',
                    function: {
                      name: 'mouse_click',
                      arguments: JSON.stringify({ x: 500, y: 250, button: 'left', clicks: 1, reason: 'Click Save' }),
                    },
                  },
                ],
              },
            },
          ],
        })
      );
      return;
    }

    res.end(
      JSON.stringify({
        usage: { prompt_tokens: 160, completion_tokens: 15 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'Task completed.',
              tool_calls: [
                {
                  id: 'call_finish_2',
                  type: 'function',
                  function: {
                    name: 'finish',
                    arguments: JSON.stringify({ summary: 'Saved file successfully' }),
                  },
                },
              ],
            },
          },
        ],
      })
    );
  });

  try {
    const adapter = new OpenAIAdapter('openai');
    const rec = makeCallbacks((action) =>
      action.type === 'click' ? `Clicked at (${action.x}, ${action.y})` : 'Finished'
    );
    const config: ProviderConfig = {
      baseUrl: `${srv.url}/v1`,
      model: 'gpt-6.2-sol',
      apiKey: 'sk-test-openai',
      transportMode: 'turn-based',
      enableTtsReply: false,
    };

    const session = await adapter.startSession(config, 'SYS-OPENAI', 900, rec.callbacks);
    assert.equal(session.isRealtime, false);

    await session.sendUserText('Click Save');
    await withTimeout(rec.finished, 5000, 'OpenAI finish action');
    await withTimeout(rec.readyAfterRun, 5000, 'OpenAI loop completion');

    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].url, '/v1/chat/completions');
    assert.equal(requests[0].headers.authorization, 'Bearer sk-test-openai');
    assert.equal(requests[0].body.model, 'gpt-6.2-sol');
    assert.equal(requests[0].body.tool_choice, 'auto');
    assert.equal(requests[0].body.tools.length, SKYDESK_TOOLS.length);
    assert.deepEqual(requests[0].body.messages[0], { role: 'system', content: 'SYS-OPENAI' });
    assert.equal(requests[0].body.messages[1].role, 'user');
    assert.equal(requests[0].body.messages[1].content[0].type, 'text');
    assert.equal(requests[0].body.messages[1].content[0].text, 'Click Save');
    assert.equal(requests[0].body.messages[1].content[1].type, 'image_url');
    assert.match(requests[0].body.messages[1].content[1].image_url.url, /^data:image\/jpeg;base64,/);

    // Second request must carry assistant tool_calls, tool result, and fresh screenshot.
    const r2Msgs = requests[1].body.messages;
    const toolMsg = r2Msgs.find((m: any) => m.role === 'tool' && m.tool_call_id === 'call_click_1');
    assert.ok(toolMsg, 'Expected role=tool message referencing call_click_1');
    assert.equal(toolMsg.content, 'Clicked at (500, 250)');
    const postActionUser = r2Msgs[r2Msgs.length - 1];
    assert.equal(postActionUser.role, 'user');
    assert.equal(postActionUser.content[1].type, 'image_url');
    assert.match(postActionUser.content[1].image_url.url, /^data:image\/jpeg;base64,/);

    assert.deepEqual(rec.actions, [
      { type: 'click', x: 500, y: 250, button: 'left', clicks: 1, reason: 'Click Save' },
      { type: 'finish', summary: 'Saved file successfully' },
    ]);
    assert.deepEqual(rec.transcripts, ['Click Save']);
    assert.deepEqual(rec.assistantTexts, ['Clicking the Save button.', 'Task completed.']);
    assert.deepEqual(rec.tokenUsage, { input: 280, output: 40 });
    assert.equal(rec.errors.length, 0);
    assert.equal(rec.captureCount(), 2);

    session.close();
    await withTimeout(rec.ended, 2000, 'OpenAI session ended');
  } finally {
    await srv.close();
  }
});

test('GeminiAdapter turn-based generateContent vision + functionCall round-trip (annotate -> finish)', async () => {
  const requests: Array<{ method?: string; url?: string; headers: Record<string, string | string[] | undefined>; body: any }> = [];
  const srv = await startHttpServer(async (req, res) => {
    const body = await readJson(req);
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    res.writeHead(200, { 'Content-Type': 'application/json' });

    if (requests.length === 1) {
      res.end(
        JSON.stringify({
          usageMetadata: { promptTokenCount: 110, candidatesTokenCount: 30 },
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  { text: 'Highlighting the target control.' },
                  {
                    functionCall: {
                      name: 'annotate',
                      args: { shape: 'circle', x: 300, y: 400, label: 'Target' },
                    },
                  },
                ],
              },
            },
          ],
        })
      );
      return;
    }

    res.end(
      JSON.stringify({
        usageMetadata: { promptTokenCount: 140, candidatesTokenCount: 10 },
        candidates: [
          {
            content: {
              role: 'model',
              parts: [
                {
                  functionCall: {
                    name: 'finish',
                    args: { summary: 'Annotation shown' },
                  },
                },
              ],
            },
          },
        ],
      })
    );
  });

  try {
    const adapter = new GeminiAdapter();
    const rec = makeCallbacks((action) =>
      action.type === 'annotate' ? `Drew ${action.shape}` : 'Done'
    );
    const config: ProviderConfig = {
      baseUrl: srv.url,
      model: 'gemini-3.8-flash',
      apiKey: 'AIza-test-key',
      transportMode: 'turn-based',
      enableTtsReply: false,
    };

    const session = await adapter.startSession(config, 'SYS-GEMINI', 900, rec.callbacks);
    assert.equal(session.isRealtime, false);

    await session.sendUserText('Where is the button?');
    await withTimeout(rec.finished, 5000, 'Gemini finish action');
    await withTimeout(rec.readyAfterRun, 5000, 'Gemini loop completion');

    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].url, '/v1beta/models/gemini-3.8-flash:generateContent');
    assert.equal(requests[0].headers['x-goog-api-key'], 'AIza-test-key');
    assert.equal(requests[0].body.systemInstruction.parts[0].text, 'SYS-GEMINI');
    assert.equal(requests[0].body.tools[0].functionDeclarations.length, SKYDESK_TOOLS.length);
    assert.equal(requests[0].body.contents[0].role, 'user');
    assert.equal(requests[0].body.contents[0].parts[0].text, 'Where is the button?');
    assert.equal(requests[0].body.contents[0].parts[1].inlineData.mimeType, 'image/jpeg');
    assert.ok(requests[0].body.contents[0].parts[1].inlineData.data.length > 0);

    // Second request must carry model functionCall + user functionResponse + updated inline image.
    const r2Contents = requests[1].body.contents;
    assert.equal(r2Contents[1].role, 'model');
    assert.equal(r2Contents[2].role, 'user');
    assert.deepEqual(r2Contents[2].parts[0], {
      functionResponse: {
        name: 'annotate',
        response: { result: 'Drew circle' },
      },
    });
    assert.equal(r2Contents[2].parts[1].inlineData.mimeType, 'image/jpeg');

    assert.deepEqual(rec.actions, [
      {
        type: 'annotate',
        shape: 'circle',
        x: 300,
        y: 400,
        x2: undefined,
        y2: undefined,
        width: undefined,
        height: undefined,
        label: 'Target',
        textColor: undefined,
        bgColor: undefined,
      },
      { type: 'finish', summary: 'Annotation shown' },
    ]);
    assert.deepEqual(rec.assistantTexts, ['Highlighting the target control.']);
    assert.deepEqual(rec.tokenUsage, { input: 250, output: 40 });
    assert.equal(rec.errors.length, 0);

    session.close();
    await withTimeout(rec.ended, 2000, 'Gemini session ended');
  } finally {
    await srv.close();
  }
});

test('AnthropicAdapter Messages API vision + tool_use round-trip (clipboard_write -> finish)', async () => {
  const requests: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body: any }> = [];
  const srv = await startHttpServer(async (req, res) => {
    const body = await readJson(req);
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    res.writeHead(200, { 'Content-Type': 'application/json' });

    if (requests.length === 1) {
      res.end(
        JSON.stringify({
          usage: { input_tokens: 95, output_tokens: 28 },
          content: [
            { type: 'text', text: 'Writing greeting to clipboard.' },
            {
              type: 'tool_use',
              id: 'toolu_clip_1',
              name: 'clipboard_write',
              input: { text: 'నమస్కారం SkyDesk', reason: 'Copy Telugu greeting' },
            },
          ],
        })
      );
      return;
    }

    res.end(
      JSON.stringify({
        usage: { input_tokens: 130, output_tokens: 12 },
        content: [
          {
            type: 'tool_use',
            id: 'toolu_finish_2',
            name: 'finish',
            input: { summary: 'Copied greeting' },
          },
        ],
      })
    );
  });

  try {
    const adapter = new AnthropicAdapter();
    const rec = makeCallbacks((action) =>
      action.type === 'clipboard_write' ? 'Clipboard updated' : 'Finished'
    );
    const config: ProviderConfig = {
      baseUrl: srv.url,
      model: 'claude-sonnet-5-6',
      apiKey: 'sk-ant-test-key',
      transportMode: 'turn-based',
      enableTtsReply: false,
    };

    const session = await adapter.startSession(config, 'SYS-ANTHROPIC', 900, rec.callbacks);
    assert.equal(session.isRealtime, false);

    await session.sendUserText('Copy the greeting');
    await withTimeout(rec.finished, 5000, 'Anthropic finish action');
    await withTimeout(rec.readyAfterRun, 5000, 'Anthropic loop completion');

    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].url, '/v1/messages');
    assert.equal(requests[0].headers['x-api-key'], 'sk-ant-test-key');
    assert.equal(requests[0].headers['anthropic-version'], '2023-06-01');
    assert.equal(requests[0].body.system, 'SYS-ANTHROPIC');
    assert.equal(requests[0].body.tools.length, SKYDESK_TOOLS.length);
    assert.equal(requests[0].body.messages[0].role, 'user');
    assert.equal(requests[0].body.messages[0].content[0].type, 'text');
    assert.equal(requests[0].body.messages[0].content[1].type, 'image');
    assert.equal(requests[0].body.messages[0].content[1].source.type, 'base64');
    assert.equal(requests[0].body.messages[0].content[1].source.media_type, 'image/jpeg');

    const r2Msgs = requests[1].body.messages;
    assert.equal(r2Msgs[1].role, 'assistant');
    assert.equal(r2Msgs[2].role, 'user');
    const toolResult = r2Msgs[2].content[0];
    assert.equal(toolResult.type, 'tool_result');
    assert.equal(toolResult.tool_use_id, 'toolu_clip_1');
    assert.deepEqual(toolResult.content[0], { type: 'text', text: 'Clipboard updated' });
    assert.equal(toolResult.content[1].type, 'image');
    assert.equal(toolResult.content[1].source.media_type, 'image/jpeg');

    assert.deepEqual(rec.actions, [
      { type: 'clipboard_write', text: 'నమస్కారం SkyDesk', reason: 'Copy Telugu greeting' },
      { type: 'finish', summary: 'Copied greeting' },
    ]);
    assert.deepEqual(rec.assistantTexts, ['Writing greeting to clipboard.']);
    assert.deepEqual(rec.tokenUsage, { input: 225, output: 40 });
    assert.equal(rec.errors.length, 0);

    session.close();
    await withTimeout(rec.ended, 2000, 'Anthropic session ended');
  } finally {
    await srv.close();
  }
});

test('CustomConnectorAdapter Azure-style api-key + X-Test-Header for listModels, testConnection, and chat completion', async () => {
  const seen: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body?: any }> = [];
  const srv = await startHttpServer(async (req, res) => {
    assert.equal(req.headers['api-key'], 'azure-secret-key', 'Expected Azure api-key header');
    assert.equal(req.headers['authorization'], undefined, 'Should not send Authorization header');
    assert.equal(req.headers['x-test-header'], 'skydesk-custom-ok', 'Expected X-Test-Header');

    if (req.method === 'GET' && req.url === '/openai/deployments/my-dep/models') {
      seen.push({ method: req.method, url: req.url, headers: req.headers });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-6.2-sol' }, { id: 'azure-mini' }] }));
      return;
    }

    if (req.method === 'POST' && req.url === '/openai/deployments/my-dep/chat/completions') {
      const body = await readJson(req);
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          usage: { prompt_tokens: 80, completion_tokens: 18 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Done via Azure gateway.',
                tool_calls: [
                  {
                    id: 'az_call_1',
                    type: 'function',
                    function: {
                      name: 'finish',
                      arguments: JSON.stringify({ summary: 'Azure completion ok' }),
                    },
                  },
                ],
              },
            },
          ],
        })
      );
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  try {
    const adapter = new CustomConnectorAdapter();
    const connector: CustomAIConnector = {
      id: 'azure-test',
      name: 'Azure Test Gateway',
      protocol: 'openai-chat',
      baseUrl: `${srv.url}/openai/deployments/my-dep`,
      model: 'gpt-6.2-sol',
      apiKey: 'azure-secret-key',
      authHeaderName: 'api-key',
      customHeaders: { 'X-Test-Header': 'skydesk-custom-ok' },
      createdAt: Date.now(),
    };

    const models = await adapter.listModels(connector);
    assert.deepEqual(models, [
      { id: 'azure-mini', label: 'azure-mini' },
      { id: 'gpt-6.2-sol', label: 'gpt-6.2-sol' },
    ]);

    const connTest = await adapter.testConnection(connector);
    assert.equal(connTest.ok, true);
    assert.equal(connTest.modelCount, 2);
    assert.match(connTest.message, /Azure Test Gateway/);

    const rec = makeCallbacks();
    const session = await adapter.startSession(connector, 'SYS-CUSTOM', 900, rec.callbacks);
    await session.sendUserText('Run via Azure');
    await withTimeout(rec.finished, 5000, 'Custom connector finish action');
    await withTimeout(rec.readyAfterRun, 5000, 'Custom connector loop completion');

    assert.equal(seen.length, 3);
    assert.equal(seen[2].method, 'POST');
    assert.equal(seen[2].body.model, 'gpt-6.2-sol');
    assert.equal(seen[2].body.messages[1].content[1].type, 'image_url');
    assert.deepEqual(rec.actions, [{ type: 'finish', summary: 'Azure completion ok' }]);
    assert.deepEqual(rec.assistantTexts, ['Done via Azure gateway.']);
    assert.deepEqual(rec.tokenUsage, { input: 80, output: 18 });
    assert.equal(rec.errors.length, 0);

    session.close();
    await withTimeout(rec.ended, 2000, 'Custom connector session ended');
  } finally {
    await srv.close();
  }
});

test('invokeToolConnector handles POST bodyTemplate {{payload}} + Bearer token and GET query params', async () => {
  const seen: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; rawBody: string }> = [];
  const srv = await startHttpServer(async (req, res) => {
    const rawBody = (await readBody(req)).toString('utf8');
    seen.push({ method: req.method, url: req.url, headers: req.headers, rawBody });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ accepted: true }));
  });

  try {
    const postRes = await invokeToolConnector(
      {
        id: 'hook-post',
        name: 'notify_hook',
        description: 'Send notification',
        method: 'POST',
        url: `${srv.url}/webhook`,
        apiKey: 'tool-bearer-secret',
        headers: { 'X-Custom-Tool': 'yes' },
        bodyTemplate: '{"source":"skydesk","payload":{{payload}}}',
        requiresApproval: false,
        enabled: true,
      },
      { message: 'నమస్కారం', count: 3 }
    );

    assert.equal(postRes.ok, true);
    assert.equal(postRes.status, 200);
    assert.deepEqual(JSON.parse(postRes.body), { accepted: true });
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].url, '/webhook');
    assert.equal(seen[0].headers.authorization, 'Bearer tool-bearer-secret');
    assert.equal(seen[0].headers['x-custom-tool'], 'yes');
    assert.equal(seen[0].headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(seen[0].rawBody), {
      source: 'skydesk',
      payload: { message: 'నమస్కారం', count: 3 },
    });

    const getRes = await invokeToolConnector(
      {
        id: 'hook-get',
        name: 'search_hook',
        description: 'Search API',
        method: 'GET',
        url: `${srv.url}/search?mode=fast`,
        apiKey: 'Bearer already-prefixed',
        requiresApproval: false,
        enabled: true,
      },
      { q: 'hello world', filter: { active: true } }
    );

    assert.equal(getRes.ok, true);
    assert.equal(getRes.status, 200);
    assert.equal(seen[1].method, 'GET');
    assert.equal(seen[1].headers.authorization, 'Bearer already-prefixed');
    assert.equal(seen[1].rawBody, '');
    const parsedUrl = new URL(seen[1].url!, srv.url);
    assert.equal(parsedUrl.pathname, '/search');
    assert.equal(parsedUrl.searchParams.get('mode'), 'fast');
    assert.equal(parsedUrl.searchParams.get('q'), 'hello world');
    assert.deepEqual(JSON.parse(parsedUrl.searchParams.get('filter')!), { active: true });
  } finally {
    await srv.close();
  }
});

test('transcribeWithWhisper sends multipart audio upload + language parameter and returns trimmed text', async () => {
  const audioPayload = Buffer.from('RIFF-mock-wav-bytes-123456');
  const capturedReqs: Array<{
    method?: string;
    url?: string;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
  }> = [];

  const srv = await startHttpServer(async (req, res) => {
    const body = await readBody(req);
    capturedReqs.push({ method: req.method, url: req.url, headers: req.headers, body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text: '  నమస్కారం SkyDesk  ' }));
  });

  try {
    const text = await transcribeWithWhisper({
      baseUrl: `${srv.url}/v1`,
      apiKey: 'sk-whisper-test',
      model: 'whisper-1',
      language: 'te-IN',
      audioBase64: audioPayload.toString('base64'),
      mimeType: 'audio/wav',
    });

    assert.equal(text, 'నమస్కారం SkyDesk');
    assert.equal(capturedReqs.length, 1);
    const capturedReq = capturedReqs[0];
    assert.equal(capturedReq.method, 'POST');
    assert.equal(capturedReq.url, '/v1/audio/transcriptions');
    assert.equal(capturedReq.headers.authorization, 'Bearer sk-whisper-test');

    const ct = String(capturedReq.headers['content-type'] || '');
    assert.match(ct, /^multipart\/form-data;\s*boundary=/i);
    const parts = parseMultipart(ct, capturedReq.body);
    const filePart = parts.find((p) => p.name === 'file');
    const modelPart = parts.find((p) => p.name === 'model');
    const langPart = parts.find((p) => p.name === 'language');

    assert.ok(filePart, 'Expected multipart file field');
    assert.equal(filePart.filename, 'speech.wav');
    assert.equal(filePart.contentType, 'audio/wav');
    assert.deepEqual(filePart.data, audioPayload);
    assert.equal(modelPart?.data.toString('utf8'), 'whisper-1');
    assert.equal(langPart?.data.toString('utf8'), 'te');
  } finally {
    await srv.close();
  }
});

test('OpenAIAdapter Realtime WS sends session.update, executes tool call, sends fresh frame, and emits response.create', async () => {
  let reqUrl = '';
  let authHeader: string | undefined;
  const receivedEvents: any[] = [];
  const toolOutputDef = createDeferred<any>();
  const freshFrameDef = createDeferred<any>();
  const responseCreateDef = createDeferred<any>();
  const sessionUpdateDef = createDeferred<any>();

  const wsSrv = await startWsServer((ws, req) => {
    reqUrl = req.url || '';
    authHeader = req.headers.authorization;
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      receivedEvents.push(msg);
      if (msg.type === 'session.update') {
        sessionUpdateDef.resolve(msg);
        ws.send(
          JSON.stringify({
            type: 'conversation.item.input_audio_transcription.completed',
            transcript: 'Click OK',
          })
        );
        ws.send(JSON.stringify({ type: 'response.text.delta', delta: 'Clicking OK. ' }));
        ws.send(JSON.stringify({ type: 'response.output_audio.delta', delta: 'AAAA' }));
        ws.send(
          JSON.stringify({
            type: 'response.function_call_arguments.done',
            name: 'mouse_click',
            call_id: 'rt_call_1',
            arguments: JSON.stringify({ x: 120, y: 340, button: 'left', clicks: 1 }),
          })
        );
        ws.send(
          JSON.stringify({
            type: 'response.done',
            response: { usage: { input_tokens: 55, output_tokens: 14 } },
          })
        );
      } else if (msg.type === 'conversation.item.create' && msg.item?.type === 'function_call_output') {
        toolOutputDef.resolve(msg);
      } else if (
        msg.type === 'conversation.item.create' &&
        msg.item?.content?.[0]?.type === 'input_image'
      ) {
        freshFrameDef.resolve(msg);
      } else if (msg.type === 'response.create') {
        responseCreateDef.resolve(msg);
      }
    });
  });

  try {
    const adapter = new OpenAIAdapter('openai');
    const rec = makeCallbacks((a) => (a.type === 'click' ? 'Clicked OK' : 'ok'));
    const session = await adapter.startSession(
      {
        baseUrl: `${wsSrv.url}/v1`,
        model: 'gpt-realtime-2.1',
        apiKey: 'sk-rt-test',
        voice: 'alloy',
        transportMode: 'realtime',
        enableTtsReply: true,
      },
      'SYS-RT-OPENAI',
      900,
      rec.callbacks
    );
    assert.equal(session.isRealtime, true);

    const sessionUpdate = await withTimeout(sessionUpdateDef.promise, 5000, 'OpenAI session.update');
    const toolOutput = await withTimeout(toolOutputDef.promise, 5000, 'OpenAI function_call_output');
    const freshFrame = await withTimeout(freshFrameDef.promise, 5000, 'OpenAI post-action input_image');
    const respCreate = await withTimeout(responseCreateDef.promise, 5000, 'OpenAI response.create');

    assert.equal(reqUrl, '/v1/realtime?model=gpt-realtime-2.1');
    assert.equal(authHeader, 'Bearer sk-rt-test');
    assert.equal(sessionUpdate.session.type, 'realtime');
    assert.equal(sessionUpdate.session.instructions, 'SYS-RT-OPENAI');
    assert.equal(sessionUpdate.session.audio.output.voice, 'alloy');
    assert.equal(sessionUpdate.session.tools.length, SKYDESK_TOOLS.length);
    assert.equal(sessionUpdate.session.tool_choice, 'auto');

    assert.deepEqual(rec.actions, [
      { type: 'click', x: 120, y: 340, button: 'left', clicks: 1, reason: undefined },
    ]);
    assert.equal(toolOutput.item.call_id, 'rt_call_1');
    assert.equal(toolOutput.item.output, 'Clicked OK');
    assert.match(freshFrame.item.content[0].image_url, /^data:image\/jpeg;base64,/);
    assert.equal(respCreate.type, 'response.create');

    // Verify ordering: function_call_output precedes response.create.
    const idxOut = receivedEvents.findIndex((e) => e.item?.type === 'function_call_output');
    const idxCreate = receivedEvents.findIndex((e) => e.type === 'response.create');
    assert.ok(idxOut > 0 && idxCreate > idxOut);

    assert.deepEqual(rec.transcripts, ['Click OK']);
    assert.deepEqual(rec.assistantTexts, ['Clicking OK. ']);
    assert.deepEqual(rec.audioChunks, [{ data: 'AAAA', sampleRate: 24000 }]);
    assert.deepEqual(rec.tokenUsage, { input: 55, output: 14 });
    assert.equal(rec.errors.length, 0);

    session.close();
  } finally {
    await wsSrv.close();
  }
});

test('GeminiAdapter Live BidiGenerateContent WS sends setup, handles toolCall, sends toolResponse + fresh frame', async () => {
  let reqUrl = '';
  const setupDef = createDeferred<any>();
  const toolRespDef = createDeferred<any>();
  const mediaChunkDef = createDeferred<any>();

  const wsSrv = await startWsServer((ws, req) => {
    reqUrl = req.url || '';
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.setup) {
        setupDef.resolve(msg);
        ws.send(
          JSON.stringify({
            serverContent: {
              inputTranscription: { text: 'Point at Search' },
              outputTranscription: { text: 'Pointing now.' },
              modelTurn: {
                parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'BBBB' } }],
              },
            },
            usageMetadata: { promptTokenCount: 40, responseTokenCount: 12 },
          })
        );
        ws.send(
          JSON.stringify({
            toolCall: {
              functionCalls: [
                {
                  id: 'gem_fc_1',
                  name: 'annotate',
                  args: { shape: 'arrow', x: 50, y: 60, x2: 400, y2: 300, label: 'Search' },
                },
              ],
            },
          })
        );
      } else if (msg.toolResponse) {
        toolRespDef.resolve(msg);
      } else if (msg.realtimeInput?.mediaChunks) {
        mediaChunkDef.resolve(msg);
      }
    });
  });

  try {
    const adapter = new GeminiAdapter();
    const rec = makeCallbacks((a) => (a.type === 'annotate' ? 'Arrow drawn' : 'ok'));
    const session = await adapter.startSession(
      {
        baseUrl: wsSrv.url,
        model: 'gemini-3.8-live',
        apiKey: 'AIza-live-test',
        voice: 'Aoede',
        transportMode: 'realtime',
        enableTtsReply: true,
      },
      'SYS-GEMINI-LIVE',
      900,
      rec.callbacks
    );
    assert.equal(session.isRealtime, true);

    const setupMsg = await withTimeout(setupDef.promise, 5000, 'Gemini setup');
    const toolRespMsg = await withTimeout(toolRespDef.promise, 5000, 'Gemini toolResponse');
    const mediaMsg = await withTimeout(mediaChunkDef.promise, 5000, 'Gemini fresh frame');

    assert.equal(
      reqUrl,
      '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=AIza-live-test'
    );
    assert.equal(setupMsg.setup.model, 'models/gemini-3.8-live');
    assert.deepEqual(setupMsg.setup.generationConfig.responseModalities, ['AUDIO']);
    assert.equal(
      setupMsg.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
      'Aoede'
    );
    assert.equal(setupMsg.setup.systemInstruction.parts[0].text, 'SYS-GEMINI-LIVE');
    assert.equal(setupMsg.setup.tools[0].functionDeclarations.length, SKYDESK_TOOLS.length);

    assert.deepEqual(rec.actions, [
      {
        type: 'annotate',
        shape: 'arrow',
        x: 50,
        y: 60,
        x2: 400,
        y2: 300,
        width: undefined,
        height: undefined,
        label: 'Search',
        textColor: undefined,
        bgColor: undefined,
      },
    ]);
    assert.deepEqual(toolRespMsg, {
      toolResponse: {
        functionResponses: [
          { id: 'gem_fc_1', name: 'annotate', response: { result: 'Arrow drawn' } },
        ],
      },
    });
    assert.equal(mediaMsg.realtimeInput.mediaChunks[0].mimeType, 'image/jpeg');
    assert.ok(mediaMsg.realtimeInput.mediaChunks[0].data.length > 0);
    assert.deepEqual(rec.transcripts, ['Point at Search']);
    assert.deepEqual(rec.assistantTexts, ['Pointing now.']);
    assert.deepEqual(rec.audioChunks, [{ data: 'BBBB', sampleRate: 24000 }]);
    assert.deepEqual(rec.tokenUsage, { input: 40, output: 12 });
    assert.equal(rec.errors.length, 0);

    session.close();
  } finally {
    await wsSrv.close();
  }
});

test('native/win-input Linux stdio JSON-lines protocol smoke test', async (t) => {
  if (process.platform !== 'linux') {
    t.skip('Linux smoke test binary only runs on linux');
    return;
  }

  const binPath = '/tmp/skydesk-input-linux-test';
  const goDir = path.join(REPO_ROOT, 'native/win-input');
  await execFileAsync('go', ['build', '-o', binPath, '.'], { cwd: goDir });

  const proc = spawn(binPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  const rl = readline.createInterface({ input: proc.stdout });
  const lines: string[] = [];
  let lineWaiter: ((line: string) => void) | null = null;
  rl.on('line', (line) => {
    if (lineWaiter) {
      const fn = lineWaiter;
      lineWaiter = null;
      fn(line);
    } else {
      lines.push(line);
    }
  });

  const nextJson = (label: string) =>
    withTimeout(
      new Promise<any>((resolve) => {
        if (lines.length > 0) {
          resolve(JSON.parse(lines.shift()!));
        } else {
          lineWaiter = (line) => resolve(JSON.parse(line));
        }
      }),
      5000,
      label
    );

  const sendLine = async (raw: string, label: string) => {
    proc.stdin.write(raw + '\n');
    return nextJson(label);
  };

  try {
    // 1. ready event
    const ready = await nextJson('ready event');
    assert.equal(ready.event, 'ready');
    assert.equal(ready.ok, true);
    assert.equal(ready.data.os, 'linux');
    assert.ok(Array.isArray(ready.data.monitors) && ready.data.monitors.length >= 1);

    // 2. ping
    const ping = await sendLine(JSON.stringify({ id: 1, cmd: 'ping' }), 'ping');
    assert.equal(ping.id, 1);
    assert.equal(ping.ok, true);
    assert.equal(ping.data.os, 'linux');
    assert.ok(typeof ping.data.arch === 'string' && ping.data.arch.length > 0);

    // 3. monitors
    const monitors = await sendLine(JSON.stringify({ id: 2, cmd: 'monitors' }), 'monitors');
    assert.equal(monitors.id, 2);
    assert.equal(monitors.ok, true);
    assert.equal(monitors.data[0].name, 'SIM-DISPLAY1');
    assert.equal(monitors.data[0].width, 1920);

    // 4. list_windows
    const windows = await sendLine(JSON.stringify({ id: 3, cmd: 'list_windows' }), 'list_windows');
    assert.equal(windows.id, 3);
    assert.equal(windows.ok, true);
    assert.equal(windows.data.length, 2);
    assert.equal(windows.data[1].hwnd, '0x1002');

    // 5. set_clipboard + get_clipboard with Telugu Unicode
    const telugu = 'నమస్కారం SkyDesk';
    const setClip = await sendLine(
      JSON.stringify({ id: 4, cmd: 'set_clipboard', text: telugu }),
      'set_clipboard'
    );
    assert.equal(setClip.id, 4);
    assert.equal(setClip.ok, true);

    const getClip = await sendLine(JSON.stringify({ id: 5, cmd: 'get_clipboard' }), 'get_clipboard');
    assert.equal(getClip.id, 5);
    assert.equal(getClip.ok, true);
    assert.equal(getClip.data.text, telugu);

    // 6. focus_window
    const focus = await sendLine(
      JSON.stringify({ id: 6, cmd: 'focus_window', query: 'notepad' }),
      'focus_window'
    );
    assert.equal(focus.id, 6);
    assert.equal(focus.ok, true);
    assert.equal(focus.data.hwnd, '0x1002');
    assert.equal(focus.data.active, true);
    assert.equal(focus.data.minimized, false);

    // 7. window_action minimize
    const minRes = await sendLine(
      JSON.stringify({ id: 7, cmd: 'window_action', query: 'notepad', action: 'minimize' }),
      'window_action minimize'
    );
    assert.equal(minRes.id, 7);
    assert.equal(minRes.ok, true);

    const afterMin = await sendLine(JSON.stringify({ id: 8, cmd: 'list_windows' }), 'list_windows after minimize');
    const notepad = afterMin.data.find((w: any) => w.hwnd === '0x1002');
    assert.equal(notepad.minimized, true);

    // 8. key_down / key_up
    const kd = await sendLine(JSON.stringify({ id: 9, cmd: 'key_down', keys: ['shift'] }), 'key_down');
    assert.equal(kd.id, 9);
    assert.equal(kd.ok, true);
    const ku = await sendLine(JSON.stringify({ id: 10, cmd: 'key_up', keys: ['shift'] }), 'key_up');
    assert.equal(ku.id, 10);
    assert.equal(ku.ok, true);

    // 9. click + verify cursor position
    const click = await sendLine(
      JSON.stringify({ id: 11, cmd: 'click', x: 320, y: 240, button: 'left', clicks: 1, speed: 'fast' }),
      'click'
    );
    assert.equal(click.id, 11);
    assert.equal(click.ok, true);

    const cursor = await sendLine(JSON.stringify({ id: 12, cmd: 'cursor' }), 'cursor');
    assert.equal(cursor.id, 12);
    assert.equal(cursor.ok, true);
    assert.deepEqual(cursor.data, { x: 320, y: 240 });

    // 10. invalid JSON handling + verify daemon remains alive
    const badJson = await sendLine('{not valid json', 'invalid json');
    assert.equal(badJson.ok, false);
    assert.match(badJson.error, /^invalid json:/);

    const pingAfterBad = await sendLine(JSON.stringify({ id: 13, cmd: 'ping' }), 'ping after invalid json');
    assert.equal(pingAfterBad.id, 13);
    assert.equal(pingAfterBad.ok, true);
    assert.equal(stderr, '');
  } finally {
    rl.close();
    proc.stdin.end();
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 2000);
      proc.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
    });
    await fs.rm(binPath, { force: true });
  }
});
