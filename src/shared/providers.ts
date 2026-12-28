import type { AppSettings, CustomConnectorTemplate, ProviderId, ProviderPreset } from './types';

export const PROVIDER_PRESETS: Record<ProviderId, ProviderPreset> = {
  openai: {
    id: 'openai',
    name: 'OpenAI',
    tagline: 'Realtime voice + vision streaming (WebSocket) or GPT-6 vision tool loop',
    defaultBaseUrl: 'https://api.openai.com/v1',
    supportsRealtimeVoice: true,
    supportsModelListing: true,
    recommendedRealtimeModel: 'gpt-realtime-2.1',
    recommendedVisionModel: 'gpt-6.2-sol',
    models: [
      { id: 'gpt-realtime-2.1', label: 'GPT-Realtime-2.1', mode: 'realtime', note: 'Live audio + vision streaming' },
      { id: 'gpt-realtime-2.1-mini', label: 'GPT-Realtime-2.1 Mini', mode: 'realtime', note: 'Lower-cost realtime' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', mode: 'turn-based', note: 'Balanced vision + computer actions' },
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', mode: 'turn-based', note: 'Highest accuracy reasoning' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', mode: 'turn-based', note: 'Computer-use tuned model' },
    ],
    apiKeyPlaceholder: 'sk-proj-...',
    apiKeyHelpUrl: 'https://platform.openai.com/api-keys',
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    tagline: 'Gemini Live BidiGenerateContent WebSocket (native audio + live JPEG frames)',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    supportsRealtimeVoice: true,
    supportsModelListing: true,
    recommendedRealtimeModel: 'gemini-3.8-live',
    recommendedVisionModel: 'gemini-3.8-flash',
    models: [
      { id: 'gemini-3.8-live', label: 'Gemini 3.8 Live', mode: 'realtime', note: 'Lowest-latency native live voice + vision' },
      { id: 'gemini-3.8-live-extended-thinking', label: 'Gemini 3.8 Live (Thinking)', mode: 'realtime', note: 'Reasons aloud on multi-step tasks' },
      { id: 'gemini-3.1-flash-live-preview', label: 'Gemini 3.1 Flash Live', mode: 'realtime', note: 'Fast preview live model' },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', mode: 'turn-based', note: 'Fast vision + tool calling' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', mode: 'turn-based', note: 'High-speed Gemini 4' },
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', mode: 'turn-based', note: 'Flagship complex reasoning' },
    ],
    apiKeyPlaceholder: 'AIza...',
    apiKeyHelpUrl: 'https://aistudio.google.com/apikey',
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic Claude',
    tagline: 'Messages API precision vision + computer actions (STT/TTS voice supported)',
    defaultBaseUrl: 'https://api.anthropic.com',
    supportsRealtimeVoice: false,
    supportsModelListing: true,
    recommendedVisionModel: 'claude-sonnet-5-6',
    models: [
      { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', mode: 'turn-based', note: 'Fast desktop automation & forms' },
      { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', mode: 'turn-based', note: 'Deep multi-step reasoning' },
    ],
    apiKeyPlaceholder: 'sk-ant-...',
    apiKeyHelpUrl: 'https://console.anthropic.com/settings/keys',
  },
  custom: {
    id: 'custom',
    name: 'Custom / Local (OpenAI-Compatible)',
    tagline: 'Ollama, LM Studio, OpenRouter, vLLM, or any OpenAI Chat Completions endpoint',
    defaultBaseUrl: 'http://localhost:11434/v1',
    supportsRealtimeVoice: false,
    supportsModelListing: true,
    recommendedVisionModel: 'qwen2.5-vl:7b',
    models: [
      { id: 'qwen2.5-vl:7b', label: 'Qwen 2.5 VL 7B (Ollama)', mode: 'turn-based', note: 'Local offline vision model' },
      { id: 'openai/gpt-6.2-sol', label: 'OpenRouter: GPT-6.2 Sol', mode: 'turn-based', note: 'Via OpenRouter URL' },
      { id: 'anthropic/claude-sonnet-5-6', label: 'OpenRouter: Claude Sonnet 5.6', mode: 'turn-based', note: 'Via OpenRouter URL' },
    ],
    apiKeyPlaceholder: 'Optional for local servers (e.g. ollama)',
    apiKeyHelpUrl: 'https://openrouter.ai/keys',
  },
};

export const CUSTOM_CONNECTOR_TEMPLATES: CustomConnectorTemplate[] = [
  {
    id: 'openrouter',
    name: 'OpenRouter (Any Model)',
    protocol: 'openai-chat',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-6.2-sol',
    placeholder: 'sk-or-v1-...',
    helpUrl: 'https://openrouter.ai/keys',
    note: 'Access 100+ vision & agent models with one API key.',
  },
  {
    id: 'groq',
    name: 'Groq (Ultra-Fast)',
    protocol: 'openai-chat',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'meta-llama/llama-4-scout-17b-16e-instruct',
    placeholder: 'gsk_...',
    helpUrl: 'https://console.groq.com/keys',
    note: 'Ultra-low latency OpenAI-compatible inference.',
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    protocol: 'openai-chat',
    baseUrl: 'https://api.x.ai/v1',
    model: 'grok-4-vision',
    placeholder: 'xai-...',
    helpUrl: 'https://console.x.ai/',
    note: 'Connect any xAI Grok API key.',
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    protocol: 'openai-chat',
    baseUrl: 'https://api.mistral.ai/v1',
    model: 'pixtral-large-latest',
    placeholder: 'Mistral API key',
    helpUrl: 'https://console.mistral.ai/api-keys/',
    note: 'Pixtral vision + tool calling.',
  },
  {
    id: 'together',
    name: 'Together AI',
    protocol: 'openai-chat',
    baseUrl: 'https://api.together.xyz/v1',
    model: 'Qwen/Qwen2.5-VL-72B-Instruct',
    placeholder: 'Together API key',
    helpUrl: 'https://api.together.ai/settings/api-keys',
    note: 'Hosted open-weight vision models.',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai-chat',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    placeholder: 'sk-...',
    helpUrl: 'https://platform.deepseek.com/api_keys',
    note: 'Connect DeepSeek API key.',
  },
  {
    id: 'azure',
    name: 'Azure OpenAI',
    protocol: 'openai-chat',
    baseUrl: 'https://YOUR-RESOURCE.openai.azure.com/openai/deployments/YOUR-DEPLOYMENT',
    model: 'gpt-6.2-sol',
    authHeaderName: 'api-key',
    placeholder: 'Azure api-key',
    helpUrl: 'https://portal.azure.com/',
    note: 'Uses Azure api-key header authentication.',
  },
  {
    id: 'ollama',
    name: 'Ollama (Local / Offline)',
    protocol: 'openai-chat',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5-vl:7b',
    placeholder: 'No key needed locally',
    helpUrl: 'https://ollama.com/',
    note: '100% private local PC automation.',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio (Local)',
    protocol: 'openai-chat',
    baseUrl: 'http://localhost:1234/v1',
    model: 'local-model',
    placeholder: 'Optional local key',
    helpUrl: 'https://lmstudio.ai/',
    note: 'Connect local LM Studio server.',
  },
  {
    id: 'anthropic-compat',
    name: 'Anthropic Proxy / Gateway',
    protocol: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-5-6',
    authHeaderName: 'x-api-key',
    placeholder: 'sk-ant-...',
    helpUrl: 'https://console.anthropic.com/settings/keys',
    note: 'Custom gateway speaking Claude Messages API.',
  },
  {
    id: 'gemini-compat',
    name: 'Gemini Custom Endpoint',
    protocol: 'gemini-generate',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-3.8-flash',
    placeholder: 'AIza...',
    helpUrl: 'https://aistudio.google.com/apikey',
    note: 'Custom Gemini generateContent endpoint.',
  },
];

export const DEFAULT_SETTINGS: AppSettings = {
  activeProvider: 'openai',
  activeConnectorId: null,
  providers: {
    openai: {
      baseUrl: PROVIDER_PRESETS.openai.defaultBaseUrl,
      model: PROVIDER_PRESETS.openai.recommendedRealtimeModel!,
      transportMode: 'realtime',
      voice: 'alloy',
      sttProvider: 'browser',
      whisperBaseUrl: 'https://api.openai.com/v1',
      whisperModel: 'whisper-1',
      enableTtsReply: true,
    },
    gemini: {
      baseUrl: PROVIDER_PRESETS.gemini.defaultBaseUrl,
      model: PROVIDER_PRESETS.gemini.recommendedRealtimeModel!,
      transportMode: 'realtime',
      voice: 'Aoede',
      sttProvider: 'browser',
      enableTtsReply: true,
    },
    anthropic: {
      baseUrl: PROVIDER_PRESETS.anthropic.defaultBaseUrl,
      model: PROVIDER_PRESETS.anthropic.recommendedVisionModel,
      transportMode: 'turn-based',
      sttProvider: 'browser',
      enableTtsReply: true,
    },
    custom: {
      baseUrl: PROVIDER_PRESETS.custom.defaultBaseUrl,
      model: PROVIDER_PRESETS.custom.recommendedVisionModel,
      transportMode: 'turn-based',
      sttProvider: 'browser',
      enableTtsReply: false,
    },
  },
  customConnectors: [],
  toolConnectors: [],
  shortcut: 'CommandOrControl+Shift+Space',
  actionSpeed: 'balanced',
  keepFocusInHud: true,
  customInstructions: '',
  selectedDisplayIndex: -1,
  frameIntervalMs: 900,
  frameMaxWidth: 1280,
  jpegQuality: 68,
  smartFrameDiff: true,
  micMuted: true,
  speakerMuted: false,
  language: 'auto',
  uiLanguage: 'en',
  overlay: {
    textColor: '#F8FAFC',
    backgroundColor: 'rgba(15, 18, 24, 0.90)',
    accentColor: '#38BDF8',
    cursorColor: '#38BDF8',
    showScreenBorder: true,
  },
  safety: {
    requireApprovalForSensitiveActions: true,
    requireApprovalForHotkeys: false,
    requireApprovalForCommands: true,
    pauseOnUserMouseMove: true,
    autoResumeAfterTakeoverMs: 0,
    blockedWindowTitlePatterns: ['1Password', 'Bitwarden', 'KeePass', 'LastPass', 'Credential'],
    approvalAutoDenySeconds: 30,
    keepLocalTextAuditLog: true,
  },
  simulatorMode: false,
};

export function validateBaseUrl(
  raw: string,
  allowLocalHttp = true,
  allowQuery = false
): { ok: boolean; normalized?: string; error?: string } {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return { ok: false, error: 'Base URL cannot be empty' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs must not embed credentials' };
  }
  if (!allowQuery && (parsed.search || parsed.hash)) {
    return { ok: false, error: 'Base URL must not contain query strings or fragments' };
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (parsed.protocol === 'https:' || (allowLocalHttp && parsed.protocol === 'http:' && isLocal)) {
    return { ok: true, normalized: trimmed };
  }
  return { ok: false, error: 'Only HTTPS URLs are allowed (or HTTP on localhost/127.0.0.1/[::1])' };
}
