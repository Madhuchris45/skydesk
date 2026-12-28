/**
 * Bidirectional PCM16 audio engine for realtime voice APIs (OpenAI Realtime 24kHz, Gemini Live 16kHz/24kHz)
 * plus RMS level calculation for the live HUD waveform.
 */
function floatTo16BitPCM(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToInt16(base64: string): Int16Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
}

export class RealtimeAudioEngine {
  private captureCtx: AudioContext | null = null;
  private playbackCtx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private nextPlayTime = 0;

  public async startMic(
    sampleRate: number,
    onChunk: (base64Pcm16: string, sampleRate: number) => void,
    onLevel: (level: number) => void
  ): Promise<void> {
    this.stopMic();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.captureCtx = new AudioContext({ sampleRate });
    const source = this.captureCtx.createMediaStreamSource(this.stream);
    this.processor = this.captureCtx.createScriptProcessor(2048, 1, 1);

    this.processor.onaudioprocess = (event) => {
      const data = event.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const rms = Math.sqrt(sum / Math.max(1, data.length));
      onLevel(Math.min(1, rms * 4.5));
      const pcm = floatTo16BitPCM(data);
      onChunk(int16ToBase64(pcm), this.captureCtx?.sampleRate ?? sampleRate);
    };

    source.connect(this.processor);
    this.processor.connect(this.captureCtx.destination);
  }

  public stopMic(): void {
    if (this.processor) {
      this.processor.disconnect();
      this.processor = null;
    }
    if (this.captureCtx) {
      void this.captureCtx.close();
      this.captureCtx = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
  }

  public playPcmChunk(base64Pcm: string, sampleRate = 24000): void {
    if (!this.playbackCtx || this.playbackCtx.state === 'closed') {
      this.playbackCtx = new AudioContext({ sampleRate });
      this.nextPlayTime = this.playbackCtx.currentTime;
    }
    const pcm = base64ToInt16(base64Pcm);
    if (pcm.length === 0) return;

    const buffer = this.playbackCtx.createBuffer(1, pcm.length, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) {
      channel[i] = pcm[i] / 0x8000;
    }

    const src = this.playbackCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.playbackCtx.destination);
    const now = this.playbackCtx.currentTime;
    const startAt = Math.max(now, this.nextPlayTime);
    src.start(startAt);
    this.nextPlayTime = startAt + buffer.duration;
  }

  public stopPlayback(): void {
    if (this.playbackCtx) {
      void this.playbackCtx.close();
      this.playbackCtx = null;
    }
    this.nextPlayTime = 0;
  }
}

export function speakFallbackText(text: string, lang = 'auto'): void {
  if (!('speechSynthesis' in window) || !text.trim()) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    if (lang && lang !== 'auto') utter.lang = lang;
    utter.rate = 1.08;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech synth errors
  }
}
