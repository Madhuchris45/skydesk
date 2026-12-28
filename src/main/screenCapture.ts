import { desktopCapturer, screen } from 'electron';
import crypto from 'node:crypto';
import type { MonitorDescriptor } from '../shared/types';

export interface CapturedFrame {
  base64: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  monitor: MonitorDescriptor;
  capturedAt: number;
  signature: string;
}

function fastFrameSignature(buf: Buffer): string {
  // Sample bytes evenly to detect UI changes cheaply without full pixel decoding.
  const h = crypto.createHash('sha1');
  h.update(String(buf.length));
  const step = Math.max(1, Math.floor(buf.length / 512));
  for (let i = 0; i < buf.length; i += step) {
    h.update(buf.subarray(i, Math.min(i + 4, buf.length)));
  }
  return h.digest('hex');
}

export class ScreenCaptureService {
  private lastSignature = '';

  public listMonitors(): MonitorDescriptor[] {
    const primaryId = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d, index) => ({
      index,
      name: d.label || `Display ${index + 1}`,
      x: Math.round(d.bounds.x * d.scaleFactor),
      y: Math.round(d.bounds.y * d.scaleFactor),
      width: Math.round(d.bounds.width * d.scaleFactor),
      height: Math.round(d.bounds.height * d.scaleFactor),
      primary: d.id === primaryId,
      dpi: Math.round(96 * d.scaleFactor),
      scaleFactor: d.scaleFactor,
    }));
  }

  public getActiveMonitor(selectedIndex: number): MonitorDescriptor {
    const monitors = this.listMonitors();
    if (selectedIndex >= 0 && selectedIndex < monitors.length) {
      return monitors[selectedIndex];
    }
    return monitors.find((m) => m.primary) ?? monitors[0];
  }

  public resetFrameDiff(): void {
    this.lastSignature = '';
  }

  /**
   * Captures a live frame strictly in memory (zero disk writes).
   * When skipIfUnchanged=true, returns null if screen matches previous frame to save API tokens.
   */
  public async captureFrame(
    selectedIndex: number,
    maxWidth = 1280,
    jpegQuality = 68,
    skipIfUnchanged = false
  ): Promise<CapturedFrame | null> {
    const monitor = this.getActiveMonitor(selectedIndex);
    const displays = screen.getAllDisplays();
    const targetDisplay =
      selectedIndex >= 0 && selectedIndex < displays.length
        ? displays[selectedIndex]
        : screen.getPrimaryDisplay();

    const aspect = targetDisplay.bounds.height / Math.max(1, targetDisplay.bounds.width);
    const thumbW = Math.min(maxWidth, Math.max(640, Math.round(monitor.width)));
    const thumbH = Math.max(360, Math.round(thumbW * aspect));

    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: thumbW, height: thumbH },
        fetchWindowIcons: false,
      });
      if (!sources.length) return null;

      const targetId = String(targetDisplay.id);
      const source = sources.find((s) => s.display_id === targetId) ?? sources[selectedIndex] ?? sources[0];
      if (!source || source.thumbnail.isEmpty()) return null;

      const jpegBuf = source.thumbnail.toJPEG(jpegQuality);
      const signature = fastFrameSignature(jpegBuf);
      if (skipIfUnchanged && signature === this.lastSignature) {
        return null;
      }
      this.lastSignature = signature;

      const size = source.thumbnail.getSize();
      return {
        base64: jpegBuf.toString('base64'),
        mimeType: 'image/jpeg',
        width: size.width,
        height: size.height,
        monitor,
        capturedAt: Date.now(),
        signature,
      };
    } catch {
      return null;
    }
  }

  /**
   * High-resolution zoomed crop using normalized 0..1000 coordinates so the AI can read tiny cells/buttons.
   */
  public async captureRegion(
    selectedIndex: number,
    normX: number,
    normY: number,
    normW: number,
    normH: number,
    jpegQuality = 85
  ): Promise<CapturedFrame | null> {
    const monitor = this.getActiveMonitor(selectedIndex);
    const displays = screen.getAllDisplays();
    const targetDisplay =
      selectedIndex >= 0 && selectedIndex < displays.length
        ? displays[selectedIndex]
        : screen.getPrimaryDisplay();

    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: Math.min(1920, monitor.width), height: Math.min(1080, monitor.height) },
        fetchWindowIcons: false,
      });
      if (!sources.length) return null;
      const targetId = String(targetDisplay.id);
      const source = sources.find((s) => s.display_id === targetId) ?? sources[selectedIndex] ?? sources[0];
      if (!source || source.thumbnail.isEmpty()) return null;

      const fullSize = source.thumbnail.getSize();
      const x = Math.max(0, Math.min(fullSize.width - 10, Math.round((normX / 1000) * fullSize.width)));
      const y = Math.max(0, Math.min(fullSize.height - 10, Math.round((normY / 1000) * fullSize.height)));
      const width = Math.max(20, Math.min(fullSize.width - x, Math.round((normW / 1000) * fullSize.width)));
      const height = Math.max(20, Math.min(fullSize.height - y, Math.round((normH / 1000) * fullSize.height)));

      const cropped = source.thumbnail.crop({ x, y, width, height });
      const jpegBuf = cropped.toJPEG(jpegQuality);
      return {
        base64: jpegBuf.toString('base64'),
        mimeType: 'image/jpeg',
        width,
        height,
        monitor,
        capturedAt: Date.now(),
        signature: fastFrameSignature(jpegBuf),
      };
    } catch {
      return null;
    }
  }
}
