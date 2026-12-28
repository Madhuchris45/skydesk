export type ProviderId = 'openai' | 'gemini' | 'anthropic' | 'custom';

export type ConnectorProtocol =
  | 'openai-chat'
  | 'openai-responses'
  | 'openai-realtime'
  | 'gemini-generate'
  | 'gemini-live'
  | 'anthropic-messages';

export type TransportMode = 'realtime' | 'turn-based';

export type ActionSpeed = 'deliberate' | 'balanced' | 'fast';

export type AgentStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'acting'
  | 'paused_user'
  | 'awaiting_approval'
  | 'error';

export type MouseButton = 'left' | 'right' | 'middle';

export interface ProviderPreset {
  id: ProviderId;
  name: string;
  tagline: string;
  defaultBaseUrl: string;
  supportsRealtimeVoice: boolean;
  supportsModelListing: boolean;
  recommendedRealtimeModel?: string;
  recommendedVisionModel: string;
  models: { id: string; label: string; mode: TransportMode; note: string }[];
  apiKeyPlaceholder: string;
  apiKeyHelpUrl: string;
}

export interface ProviderConfig {
  apiKey?: string;
  hasKey?: boolean;
  maskedKey?: string;
  baseUrl: string;
  model: string;
  transportMode: TransportMode;
  voice?: string;
  sttProvider?: 'browser' | 'openai_whisper';
  whisperBaseUrl?: string;
  whisperModel?: string;
  enableTtsReply: boolean;
}

/** Unlimited user-defined AI Model Connectors (OpenRouter, Groq, DeepSeek, xAI, Azure, Ollama, LM Studio, private APIs) */
export interface CustomAIConnector {
  id: string;
  name: string;
  protocol: ConnectorProtocol;
  baseUrl: string;
  model: string;
  apiKey?: string; // Never exposed raw to renderer
  hasKey?: boolean;
  maskedKey?: string;
  authHeaderName?: string; // e.g. 'Authorization' (default Bearer), 'api-key' (Azure), 'x-api-key'
  customHeaders?: Record<string, string>; // Encrypted at rest
  hasCustomHeaders?: boolean;
  voice?: string;
  createdAt: number;
}

export interface CustomConnectorTemplate {
  id: string;
  name: string;
  protocol: ConnectorProtocol;
  baseUrl: string;
  model: string;
  authHeaderName?: string;
  placeholder: string;
  helpUrl: string;
  note: string;
}

/** External HTTP / Webhook / JSON-RPC Tool Connectors callable directly by the AI alongside desktop actions */
export interface ToolConnector {
  id: string;
  name: string; // tool-safe name e.g. slack_notify, notion_create
  description: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  apiKey?: string; // Encrypted bearer/header token
  hasKey?: boolean;
  maskedKey?: string;
  authHeaderName?: string; // default 'Authorization'
  headers?: Record<string, string>;
  bodyTemplate?: string; // Optional JSON template with {{payload}} placeholder
  requiresApproval: boolean;
  enabled: boolean;
}

export interface OverlayTheme {
  textColor: string;
  backgroundColor: string;
  accentColor: string;
  cursorColor: string;
  showScreenBorder: boolean;
}

export interface SafetyConfig {
  requireApprovalForSensitiveActions: boolean;
  requireApprovalForHotkeys: boolean;
  requireApprovalForCommands: boolean;
  pauseOnUserMouseMove: boolean;
  autoResumeAfterTakeoverMs: number;
  blockedWindowTitlePatterns: string[];
  approvalAutoDenySeconds: number;
  keepLocalTextAuditLog: boolean;
}

export interface AppSettings {
  activeProvider: ProviderId;
  activeConnectorId: string | null; // When non-null, routes AI calls to this CustomAIConnector
  providers: Record<ProviderId, ProviderConfig>;
  customConnectors: CustomAIConnector[];
  toolConnectors: ToolConnector[];
  shortcut: string;
  actionSpeed: ActionSpeed;
  keepFocusInHud: boolean;
  customInstructions: string;
  selectedDisplayIndex: number;
  frameIntervalMs: number;
  frameMaxWidth: number;
  jpegQuality: number;
  smartFrameDiff: boolean;
  micMuted: boolean;
  speakerMuted: boolean;
  language: string; // 'auto' or BCP-47/ISO code from SUPPORTED_LANGUAGES
  uiLanguage: string; // UI interface language code
  overlay: OverlayTheme;
  safety: SafetyConfig;
  simulatorMode: boolean;
}

export interface MonitorDescriptor {
  index: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
  dpi: number;
  scaleFactor?: number;
}

export interface WindowDescriptor {
  hwnd: string;
  title: string;
  class: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  active: boolean;
}

export type AnnotationShape = 'circle' | 'rect' | 'arrow' | 'pointer' | 'note' | 'zoom';

export interface OverlayAnnotation {
  id: string;
  shape: AnnotationShape;
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  width?: number;
  height?: number;
  label?: string;
  textColor?: string;
  bgColor?: string;
  createdAt: number;
}

export interface CursorState {
  x: number;
  y: number;
  clicking?: boolean;
  button?: MouseButton;
  label?: string;
  visible: boolean;
  updatedAt: number;
}

export type DesktopAction =
  | { type: 'move'; x: number; y: number }
  | { type: 'click'; x: number; y: number; button?: MouseButton; clicks?: number; reason?: string }
  | { type: 'drag'; x: number; y: number; endX: number; endY: number; button?: MouseButton; reason?: string }
  | { type: 'scroll'; x?: number; y?: number; deltaX?: number; deltaY: number; reason?: string }
  | { type: 'type_text'; text: string; reason?: string }
  | { type: 'press_keys'; keys: string[]; reason?: string }
  | { type: 'key_hold'; key: string; state: 'down' | 'up' }
  | { type: 'wait'; ms: number; reason?: string }
  | { type: 'list_windows' }
  | { type: 'focus_window'; query: string; reason?: string }
  | { type: 'window_action'; query: string; action: 'minimize' | 'maximize' | 'restore' | 'close'; reason?: string }
  | { type: 'clipboard_read' }
  | { type: 'clipboard_write'; text: string; reason?: string }
  | { type: 'zoom_region'; x: number; y: number; width: number; height: number; reason?: string }
  | { type: 'open_app_or_url'; target: string; reason?: string }
  | { type: 'run_command'; command: string; shell?: 'powershell' | 'cmd'; reason?: string }
  | { type: 'call_connector'; connectorName: string; payload: Record<string, unknown>; reason?: string }
  | {
      type: 'annotate';
      shape: AnnotationShape;
      x: number;
      y: number;
      x2?: number;
      y2?: number;
      width?: number;
      height?: number;
      label?: string;
      textColor?: string;
      bgColor?: string;
    }
  | { type: 'set_overlay_style'; textColor?: string; backgroundColor?: string; accentColor?: string }
  | { type: 'clear_annotations'; id?: string }
  | { type: 'speak_text'; text: string }
  | { type: 'finish'; summary: string };

export interface SafetyAssessment {
  risk: 'low' | 'medium' | 'high';
  requiresApproval: boolean;
  reason?: string;
  category?: 'destructive' | 'messaging' | 'financial' | 'system' | 'sensitive_input' | 'blocked_window' | 'connector' | 'command';
}

export interface PendingApproval {
  id: string;
  action: DesktopAction;
  assessment: SafetyAssessment;
  createdAt: number;
  timeoutSeconds: number;
}

export interface ActionLogEntry {
  id: string;
  timestamp: number;
  kind: 'user' | 'assistant' | 'action' | 'safety' | 'error' | 'system';
  summary: string;
  detail?: string;
}

export interface AgentSnapshot {
  status: AgentStatus;
  activeProvider: ProviderId;
  activeConnectorId: string | null;
  activeConnectorName: string;
  activeModel: string;
  transportMode: TransportMode;
  statusText: string;
  lastTranscript: string;
  lastAssistantText: string;
  annotations: OverlayAnnotation[];
  cursor: CursorState;
  pendingApproval: PendingApproval | null;
  actionCount: number;
  sessionStartedAt: number | null;
  estimatedTokens: { input: number; output: number };
  monitors: MonitorDescriptor[];
  activeMonitor: MonitorDescriptor;
  nativeArch: string;
  nativeBridgeAvailable: boolean;
  overlayTheme: OverlayTheme;
  micMuted: boolean;
  speakerMuted: boolean;
  keepFocusInHud: boolean;
  simulatorMode: boolean;
  language: string;
  uiLanguage: string;
  sttProvider: 'browser' | 'openai_whisper';
  availableTargets: { id: string; label: string; provider: ProviderId; connectorId: string | null; model: string; mode: TransportMode }[];
  logs: ActionLogEntry[];
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  modelCount?: number;
}

export interface DiscoveredModel {
  id: string;
  label: string;
}
