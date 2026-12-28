import type { DesktopAction, ToolConnector } from './types';

export interface UnifiedToolSchema {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const SYSTEM_PROMPT_TEMPLATE = `You are SkyDesk, a real-time desktop automation and screen-guidance assistant on Windows with full Skydive-class capabilities.

COORDINATE SYSTEM:
- All x, y coordinates are NORMALIZED from 0 to 1000 across the currently shared display:
  (0, 0) is top-left, (1000, 1000) is bottom-right, (500, 500) is center.
- Every tool call maps automatically to the user's exact DPI-scaled physical monitor pixels.

CORE BEHAVIOR:
1. Guidance vs Execution:
   - If the user asks "where is...", "how do I...", or wants guidance, draw on screen using \`annotate\` (circle, rect, arrow, pointer, or note) and explain briefly — do NOT click unless asked.
   - If the user asks you to perform a task, execute it swiftly and accurately across any app (browser, Excel, Explorer, VS Code, email, Photoshop, terminal, settings).
2. Read small text accurately: use \`zoom_region\` when spreadsheet cells, tiny buttons, or dense UI labels are hard to read.
3. Prefer fast native primitives when reliable: \`list_windows\`, \`focus_window\`, \`clipboard_read\`, \`clipboard_write\`, \`open_app_or_url\`, and \`run_command\` (PowerShell/cmd, automatically safety-gated for the user).
4. Multilingual mastery: Understand and reply in the user's spoken or typed language (any language worldwide, including English, Telugu, Hindi, Tamil, Spanish, Arabic, Chinese, Japanese, etc.), and use \`type_text\` for full Unicode scripts.
5. Verify visually after actions and call \`clear_annotations\` when guidance marks are no longer needed, then \`finish\` when done.
6. NEVER attempt to bypass OS security prompts, read passwords, or hide risky actions — state your intent clearly before sending messages, deleting files, running commands, or making payments.`;

export const SKYDESK_TOOLS: UnifiedToolSchema[] = [
  {
    name: 'mouse_click',
    description: 'Move the cursor and click on a screen location using normalized 0..1000 coordinates.',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Horizontal coordinate (0=left, 1000=right)' },
        y: { type: 'number', description: 'Vertical coordinate (0=top, 1000=bottom)' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        clicks: { type: 'number', description: '1=single, 2=double, 3=triple click' },
        reason: { type: 'string', description: 'Short plain-language reason for this click' },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'mouse_move',
    description: 'Hover/move the cursor without clicking (normalized 0..1000).',
    parameters: {
      type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' } },
      required: ['x', 'y'],
    },
  },
  {
    name: 'mouse_drag',
    description: 'Press and drag from (x, y) to (endX, endY) using normalized 0..1000 coordinates.',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        endX: { type: 'number' },
        endY: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        reason: { type: 'string' },
      },
      required: ['x', 'y', 'endX', 'endY'],
    },
  },
  {
    name: 'scroll',
    description: 'Scroll vertically or horizontally. Positive deltaY scrolls UP, negative scrolls DOWN.',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        deltaX: { type: 'number' },
        deltaY: { type: 'number' },
        reason: { type: 'string' },
      },
      required: ['deltaY'],
    },
  },
  {
    name: 'type_text',
    description: 'Type any Unicode text into the focused field (supports all world scripts including Telugu, Hindi, Arabic, CJK, emoji, and newlines).',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['text'],
    },
  },
  {
    name: 'press_keys',
    description: 'Press a keyboard key or shortcut combination, e.g. ["ctrl","l"], ["enter"], ["win","s"], ["alt","tab"].',
    parameters: {
      type: 'object',
      properties: {
        keys: { type: 'array', items: { type: 'string' } },
        reason: { type: 'string' },
      },
      required: ['keys'],
    },
  },
  {
    name: 'key_hold',
    description: 'Hold down or release a modifier/key (useful for Shift+click or drag workflows).',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        state: { type: 'string', enum: ['down', 'up'] },
      },
      required: ['key', 'state'],
    },
  },
  {
    name: 'list_windows',
    description: 'List all visible Windows desktop windows with HWND ID, title, bounds, minimized state, and active status.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'focus_window',
    description: 'Bring a window to the front by title substring or HWND hex ID (restores if minimized).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    name: 'window_action',
    description: 'Minimize, maximize, restore, or close a desktop window by title substring or HWND.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        action: { type: 'string', enum: ['minimize', 'maximize', 'restore', 'close'] },
        reason: { type: 'string' },
      },
      required: ['query', 'action'],
    },
  },
  {
    name: 'clipboard_read',
    description: 'Read current Unicode text from the Windows clipboard.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'clipboard_write',
    description: 'Write Unicode text to the Windows clipboard (fast alternative for pasting long text).',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['text'],
    },
  },
  {
    name: 'zoom_region',
    description: 'Capture a zoomed high-resolution close-up of a screen region (0..1000) to inspect tiny text or buttons.',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Top-left X (0..1000)' },
        y: { type: 'number', description: 'Top-left Y (0..1000)' },
        width: { type: 'number', description: 'Width (0..1000)' },
        height: { type: 'number', description: 'Height (0..1000)' },
        reason: { type: 'string' },
      },
      required: ['x', 'y', 'width', 'height'],
    },
  },
  {
    name: 'open_app_or_url',
    description: 'Open an HTTPS/HTTP URL in the default browser or launch a Windows app/file path (safety-checked).',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'URL (e.g. https://mail.google.com) or app name/path (e.g. notepad, calc, code)' },
        reason: { type: 'string' },
      },
      required: ['target'],
    },
  },
  {
    name: 'run_command',
    description: 'Execute a Windows PowerShell or CMD command (always safety-gated for user review unless disabled).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        shell: { type: 'string', enum: ['powershell', 'cmd'] },
        reason: { type: 'string' },
      },
      required: ['command'],
    },
  },
  {
    name: 'call_connector',
    description: 'Invoke a user-configured external API/webhook connector by name with a JSON payload.',
    parameters: {
      type: 'object',
      properties: {
        connectorName: { type: 'string' },
        payload: { type: 'object' },
        reason: { type: 'string' },
      },
      required: ['connectorName', 'payload'],
    },
  },
  {
    name: 'annotate',
    description: 'Draw an on-screen visual guide, pointer, circle, box, arrow, or floating note on top of the user screen.',
    parameters: {
      type: 'object',
      properties: {
        shape: { type: 'string', enum: ['circle', 'rect', 'arrow', 'pointer', 'note'] },
        x: { type: 'number' },
        y: { type: 'number' },
        x2: { type: 'number' },
        y2: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        label: { type: 'string' },
        textColor: { type: 'string' },
        bgColor: { type: 'string' },
      },
      required: ['shape', 'x', 'y'],
    },
  },
  {
    name: 'set_overlay_style',
    description: 'Change the color of SkyDesk on-screen text notes, backgrounds, or accent markings.',
    parameters: {
      type: 'object',
      properties: {
        textColor: { type: 'string' },
        backgroundColor: { type: 'string' },
        accentColor: { type: 'string' },
      },
    },
  },
  {
    name: 'clear_annotations',
    description: 'Clear one annotation by id, or clear all annotations when id is omitted.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
    },
  },
  {
    name: 'wait',
    description: 'Wait for an app or webpage to finish loading (100 to 5000 ms).',
    parameters: {
      type: 'object',
      properties: { ms: { type: 'number' }, reason: { type: 'string' } },
      required: ['ms'],
    },
  },
  {
    name: 'finish',
    description: 'Signal that the requested task is completed and report a concise summary.',
    parameters: {
      type: 'object',
      properties: { summary: { type: 'string' } },
      required: ['summary'],
    },
  },
];

function clampNorm(v: unknown, fallback = 500): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(0, Math.min(1000, n));
}

export function buildConnectorCatalogPrompt(connectors: ToolConnector[]): string {
  const enabled = connectors.filter((c) => c.enabled);
  if (!enabled.length) return '';
  const lines = enabled.map((c) => `- "${c.name}" (${c.method} ${c.url}): ${c.description}`);
  return `\nUSER EXTERNAL CONNECTORS (invoke via \`call_connector\`):\n${lines.join('\n')}`;
}

export function parseToolCallToAction(name: string, args: Record<string, unknown>): DesktopAction | null {
  switch (name) {
    case 'mouse_click':
      return {
        type: 'click',
        x: clampNorm(args.x),
        y: clampNorm(args.y),
        button: args.button === 'right' || args.button === 'middle' ? args.button : 'left',
        clicks: typeof args.clicks === 'number' ? Math.max(1, Math.min(3, Math.round(args.clicks))) : 1,
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'mouse_move':
      return { type: 'move', x: clampNorm(args.x), y: clampNorm(args.y) };
    case 'mouse_drag':
      return {
        type: 'drag',
        x: clampNorm(args.x),
        y: clampNorm(args.y),
        endX: clampNorm(args.endX),
        endY: clampNorm(args.endY),
        button: args.button === 'right' || args.button === 'middle' ? args.button : 'left',
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'scroll':
      return {
        type: 'scroll',
        x: typeof args.x === 'number' ? clampNorm(args.x) : undefined,
        y: typeof args.y === 'number' ? clampNorm(args.y) : undefined,
        deltaX: typeof args.deltaX === 'number' ? Math.round(args.deltaX) : 0,
        deltaY: typeof args.deltaY === 'number' ? Math.round(args.deltaY) : -4,
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'type_text':
      return {
        type: 'type_text',
        text: typeof args.text === 'string' ? args.text : '',
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'press_keys':
      return {
        type: 'press_keys',
        keys: Array.isArray(args.keys) ? args.keys.map((k) => String(k)).filter(Boolean) : [],
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'key_hold':
      return {
        type: 'key_hold',
        key: String(args.key || ''),
        state: args.state === 'up' ? 'up' : 'down',
      };
    case 'list_windows':
      return { type: 'list_windows' };
    case 'focus_window':
      return {
        type: 'focus_window',
        query: String(args.query || ''),
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'window_action': {
      const act = args.action;
      const valid = act === 'minimize' || act === 'maximize' || act === 'restore' || act === 'close';
      return {
        type: 'window_action',
        query: String(args.query || ''),
        action: valid ? act : 'restore',
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    }
    case 'clipboard_read':
      return { type: 'clipboard_read' };
    case 'clipboard_write':
      return {
        type: 'clipboard_write',
        text: typeof args.text === 'string' ? args.text : '',
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'zoom_region':
      return {
        type: 'zoom_region',
        x: clampNorm(args.x, 0),
        y: clampNorm(args.y, 0),
        width: Math.max(40, Math.min(1000, typeof args.width === 'number' ? args.width : 250)),
        height: Math.max(40, Math.min(1000, typeof args.height === 'number' ? args.height : 200)),
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'open_app_or_url':
      return {
        type: 'open_app_or_url',
        target: String(args.target || ''),
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'run_command':
      return {
        type: 'run_command',
        command: String(args.command || ''),
        shell: args.shell === 'cmd' ? 'cmd' : 'powershell',
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'call_connector':
      return {
        type: 'call_connector',
        connectorName: String(args.connectorName || ''),
        payload: args.payload && typeof args.payload === 'object' ? (args.payload as Record<string, unknown>) : {},
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'annotate': {
      const shape = args.shape;
      const valid =
        shape === 'circle' || shape === 'rect' || shape === 'arrow' || shape === 'pointer' || shape === 'note' || shape === 'zoom';
      return {
        type: 'annotate',
        shape: valid ? shape : 'pointer',
        x: clampNorm(args.x),
        y: clampNorm(args.y),
        x2: typeof args.x2 === 'number' ? clampNorm(args.x2) : undefined,
        y2: typeof args.y2 === 'number' ? clampNorm(args.y2) : undefined,
        width: typeof args.width === 'number' ? Math.max(16, Math.min(1000, args.width)) : undefined,
        height: typeof args.height === 'number' ? Math.max(16, Math.min(1000, args.height)) : undefined,
        label: typeof args.label === 'string' ? args.label : undefined,
        textColor: typeof args.textColor === 'string' ? args.textColor : undefined,
        bgColor: typeof args.bgColor === 'string' ? args.bgColor : undefined,
      };
    }
    case 'set_overlay_style':
      return {
        type: 'set_overlay_style',
        textColor: typeof args.textColor === 'string' ? args.textColor : undefined,
        backgroundColor: typeof args.backgroundColor === 'string' ? args.backgroundColor : undefined,
        accentColor: typeof args.accentColor === 'string' ? args.accentColor : undefined,
      };
    case 'clear_annotations':
      return { type: 'clear_annotations', id: typeof args.id === 'string' ? args.id : undefined };
    case 'wait':
      return {
        type: 'wait',
        ms: typeof args.ms === 'number' ? Math.max(100, Math.min(5000, Math.round(args.ms))) : 500,
        reason: typeof args.reason === 'string' ? args.reason : undefined,
      };
    case 'finish':
      return {
        type: 'finish',
        summary: typeof args.summary === 'string' ? args.summary : 'Task completed.',
      };
    default:
      return null;
  }
}

export function normToPixel(
  normX: number,
  normY: number,
  monitor: { x: number; y: number; width: number; height: number }
): { x: number; y: number } {
  const cx = Math.max(0, Math.min(1000, normX));
  const cy = Math.max(0, Math.min(1000, normY));
  return {
    x: Math.round(monitor.x + (cx / 1000) * Math.max(1, monitor.width - 1)),
    y: Math.round(monitor.y + (cy / 1000) * Math.max(1, monitor.height - 1)),
  };
}

export function toOpenAITools() {
  return SKYDESK_TOOLS.map((t) => ({
    type: 'function' as const,
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}

export function toOpenAIChatTools() {
  return SKYDESK_TOOLS.map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

export function toAnthropicTools() {
  return SKYDESK_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}

export function toGeminiFunctionDeclarations() {
  return SKYDESK_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}
