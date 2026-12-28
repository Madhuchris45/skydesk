import { validateBaseUrl } from '../../shared/providers';

export interface WhisperTranscribeOptions {
  baseUrl: string;
  apiKey: string;
  model?: string;
  language?: string;
  audioBase64: string;
  mimeType: string;
}

export async function transcribeWithWhisper(opts: WhisperTranscribeOptions): Promise<string> {
  const checked = validateBaseUrl(opts.baseUrl, true);
  if (!checked.ok || !checked.normalized) throw new Error(checked.error || 'Invalid Whisper URL');

  const bytes = Buffer.from(opts.audioBase64, 'base64');
  if (bytes.byteLength === 0) return '';

  const ext = opts.mimeType.includes('wav') ? 'wav' : opts.mimeType.includes('ogg') ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: opts.mimeType }), `speech.${ext}`);
  form.append('model', opts.model || 'whisper-1');
  if (opts.language && opts.language !== 'auto') {
    form.append('language', opts.language.split('-')[0]);
  }

  const headers: Record<string, string> = {};
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;

  const res = await fetch(`${checked.normalized}/audio/transcriptions`, {
    method: 'POST',
    headers,
    body: form,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Whisper HTTP ${res.status}: ${body.slice(0, 180)}`);
  }
  const json = (await res.json()) as { text?: string };
  return (json.text ?? '').trim();
}
