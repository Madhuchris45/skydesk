import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SETTINGS, validateBaseUrl } from '../src/shared/providers.ts';
import { assessActionSafety, formatActionSummary } from '../src/shared/safety.ts';
import {
  normToPixel,
  parseToolCallToAction,
  SKYDESK_TOOLS,
  toAnthropicTools,
  toGeminiFunctionDeclarations,
  toOpenAIChatTools,
  toOpenAITools,
} from '../src/shared/tools.ts';

test('normToPixel maps 0..1000 coordinates accurately including secondary negative-origin monitors', () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepEqual(normToPixel(0, 0, primary), { x: 0, y: 0 });
  assert.deepEqual(normToPixel(1000, 1000, primary), { x: 1919, y: 1079 });
  assert.deepEqual(normToPixel(500, 500, primary), { x: 960, y: 540 });

  const leftMonitor = { x: -2560, y: 0, width: 2560, height: 1440 };
  assert.deepEqual(normToPixel(0, 0, leftMonitor), { x: -2560, y: 0 });
  assert.deepEqual(normToPixel(1000, 1000, leftMonitor), { x: -1, y: 1439 });
});

test('parseToolCallToAction clamps coordinates and validates shapes', () => {
  const click = parseToolCallToAction('mouse_click', { x: 1500, y: -40, button: 'right', clicks: 9 });
  assert.deepEqual(click, {
    type: 'click',
    x: 1000,
    y: 0,
    button: 'right',
    clicks: 3,
    reason: undefined,
  });

  const note = parseToolCallToAction('annotate', { shape: 'invalid', x: 250, y: 300, label: 'Here' });
  assert.equal(note?.type, 'annotate');
  if (note?.type === 'annotate') {
    assert.equal(note.shape, 'pointer');
    assert.equal(note.label, 'Here');
  }

  assert.equal(parseToolCallToAction('non_existent', {}), null);
});

test('cross-provider tool serializers expose identical tool counts', () => {
  const count = SKYDESK_TOOLS.length;
  assert.equal(toOpenAITools().length, count);
  assert.equal(toOpenAIChatTools().length, count);
  assert.equal(toAnthropicTools().length, count);
  assert.equal(toGeminiFunctionDeclarations().length, count);
});

test('safety classifier flags destructive, messaging, financial, and password-manager windows', () => {
  const cfg = DEFAULT_SETTINGS.safety;

  const delCmd = assessActionSafety({ type: 'type_text', text: 'rm -rf /important' }, 'PowerShell', cfg);
  assert.equal(delCmd.requiresApproval, true);
  assert.equal(delCmd.risk, 'high');

  const sendClick = assessActionSafety({ type: 'click', x: 500, y: 500, reason: 'Send email to client' }, 'Outlook', cfg);
  assert.equal(sendClick.requiresApproval, true);
  assert.equal(sendClick.category, 'messaging');

  const payClick = assessActionSafety({ type: 'click', x: 500, y: 500, reason: 'Confirm payment now' }, 'Browser', cfg);
  assert.equal(payClick.requiresApproval, true);
  assert.equal(payClick.category, 'financial');

  const pwManager = assessActionSafety({ type: 'click', x: 100, y: 100 }, '1Password — Vault', cfg);
  assert.equal(pwManager.requiresApproval, true);
  assert.equal(pwManager.category, 'blocked_window');

  const draw = assessActionSafety({ type: 'annotate', shape: 'circle', x: 200, y: 200 }, '1Password — Vault', cfg);
  assert.equal(draw.requiresApproval, false);

  assert.match(formatActionSummary({ type: 'press_keys', keys: ['ctrl', 'shift', 'p'] }), /CTRL \+ SHIFT \+ P/);
});

test('validateBaseUrl enforces HTTPS except localhost loopback HTTP', () => {
  assert.equal(validateBaseUrl('https://api.openai.com/v1/').ok, true);
  assert.equal(validateBaseUrl('http://localhost:11434/v1', true).ok, true);
  assert.equal(validateBaseUrl('http://127.0.0.1:1234/v1', true).ok, true);
  assert.equal(validateBaseUrl('http://example.com/v1', true).ok, false);
  assert.equal(validateBaseUrl('not-a-url', true).ok, false);
});
