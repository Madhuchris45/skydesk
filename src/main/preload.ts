import { contextBridge, ipcRenderer } from 'electron';
import type {
  AgentSnapshot,
  AppSettings,
  ConnectionTestResult,
  CustomAIConnector,
  DiscoveredModel,
  ProviderConfig,
  ProviderId,
  ToolConnector,
} from '../shared/types';

export interface SkyDeskAPI {
  getSettings: () => Promise<{ settings: AppSettings; encryptionAvailable: boolean }>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  upsertCustomConnector: (connector: CustomAIConnector) => Promise<AppSettings>;
  deleteCustomConnector: (id: string) => Promise<AppSettings>;
  upsertToolConnector: (connector: ToolConnector) => Promise<AppSettings>;
  deleteToolConnector: (id: string) => Promise<AppSettings>;
  testCustomConnector: (connector: CustomAIConnector) => Promise<ConnectionTestResult>;
  listCustomConnectorModels: (connector: CustomAIConnector) => Promise<DiscoveredModel[]>;
  testToolConnector: (connector: ToolConnector, payload: Record<string, unknown>) => Promise<{ ok: boolean; status: number; body: string }>;
  switchTarget: (provider: ProviderId, connectorId: string | null) => Promise<void>;
  transcribeAudio: (audioBase64: string, mimeType: string) => Promise<string>;
  getSnapshot: () => Promise<AgentSnapshot>;
  startSession: () => Promise<void>;
  stopSession: (reason?: string) => Promise<void>;
  resumeSession: () => Promise<void>;
  sendPrompt: (text: string) => Promise<void>;
  sendAudioChunk: (base64Pcm16: string, sampleRate: number) => void;
  clearAnnotations: (id?: string) => Promise<void>;
  resetMemory: () => Promise<void>;
  resolveApproval: (approved: boolean) => Promise<void>;
  testProvider: (id: ProviderId, override?: Partial<ProviderConfig>) => Promise<ConnectionTestResult>;
  listProviderModels: (id: ProviderId, override?: Partial<ProviderConfig>) => Promise<DiscoveredModel[]>;
  runDemo: () => Promise<void>;
  openSettings: () => void;
  minimizeHud: () => void;
  quitApp: () => void;
  setOverlayInteractive: (interactive: boolean) => void;
  resizeHud: (height: number) => void;
  onSnapshot: (cb: (snap: AgentSnapshot) => void) => () => void;
  onAudioOut: (cb: (chunk: { base64Pcm: string; sampleRate: number }) => void) => () => void;
}

const api: SkyDeskAPI = {
  getSettings: () => ipcRenderer.invoke('skydesk:get-settings'),
  updateSettings: (patch) => ipcRenderer.invoke('skydesk:update-settings', patch),
  upsertCustomConnector: (connector) => ipcRenderer.invoke('skydesk:upsert-custom-connector', connector),
  deleteCustomConnector: (id) => ipcRenderer.invoke('skydesk:delete-custom-connector', id),
  upsertToolConnector: (connector) => ipcRenderer.invoke('skydesk:upsert-tool-connector', connector),
  deleteToolConnector: (id) => ipcRenderer.invoke('skydesk:delete-tool-connector', id),
  testCustomConnector: (connector) => ipcRenderer.invoke('skydesk:test-custom-connector', connector),
  listCustomConnectorModels: (connector) => ipcRenderer.invoke('skydesk:list-custom-connector-models', connector),
  testToolConnector: (connector, payload) => ipcRenderer.invoke('skydesk:test-tool-connector', { connector, payload }),
  switchTarget: (provider, connectorId) => ipcRenderer.invoke('skydesk:switch-target', { provider, connectorId }),
  transcribeAudio: (audioBase64, mimeType) => ipcRenderer.invoke('skydesk:transcribe-audio', { audioBase64, mimeType }),
  getSnapshot: () => ipcRenderer.invoke('skydesk:get-snapshot'),
  startSession: () => ipcRenderer.invoke('skydesk:start-session'),
  stopSession: (reason) => ipcRenderer.invoke('skydesk:stop-session', reason),
  resumeSession: () => ipcRenderer.invoke('skydesk:resume-session'),
  sendPrompt: (text) => ipcRenderer.invoke('skydesk:send-prompt', text),
  sendAudioChunk: (base64Pcm16, sampleRate) => ipcRenderer.send('skydesk:audio-chunk', { base64Pcm16, sampleRate }),
  clearAnnotations: (id) => ipcRenderer.invoke('skydesk:clear-annotations', id),
  resetMemory: () => ipcRenderer.invoke('skydesk:reset-memory'),
  resolveApproval: (approved) => ipcRenderer.invoke('skydesk:resolve-approval', approved),
  testProvider: (id, override) => ipcRenderer.invoke('skydesk:test-provider', { id, override }),
  listProviderModels: (id, override) => ipcRenderer.invoke('skydesk:list-models', { id, override }),
  runDemo: () => ipcRenderer.invoke('skydesk:run-demo'),
  openSettings: () => ipcRenderer.send('skydesk:open-settings'),
  minimizeHud: () => ipcRenderer.send('skydesk:minimize-hud'),
  quitApp: () => ipcRenderer.send('skydesk:quit-app'),
  setOverlayInteractive: (interactive) => ipcRenderer.send('skydesk:overlay-interactive', interactive),
  resizeHud: (height) => ipcRenderer.send('skydesk:resize-hud', height),
  onSnapshot: (cb) => {
    const listener = (_: Electron.IpcRendererEvent, snap: AgentSnapshot) => cb(snap);
    ipcRenderer.on('skydesk:snapshot', listener);
    return () => ipcRenderer.removeListener('skydesk:snapshot', listener);
  },
  onAudioOut: (cb) => {
    const listener = (_: Electron.IpcRendererEvent, chunk: { base64Pcm: string; sampleRate: number }) => cb(chunk);
    ipcRenderer.on('skydesk:audio-out', listener);
    return () => ipcRenderer.removeListener('skydesk:audio-out', listener);
  },
};

contextBridge.exposeInMainWorld('skydesk', api);
