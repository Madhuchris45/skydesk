import { validateBaseUrl } from '../shared/providers';
import type { ToolConnector } from '../shared/types';

const BLOCKED_OVERRIDE_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);

function isValidHeaderName(name: string): boolean {
  const clean = name.trim();
  return /^[A-Za-z0-9-]+$/.test(clean) && !BLOCKED_OVERRIDE_HEADERS.has(clean.toLowerCase());
}

function isValidHeaderValue(val: string): boolean {
  return !/[\r\n]/.test(val);
}

export async function invokeToolConnector(
  connector: ToolConnector,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; status: number; body: string }> {
  const checked = validateBaseUrl(connector.url, true, true);
  if (!checked.ok || !checked.normalized) {
    throw new Error(`Invalid connector URL: ${checked.error}`);
  }

  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
  };

  if (connector.headers) {
    for (const [k, v] of Object.entries(connector.headers)) {
      const sv = String(v);
      if (isValidHeaderName(k) && isValidHeaderValue(sv)) headers[k.trim()] = sv;
    }
  }

  if (connector.apiKey) {
    const authHeader = (connector.authHeaderName || 'Authorization').trim();
    if (isValidHeaderName(authHeader) && isValidHeaderValue(connector.apiKey)) {
      headers[authHeader] =
        authHeader.toLowerCase() === 'authorization' && !/^Bearer\s+/i.test(connector.apiKey)
          ? `Bearer ${connector.apiKey}`
          : connector.apiKey;
    }
  }

  let url = checked.normalized;
  let body: string | undefined;

  if (connector.method === 'GET' || connector.method === 'DELETE') {
    const hashIdx = url.indexOf('#');
    const basePart = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
    const hashPart = hashIdx >= 0 ? url.slice(hashIdx) : '';
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(payload)) {
      params.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    }
    const qs = params.toString();
    url = qs ? `${basePart}${basePart.includes('?') ? '&' : '?'}${qs}${hashPart}` : url;
  } else {
    const hasCT = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
    if (!hasCT) headers['Content-Type'] = 'application/json';
    const serialized = JSON.stringify(payload);
    if (connector.bodyTemplate && connector.bodyTemplate.trim()) {
      // Function replacer prevents "$&" / "$$" special substitution bugs.
      body = connector.bodyTemplate.replaceAll('{{payload}}', () => serialized);
    } else {
      body = serialized;
    }
  }

  const res = await fetch(url, {
    method: connector.method,
    headers,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });

  if (res.status >= 300 && res.status < 400) {
    return { ok: false, status: res.status, body: `Redirect blocked for SSRF safety (Location: ${res.headers.get('location') ?? 'hidden'})` };
  }

  const text = await res.text().catch(() => '');
  return {
    ok: res.ok,
    status: res.status,
    body: text.slice(0, 4000),
  };
}
