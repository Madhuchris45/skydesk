import type { DesktopAction, SafetyAssessment, SafetyConfig, ToolConnector } from './types';

const DESTRUCTIVE_RE =
  /(?:\b(?:rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|rm\s+-r\s+-f|rmdir\s+\/s|remove-item[\s\S]*?-recurse|diskpart|cipher\s+\/w|reg\s+delete|bcdedit|shutdown\b|reboot\b|uninstall\b|delete\s+permanently|empty\s+recycle\s+bin|clear-recyclebin|format-volume|stop-computer|restart-computer)|(?:\bdel\b[^\n]*\s\/[fsq])|(?:\bformat\s+[a-z]:(?:\s|$|\/)))/i;

const MESSAGING_RE = /\b(send\b|post\b|publish\b|tweet\b|reply\b|forward\b|submit\b|email\b|message\b)\b/i;

const FINANCIAL_RE = /\b(pay\b|purchase\b|checkout\b|buy\s+now|transfer\s+money|wire\b|place\s+order|confirm\s+payment)\b/i;

const SYSTEM_RE =
  /(?:\b(?:powershell|pwsh|cmd\.exe|regedit|administrator|uac|firewall|netsh|taskkill|chmod|chown|sudo\b|set-executionpolicy|invoke-expression|iex\b|invoke-webrequest|iwr\b|-encodedcommand|-enc\b|certutil\b|mshta\b|rundll32\b)|\bcurl\b[\s\S]*\|)/i;

const UNSAFE_SCHEME_RE = /^(?:javascript|vbscript|data|file|ms-msdt|search-ms|mhtml|blob):/i;
const SHELL_META_RE = /(\$\(|\`|\$env:|[;&|<>])/i;

function normalizeTarget(raw: string): string {
  // Strip ASCII control chars & whitespace to block obfuscated schemes like "java\tscript:".
  return raw.replace(/[\u0000-\u0020\u007f]+/g, '');
}

export function isUnsafeOpenTarget(raw: string): { blocked: boolean; reason?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { blocked: true, reason: 'Target cannot be empty.' };
  const compact = normalizeTarget(trimmed);
  if (UNSAFE_SCHEME_RE.test(compact)) {
    return { blocked: true, reason: 'Blocked unsafe URI scheme.' };
  }
  if (/^\\\\/.test(trimmed) || /^\/\//.test(trimmed)) {
    return { blocked: true, reason: 'Blocked remote UNC network path.' };
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return { blocked: false };
  }
  if (SHELL_META_RE.test(trimmed)) {
    return { blocked: true, reason: 'Blocked shell metacharacters in launch target.' };
  }
  return { blocked: false };
}

function matchesBlockedWindow(title: string, patterns: string[]): string | null {
  const lower = title.toLowerCase();
  for (const pattern of patterns) {
    const clean = pattern.trim().toLowerCase();
    if (clean && lower.includes(clean)) return pattern;
  }
  return null;
}

export function assessActionSafety(
  action: DesktopAction,
  activeWindowTitle: string,
  config: SafetyConfig,
  connectors: ToolConnector[] = []
): SafetyAssessment {
  if (
    action.type === 'annotate' ||
    action.type === 'clear_annotations' ||
    action.type === 'set_overlay_style' ||
    action.type === 'speak_text' ||
    action.type === 'finish' ||
    action.type === 'wait' ||
    action.type === 'move' ||
    action.type === 'list_windows' ||
    action.type === 'zoom_region'
  ) {
    return { risk: 'low', requiresApproval: false };
  }

  // Sensitive window filter applies globally to active window AND focus/window target queries.
  const activeMatch = matchesBlockedWindow(activeWindowTitle, config.blockedWindowTitlePatterns);
  if (activeMatch) {
    return {
      risk: 'high',
      requiresApproval: true,
      category: 'blocked_window',
      reason: `Active window matches sensitive app filter ("${activeMatch}")`,
    };
  }
  if (action.type === 'focus_window' || action.type === 'window_action') {
    const queryMatch = matchesBlockedWindow(action.query, config.blockedWindowTitlePatterns);
    if (queryMatch) {
      return {
        risk: 'high',
        requiresApproval: true,
        category: 'blocked_window',
        reason: `Target window matches sensitive app filter ("${queryMatch}")`,
      };
    }
  }

  if (action.type === 'call_connector') {
    const match = connectors.find((c) => c.name.toLowerCase() === action.connectorName.toLowerCase());
    if (!match) {
      return { risk: 'medium', requiresApproval: true, category: 'connector', reason: `Unknown connector "${action.connectorName}"` };
    }
    if (match.requiresApproval || match.method === 'DELETE') {
      return {
        risk: match.method === 'DELETE' ? 'high' : 'medium',
        requiresApproval: true,
        category: 'connector',
        reason: `External connector call: ${match.method} ${match.name}`,
      };
    }
    return { risk: 'low', requiresApproval: false };
  }

  if (action.type === 'run_command') {
    if (DESTRUCTIVE_RE.test(action.command)) {
      return {
        risk: 'high',
        requiresApproval: true,
        category: 'command',
        reason: 'Command contains potentially destructive system operations.',
      };
    }
    if (config.requireApprovalForCommands || SYSTEM_RE.test(action.command)) {
      return {
        risk: 'medium',
        requiresApproval: true,
        category: 'command',
        reason: `Shell command requested (${action.shell ?? 'powershell'}).`,
      };
    }
    return { risk: 'low', requiresApproval: false };
  }

  if (action.type === 'open_app_or_url') {
    const check = isUnsafeOpenTarget(action.target);
    if (check.blocked) {
      return { risk: 'high', requiresApproval: true, category: 'system', reason: check.reason };
    }
    if (/^https?:\/\//i.test(action.target.trim())) {
      return { risk: 'low', requiresApproval: false };
    }
    if (config.requireApprovalForCommands) {
      return { risk: 'medium', requiresApproval: true, category: 'system', reason: `Launch local app or file: "${action.target}"` };
    }
    return { risk: 'low', requiresApproval: false };
  }

  if (action.type === 'window_action' && action.action === 'close' && config.requireApprovalForSensitiveActions) {
    return { risk: 'medium', requiresApproval: true, category: 'destructive', reason: `Close window matching "${action.query}"` };
  }

  if (!config.requireApprovalForSensitiveActions && !config.requireApprovalForHotkeys) {
    return { risk: 'low', requiresApproval: false };
  }

  if (action.type === 'type_text' && config.requireApprovalForSensitiveActions) {
    if (DESTRUCTIVE_RE.test(action.text)) {
      return { risk: 'high', requiresApproval: true, category: 'destructive', reason: 'Text appears to contain a destructive delete/system command.' };
    }
    if (SYSTEM_RE.test(action.text)) {
      return { risk: 'medium', requiresApproval: true, category: 'system', reason: 'Text appears to run a privileged system or shell command.' };
    }
  }

  if (action.type === 'press_keys') {
    const keys = new Set(action.keys.map((k) => k.toLowerCase()));
    const hasShift = keys.has('shift') || keys.has('lshift') || keys.has('rshift');
    const hasDel = keys.has('del') || keys.has('delete');
    const hasAlt = keys.has('alt') || keys.has('lalt') || keys.has('ralt');
    const hasF4 = keys.has('f4');
    if (config.requireApprovalForSensitiveActions && ((hasShift && hasDel) || (hasAlt && hasF4))) {
      return {
        risk: 'high',
        requiresApproval: true,
        category: 'destructive',
        reason: `Potentially destructive shortcut (${action.keys.map((k) => k.toUpperCase()).join('+')}).`,
      };
    }
    if (config.requireApprovalForHotkeys && action.keys.length > 1) {
      return {
        risk: 'medium',
        requiresApproval: true,
        category: 'system',
        reason: `Hotkey requested (${action.keys.map((k) => k.toUpperCase()).join('+')}).`,
      };
    }
  }

  if ((action.type === 'click' || action.type === 'drag') && config.requireApprovalForSensitiveActions) {
    const reasonText = action.reason ?? '';
    if (FINANCIAL_RE.test(reasonText)) {
      return { risk: 'high', requiresApproval: true, category: 'financial', reason: `Action appears financial: "${reasonText}"` };
    }
    if (DESTRUCTIVE_RE.test(reasonText)) {
      return { risk: 'high', requiresApproval: true, category: 'destructive', reason: `Action appears destructive: "${reasonText}"` };
    }
    if (MESSAGING_RE.test(reasonText)) {
      return { risk: 'medium', requiresApproval: true, category: 'messaging', reason: `Action may send or publish content: "${reasonText}"` };
    }
  }

  return { risk: 'low', requiresApproval: false };
}

export function formatActionSummary(action: DesktopAction): string {
  switch (action.type) {
    case 'click':
      return `${action.clicks === 2 ? 'Double-click' : action.clicks === 3 ? 'Triple-click' : 'Click'} (${action.button ?? 'left'}) at ${Math.round(action.x)}, ${Math.round(action.y)}${action.reason ? ` — ${action.reason}` : ''}`;
    case 'move':
      return `Move cursor to ${Math.round(action.x)}, ${Math.round(action.y)}`;
    case 'drag':
      return `Drag (${Math.round(action.x)}, ${Math.round(action.y)}) → (${Math.round(action.endX)}, ${Math.round(action.endY)})${action.reason ? ` — ${action.reason}` : ''}`;
    case 'scroll':
      return `Scroll ${action.deltaY < 0 ? 'down' : 'up'} (${Math.abs(action.deltaY)} ticks)${action.reason ? ` — ${action.reason}` : ''}`;
    case 'type_text':
      return `Type "${action.text.length > 48 ? action.text.slice(0, 48) + '…' : action.text}"`;
    case 'press_keys':
      return `Press ${action.keys.map((k) => k.toUpperCase()).join(' + ')}`;
    case 'key_hold':
      return `Key ${action.state.toUpperCase()}: ${action.key.toUpperCase()}`;
    case 'list_windows':
      return 'List visible desktop windows';
    case 'focus_window':
      return `Focus window "${action.query}"`;
    case 'window_action':
      return `${action.action.toUpperCase()} window "${action.query}"`;
    case 'clipboard_read':
      return 'Read clipboard text';
    case 'clipboard_write':
      return `Copy to clipboard (${action.text.length} chars)`;
    case 'zoom_region':
      return `Zoom inspect (${Math.round(action.x)}, ${Math.round(action.y)}, ${Math.round(action.width)}×${Math.round(action.height)})`;
    case 'open_app_or_url':
      return `Open "${action.target}"`;
    case 'run_command':
      return `Run (${action.shell ?? 'powershell'}): ${action.command.length > 80 ? action.command.slice(0, 80) + '…' : action.command}`;
    case 'call_connector':
      return `Connector "${action.connectorName}"`;
    case 'annotate':
      return `Draw ${action.shape}${action.label ? `: "${action.label}"` : ''} at ${Math.round(action.x)}, ${Math.round(action.y)}`;
    case 'set_overlay_style':
      return 'Updated overlay note colors';
    case 'clear_annotations':
      return action.id ? 'Cleared annotation' : 'Cleared all annotations';
    case 'speak_text':
      return action.text;
    case 'wait':
      return `Wait ${action.ms}ms${action.reason ? ` — ${action.reason}` : ''}`;
    case 'finish':
      return `Finished: ${action.summary}`;
  }
}
