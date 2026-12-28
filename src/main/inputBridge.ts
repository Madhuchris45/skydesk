import { app } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { ActionSpeed, MonitorDescriptor, MouseButton, WindowDescriptor } from '../shared/types';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface DaemonResponse {
  id?: number;
  event?: string;
  ok: boolean;
  error?: string;
  data?: unknown;
}

function resolveBinaryName(): string {
  return process.arch === 'arm64' ? 'skydesk-input-arm64.exe' : 'skydesk-input-x64.exe';
}

function resolveBinaryPath(): string | null {
  if (process.platform !== 'win32') return null;
  const binName = resolveBinaryName();
  const candidates = [
    path.join(process.resourcesPath ?? '', 'bin', binName),
    path.join(app.getAppPath(), 'bin', binName),
    path.join(process.cwd(), 'bin', binName),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

export class InputBridge extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private available = false;
  private simCursor = { x: 640, y: 360 };
  private simClipboard = '';

  public isAvailable(): boolean {
    return this.available;
  }

  public getArchLabel(): string {
    return `${process.platform}/${process.arch}`;
  }

  public async start(): Promise<void> {
    const binPath = resolveBinaryPath();
    if (!binPath) {
      this.available = false;
      return;
    }

    try {
      this.proc = spawn(binPath, [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.available = true;

      const rl = readline.createInterface({ input: this.proc.stdout });
      rl.on('line', (line) => {
        if (!line.trim()) return;
        try {
          const msg = JSON.parse(line) as DaemonResponse;
          if (msg.event === 'kill_switch') {
            this.emit('kill_switch', msg.data);
            return;
          }
          if (msg.event === 'user_takeover') {
            this.emit('user_takeover', msg.data);
            return;
          }
          if (msg.event === 'ready') {
            this.emit('ready', msg.data);
            return;
          }
          if (typeof msg.id === 'number') {
            const call = this.pending.get(msg.id);
            if (!call) return;
            this.pending.delete(msg.id);
            clearTimeout(call.timer);
            if (msg.ok) call.resolve(msg.data);
            else call.reject(new Error(msg.error || 'Input daemon error'));
          }
        } catch {
          // ignore malformed output line
        }
      });

      this.proc.on('exit', () => {
        this.available = false;
        this.proc = null;
        for (const call of this.pending.values()) {
          clearTimeout(call.timer);
          call.reject(new Error('Input daemon exited'));
        }
        this.pending.clear();
      });

      this.proc.on('error', () => {
        this.available = false;
        this.proc = null;
      });
    } catch {
      this.available = false;
      this.proc = null;
    }
  }

  public stop(): void {
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
    this.available = false;
  }

  private send(cmd: Record<string, unknown>, timeoutMs = 8000): Promise<unknown> {
    if (!this.proc || !this.available) return Promise.resolve(null);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Input command timeout: ${String(cmd.cmd)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc!.stdin.write(JSON.stringify({ id, ...cmd }) + '\n');
    });
  }

  public async getMonitors(): Promise<MonitorDescriptor[] | null> {
    if (!this.available) return null;
    const data = await this.send({ cmd: 'monitors' });
    return Array.isArray(data) ? (data as MonitorDescriptor[]) : null;
  }

  public async getActiveWindowTitle(): Promise<string> {
    if (!this.available) return 'Simulator Desktop';
    try {
      const data = (await this.send({ cmd: 'active_window' }, 2000)) as { title?: string } | null;
      return data?.title ?? '';
    } catch {
      return '';
    }
  }

  public async listWindows(): Promise<WindowDescriptor[]> {
    if (!this.available) {
      return [
        { hwnd: '0x1001', title: 'Simulator Desktop', class: 'SimClass', x: 0, y: 0, width: 1920, height: 1080, minimized: false, active: true },
        { hwnd: '0x1002', title: 'Excel — Q4_Report.xlsx', class: 'XLMAIN', x: 80, y: 60, width: 1400, height: 850, minimized: false, active: false },
      ];
    }
    const data = await this.send({ cmd: 'list_windows' });
    return Array.isArray(data) ? (data as WindowDescriptor[]) : [];
  }

  public async focusWindow(query: string): Promise<WindowDescriptor | null> {
    if (!this.available) return null;
    const data = await this.send({ cmd: 'focus_window', query });
    return (data as WindowDescriptor) ?? null;
  }

  public async windowAction(query: string, action: 'minimize' | 'maximize' | 'restore' | 'close'): Promise<void> {
    if (!this.available) return;
    await this.send({ cmd: 'window_action', query, action });
  }

  public async getClipboardText(): Promise<string> {
    if (!this.available) return this.simClipboard;
    const data = (await this.send({ cmd: 'get_clipboard' })) as { text?: string } | null;
    return data?.text ?? '';
  }

  public async setClipboardText(text: string): Promise<void> {
    this.simClipboard = text;
    if (!this.available) return;
    await this.send({ cmd: 'set_clipboard', text });
  }

  public async move(x: number, y: number, speed: ActionSpeed): Promise<void> {
    this.simCursor = { x, y };
    if (!this.available) return;
    await this.send({ cmd: 'move', x, y, speed });
  }

  public async click(x: number, y: number, button: MouseButton, clicks: number, speed: ActionSpeed): Promise<void> {
    this.simCursor = { x, y };
    if (!this.available) return;
    await this.send({ cmd: 'click', x, y, button, clicks, speed });
  }

  public async drag(x: number, y: number, endX: number, endY: number, button: MouseButton, speed: ActionSpeed): Promise<void> {
    this.simCursor = { x: endX, y: endY };
    if (!this.available) return;
    await this.send({ cmd: 'drag', x, y, endX, endY, button, speed });
  }

  public async scroll(x: number | undefined, y: number | undefined, deltaX: number, deltaY: number): Promise<void> {
    if (!this.available) return;
    await this.send({ cmd: 'scroll', x: x ?? this.simCursor.x, y: y ?? this.simCursor.y, deltaX, deltaY });
  }

  public async typeText(text: string): Promise<void> {
    if (!this.available) return;
    await this.send({ cmd: 'type', text }, 20000);
  }

  public async pressKeys(keys: string[]): Promise<void> {
    if (!this.available) return;
    await this.send({ cmd: 'key', keys });
  }

  public async keyHold(key: string, state: 'down' | 'up'): Promise<void> {
    if (!this.available) return;
    await this.send({ cmd: state === 'down' ? 'key_down' : 'key_up', keys: [key] });
  }
}
