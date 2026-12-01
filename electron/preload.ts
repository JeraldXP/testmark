import { contextBridge, ipcRenderer } from 'electron';
import type {
  DocumentConfirmation,
  LlmChatPayload,
  PublicSettings,
  Settings,
  ThemeMode,
} from '../src/shared/types';

function readInitialTheme(): ThemeMode {
  const prefix = '--markdown-theme=';
  const argv =
    typeof process !== 'undefined' && Array.isArray(process.argv)
      ? process.argv
      : [];
  const argument = argv.find((value) => value.startsWith(prefix));
  return argument && argument.slice(prefix.length) === 'dark'
    ? 'dark'
    : 'light';
}

const initialTheme = readInitialTheme();

contextBridge.exposeInMainWorld(
  'api',
  Object.freeze({
    // The initial theme is provided by the main process so the first paint can
    // already use the saved palette instead of flashing a light background.
    initialTheme,
    newDocument: () => ipcRenderer.invoke('document:new'),
    setDocumentEdited: (edited: boolean) =>
      ipcRenderer.invoke('document:edited', edited),
    confirmDiscard: (): Promise<DocumentConfirmation> =>
      ipcRenderer.invoke('document:confirm-discard'),
    onDocumentContentRequest: (callback: (requestId: string) => void) => {
      if (typeof callback !== 'function')
        throw new TypeError('Expected a callback');
      const listener = (_event: Electron.IpcRendererEvent, requestId: string) =>
        callback(requestId);
      ipcRenderer.on('document:content-request', listener);
      return () =>
        ipcRenderer.removeListener('document:content-request', listener);
    },
    provideDocumentContent: (requestId: string, markdown: string) =>
      ipcRenderer.invoke('document:content', { requestId, markdown }),
    openMarkdownFile: () => ipcRenderer.invoke('file:open-md'),
    saveMarkdownFile: (payload: { markdown: string }) =>
      ipcRenderer.invoke('file:save-md', { markdown: payload?.markdown }),
    saveDocxFromMarkdown: (payload: { markdown: string }) =>
      ipcRenderer.invoke('file:save-docx', { markdown: payload?.markdown }),
    saveDocxFromClipboard: () =>
      ipcRenderer.invoke('file:save-docx-from-clipboard'),
    openExternal: (url: string) =>
      ipcRenderer.invoke('shell:open-external', url),
    // Sandboxed preloads cannot require local modules; keep these channel names in
    // sync with SETTINGS_CHANNELS in src/shared/types.ts.
    openSettingsWindow: () => ipcRenderer.invoke('settings:open-window'),
    getSettings: () => ipcRenderer.invoke('settings:get'),
    saveSettings: (settings: Settings) =>
      ipcRenderer.invoke('settings:save', settings),
    setTheme: (theme: ThemeMode) =>
      ipcRenderer.invoke('settings:set-theme', theme),
    onSettingsUpdated: (callback: (settings: PublicSettings) => void) => {
      if (typeof callback !== 'function')
        throw new TypeError('Expected a callback');
      const listener = (
        _event: Electron.IpcRendererEvent,
        settings: PublicSettings,
      ) => callback(settings);
      ipcRenderer.on('settings:updated', listener);
      return () => ipcRenderer.removeListener('settings:updated', listener);
    },
    // Keep these channel names in sync with LLM_CHANNELS in
    // src/shared/types.ts; sandboxed preloads cannot require local modules.
    llmChat: (payload: LlmChatPayload) =>
      ipcRenderer.invoke('llm:chat', { messages: payload?.messages }),
    llmStop: () => ipcRenderer.invoke('llm:stop'),
    onLlmChunk: (callback: (text: string) => void) => {
      if (typeof callback !== 'function')
        throw new TypeError('Expected a callback');
      const listener = (_event: Electron.IpcRendererEvent, text: string) =>
        callback(text);
      ipcRenderer.on('llm:chunk', listener);
      return () => ipcRenderer.removeListener('llm:chunk', listener);
    },
  }),
);
