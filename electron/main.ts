import {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  clipboard,
  shell,
  protocol,
  session,
  IpcMainInvokeEvent,
} from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { readImage } from '../src/converter/images';
import { safeExternalUrl } from '../src/converter/links';
import { ConversionOptions } from '../src/converter/markdown-to-docx';
import {
  ChatMessage,
  DEFAULT_SETTINGS,
  DOCUMENT_CHANNELS,
  isSettings,
  isSettingsInput,
  isThemeMode,
  LLM_CHANNELS,
  SETTINGS_CHANNELS,
  Settings,
  ThemeMode,
} from '../src/shared/types';
import {
  mergeSettingsInput,
  toPublicSettings,
  toSettingsView,
} from '../src/shared/settings-access';
import { describeNetworkError, runLlmChat } from '../src/llm/client';
import { writeFileAtomic } from './atomic-write';
import { parseChatMessages } from './chat-input';
import { withDefaultExtension } from './file-path';
import { loadSettings, persistSettings } from './settings';

// Compiled code resides in build/, while the HTML and production dependencies remain at the project root.
const APP_ROOT = path.resolve(__dirname, '../..');
const INDEX_URL = pathToFileURL(
  path.join(APP_ROOT, 'src/renderer/index.html'),
).href;
const SETTINGS_URL = pathToFileURL(
  path.join(APP_ROOT, 'src/renderer/settings.html'),
).href;
const MAX_MARKDOWN_BYTES = 10 * 1024 * 1024;
const CONTENT_REQUEST_TIMEOUT = 3_000;
let mainWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let settings: Settings = { ...DEFAULT_SETTINGS };
let settingsWrites: Promise<void> = Promise.resolve();
let currentFilePath: string | null = null;
let edited = false;
let fileOperationInProgress = false;
let llmAbort: AbortController | null = null;
let llmSession: ReturnType<typeof session.fromPartition> | null = null;
let closeApproved = false;
let closePromptOpen = false;
let contentRequestCounter = 0;
const pendingContentRequests = new Map<
  string,
  (value: string | null) => void
>();

function getLlmSession(): ReturnType<typeof session.fromPartition> {
  if (llmSession) return llmSession;
  // A dedicated in-memory session uses Chromium's network stack (system proxy
  // and certificate store) without the renderer's request blocker.
  const ses = session.fromPartition('llm-network', { cache: false });
  ses.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault());
  llmSession = ses;
  return ses;
}

/**
 * Chromium is retried through Node only for errors that are known to happen
 * before a request can reach the server. Retrying after a possible successful
 * POST would duplicate the request (and its cost).
 */
function isPreConnectionError(error: unknown): boolean {
  return /net::ERR_(?:NAME_NOT_RESOLVED|CONNECTION_REFUSED|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|PROXY_CONNECTION_FAILED|CONNECTION_TIMED_OUT|CONNECTION_RESET|CONNECTION_CLOSED|TIMED_OUT)|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH/i.test(
    describeNetworkError(error),
  );
}

function llmFetch(input: string, init?: RequestInit): Promise<Response> {
  return getLlmSession()
    .fetch(input, init)
    .then((response) => response as unknown as Response)
    .catch(async (primaryError: unknown) => {
      if (
        init?.signal?.aborted ||
        (primaryError as { name?: string } | null)?.name === 'AbortError'
      )
        throw primaryError;
      if (!isPreConnectionError(primaryError))
        throw new Error(describeNetworkError(primaryError));
      // Node's fetch does not use the system proxy, so it is only a fallback
      // for connection failures that happened before the request was sent.
      try {
        return await fetch(input, init);
      } catch (fallbackError) {
        throw new Error(
          `Chromium: ${describeNetworkError(primaryError)}; Node.js: ${describeNetworkError(fallbackError)}`,
        );
      }
    });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'markdown-image',
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

function backgroundColorFor(theme: ThemeMode): string {
  return theme === 'dark' ? '#0f172a' : '#f8fafc';
}

function updateWindowBackgrounds(): void {
  for (const window of [mainWindow, settingsWindow]) {
    if (window && !window.isDestroyed())
      window.setBackgroundColor(backgroundColorFor(settings.theme));
  }
}

function updateTitle(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const name = currentFilePath
    ? path.basename(currentFilePath)
    : 'Без названия';
  mainWindow.setTitle(`${edited ? '• ' : ''}${name} — Редактор Markdown`);
  mainWindow.setDocumentEdited(edited);
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function assertMarkdown(value: unknown): string {
  if (typeof value !== 'string')
    throw new Error('Редактор передал некорректный текст.');
  if (Buffer.byteLength(value, 'utf8') > MAX_MARKDOWN_BYTES)
    throw new Error('Документ слишком большой. Допустимый размер — 10 МиБ.');
  return value;
}

function normalizedUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).href;
  } catch {
    return null;
  }
}

function isWindowSender(
  event: IpcMainInvokeEvent,
  window: BrowserWindow | null,
  expectedUrl: string,
): boolean {
  if (!window || window.isDestroyed()) return false;
  if (event.sender !== window.webContents) return false;
  if (event.senderFrame !== window.webContents.mainFrame) return false;
  const actual = normalizedUrl(event.senderFrame?.url);
  const expected = normalizedUrl(expectedUrl);
  return Boolean(actual) && actual === expected;
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!isWindowSender(event, mainWindow, INDEX_URL))
    throw new Error('Недопустимый источник запроса.');
}

async function showErrorDialog(message: string): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  await dialog
    .showMessageBox(mainWindow, {
      type: 'error',
      title: 'Ошибка',
      message: 'Не удалось выполнить действие.',
      detail: message,
      buttons: ['Закрыть'],
    })
    .catch(() => {});
}

interface HandlerOptions {
  fileOperation?: boolean;
  /** Internal/service channels return `{ error }` without a modal dialog. */
  errorDialog?: boolean;
}

function handle(
  channel: string,
  action: (payload: unknown) => Promise<unknown>,
  options: HandlerOptions = {},
): void {
  ipcMain.handle(channel, async (event, payload) => {
    assertTrustedSender(event);
    let acquired = false;
    try {
      if (options.fileOperation) {
        if (fileOperationInProgress) return { canceled: true };
        fileOperationInProgress = true;
        acquired = true;
      }
      return await action(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Validation failures on service channels should not open a modal dialog.
      if (options.errorDialog !== false) await showErrorDialog(message);
      return { error: message };
    } finally {
      if (acquired) fileOperationInProgress = false;
    }
  });
}

async function selectSavePath(
  extension: 'md' | 'docx',
  defaultPath: string,
  title: string,
): Promise<string | null> {
  const result = await dialog.showSaveDialog(mainWindow!, {
    title,
    defaultPath,
    filters: [
      {
        name: extension === 'md' ? 'Markdown' : 'Word Document',
        extensions: extension === 'md' ? ['md', 'markdown'] : ['docx'],
      },
    ],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  });
  if (result.canceled || !result.filePath) return null;
  const selected = result.filePath;
  const target = withDefaultExtension(selected, extension);
  if (target !== selected) {
    try {
      await fs.access(target);
      const overwrite = await dialog.showMessageBox(mainWindow!, {
        type: 'question',
        title: 'Заменить файл?',
        message: `Файл «${path.basename(target)}» уже существует. Заменить его?`,
        buttons: ['Отмена', 'Заменить'],
        defaultId: 0,
        cancelId: 0,
      });
      if (overwrite.response !== 1) return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return target;
}

function suggestedDocxPath(fromClipboard: boolean): string {
  if (fromClipboard || !currentFilePath)
    return path.join(
      app.getPath('documents'),
      fromClipboard ? 'clipboard.docx' : 'document.docx',
    );
  return path.join(
    path.dirname(currentFilePath),
    `${path.parse(currentFilePath).name}.docx`,
  );
}

function defaultMarkdownPath(): string {
  return currentFilePath || path.join(app.getPath('documents'), 'untitled.md');
}

function convertMarkdown(
  markdown: string,
  options: ConversionOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'conversion-worker.js'), {
      workerData: { markdown, options },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      action();
    };
    const timeout = setTimeout(() => {
      finish(() =>
        reject(
          new Error(
            'Преобразование заняло больше 60 секунд. Попробуйте уменьшить документ.',
          ),
        ),
      );
      void worker.terminate().catch(() => {});
    }, 60_000);
    worker.once(
      'message',
      (result: { error?: string; buffer?: Uint8Array }) => {
        finish(() => {
          if (result.error) reject(new Error(result.error));
          else if (result.buffer) resolve(Buffer.from(result.buffer));
          else
            reject(
              new Error(
                'Преобразователь вернул пустой результат. Документ может быть слишком большим.',
              ),
            );
        });
      },
    );
    worker.once('error', (error) => {
      finish(() => reject(error));
    });
    worker.once('exit', (code) => {
      // A worker that exits without posting a result must not wait for the
      // 60-second timeout: the Promise would otherwise hang.
      finish(() =>
        reject(
          new Error(
            `Преобразователь завершился с кодом ${code}. Документ может быть слишком большим.`,
          ),
        ),
      );
    });
  });
}

function askUnsavedChanges(): Promise<'save' | 'discard' | 'cancel'> {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve('cancel');
  return dialog
    .showMessageBox(mainWindow, {
      type: 'question',
      title: 'Несохранённые изменения',
      message: 'В документе есть несохранённые изменения.',
      detail: 'Сохранить их перед продолжением?',
      buttons: ['Сохранить', 'Не сохранять', 'Отмена'],
      defaultId: 0,
      cancelId: 2,
    })
    .then(({ response }) =>
      response === 0 ? 'save' : response === 1 ? 'discard' : 'cancel',
    );
}

function requestDocumentContent(): Promise<string | null> {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return Promise.resolve(null);
  const requestId = `${Date.now()}-${++contentRequestCounter}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(null), CONTENT_REQUEST_TIMEOUT);
    const finish = (value: string | null): void => {
      if (!pendingContentRequests.delete(requestId)) return;
      clearTimeout(timer);
      resolve(value);
    };
    pendingContentRequests.set(requestId, finish);
    window.webContents.send(DOCUMENT_CHANNELS.contentRequest, requestId);
  });
}

function registerHandlers(): void {
  handle(
    'document:new',
    async () => {
      currentFilePath = null;
      edited = false;
      updateTitle();
      return { ok: true };
    },
    { fileOperation: true },
  );
  handle(
    'document:edited',
    async (value: unknown) => {
      if (typeof value !== 'boolean')
        throw new Error('Некорректное состояние документа.');
      edited = value;
      updateTitle();
      return { ok: true };
    },
    { errorDialog: false },
  );
  handle(
    'file:open-md',
    async () => {
      const result = await dialog.showOpenDialog(mainWindow!, {
        title: 'Открыть Markdown',
        defaultPath: currentFilePath || app.getPath('documents'),
        properties: ['openFile'],
        filters: [
          { name: 'Markdown', extensions: ['md', 'markdown'] },
          { name: 'Все файлы', extensions: ['*'] },
        ],
      });
      if (result.canceled || !result.filePaths.length)
        return { canceled: true };
      const filePath = result.filePaths[0];
      if (!filePath) return { canceled: true };
      const file = await fs.open(filePath, 'r');
      let text: string;
      try {
        const stat = await file.stat();
        if (!stat.isFile()) throw new Error('Выберите обычный файл Markdown.');
        if (stat.size > MAX_MARKDOWN_BYTES)
          throw new Error('Файл слишком большой. Допустимый размер — 10 МиБ.');
        text = assertMarkdown(await file.readFile('utf8'));
      } finally {
        await file.close();
      }
      // A UTF-8 BOM is metadata, not document content.
      text = text.replace(/^\uFEFF/u, '');
      currentFilePath = filePath;
      edited = false;
      updateTitle();
      return { text, filePath, fileName: path.basename(filePath) };
    },
    { fileOperation: true },
  );
  handle(
    'file:save-md',
    async (payload: unknown) => {
      const text = assertMarkdown(recordOf(payload).markdown);
      const target = await selectSavePath(
        'md',
        defaultMarkdownPath(),
        'Сохранить Markdown',
      );
      if (!target) return { canceled: true };
      await writeFileAtomic(target, text);
      currentFilePath = target;
      edited = false;
      updateTitle();
      return { filePath: target, fileName: path.basename(target) };
    },
    { fileOperation: true },
  );
  async function exportDocx(
    payload: unknown,
    fromClipboard: boolean,
  ): Promise<{
    canceled?: boolean;
    error?: string;
    filePath?: string;
    fileName?: string;
  }> {
    const source = fromClipboard
      ? await clipboard.readText()
      : recordOf(payload).markdown;
    if (!fromClipboard) assertMarkdown(source);
    const target = await selectSavePath(
      'docx',
      suggestedDocxPath(fromClipboard),
      fromClipboard ? 'Конвертировать буфер в DOCX' : 'Сохранить в DOCX',
    );
    if (!target) return { canceled: true };
    const text = assertMarkdown(source);
    const buffer = await convertMarkdown(text, {
      basePath:
        !fromClipboard && currentFilePath
          ? path.dirname(currentFilePath)
          : undefined,
      title: path.parse(target).name,
      orientation: settings.docxOrientation,
      language: settings.docxLanguage,
    } as ConversionOptions);
    await writeFileAtomic(target, buffer);
    return { filePath: target, fileName: path.basename(target) };
  }
  handle('file:save-docx', (payload) => exportDocx(payload, false), {
    fileOperation: true,
  });
  handle(
    'file:save-docx-from-clipboard',
    (payload) => exportDocx(payload, true),
    { fileOperation: true },
  );
  handle('shell:open-external', async (value: unknown) => {
    const url = safeExternalUrl(value);
    if (!url) throw new Error('Разрешены только ссылки http, https и mailto.');
    await shell.openExternal(url);
    return { ok: true };
  });
  ipcMain.handle(DOCUMENT_CHANNELS.confirmDiscard, (event) => {
    assertTrustedSender(event);
    if (!edited) return { action: 'discard' as const };
    return askUnsavedChanges().then((action) => ({ action }));
  });
  ipcMain.handle(DOCUMENT_CHANNELS.content, (event, value: unknown) => {
    assertTrustedSender(event);
    const record = recordOf(value);
    const requestId = record.requestId;
    const markdown = record.markdown;
    if (typeof requestId !== 'string' || typeof markdown !== 'string')
      throw new Error('Некорректное содержимое документа.');
    const finish = pendingContentRequests.get(requestId);
    if (!finish) return { ok: false };
    try {
      finish(assertMarkdown(markdown));
      return { ok: true };
    } catch (error) {
      finish(null);
      return { error: error instanceof Error ? error.message : String(error) };
    }
  });
}

function settingsSender(event: IpcMainInvokeEvent): 'main' | 'settings' {
  if (isWindowSender(event, mainWindow, INDEX_URL)) return 'main';
  if (isWindowSender(event, settingsWindow, SETTINGS_URL)) return 'settings';
  throw new Error('Недопустимый источник запроса.');
}

function broadcastSettings(): void {
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send(
      SETTINGS_CHANNELS.updated,
      toPublicSettings(settings),
    );
  if (settingsWindow && !settingsWindow.isDestroyed())
    settingsWindow.webContents.send(
      SETTINGS_CHANNELS.updated,
      toSettingsView(settings),
    );
}

function updateSettings(next: (current: Settings) => Settings): Promise<void> {
  const write = settingsWrites.then(async () => {
    const value = next(settings);
    await persistSettings(app.getPath('userData'), value);
    settings = value;
    broadcastSettings();
    updateWindowBackgrounds();
  });
  settingsWrites = write.catch(() => {});
  return write;
}

function registerSettingsHandlers(): void {
  ipcMain.handle(SETTINGS_CHANNELS.openWindow, async (event) => {
    assertTrustedSender(event);
    await openSettingsWindow();
  });
  ipcMain.handle(SETTINGS_CHANNELS.get, (event) => {
    return settingsSender(event) === 'main'
      ? toPublicSettings(settings)
      : toSettingsView(settings);
  });
  ipcMain.handle(SETTINGS_CHANNELS.save, async (event, value: unknown) => {
    if (settingsSender(event) !== 'settings')
      throw new Error('Недопустимый источник запроса.');
    if (!isSettingsInput(value)) throw new Error('Некорректные настройки.');
    const input = value;
    await updateSettings((current) => mergeSettingsInput(current, input));
    return toSettingsView(settings);
  });
  ipcMain.handle(SETTINGS_CHANNELS.setTheme, async (event, value: unknown) => {
    // Both windows may switch the theme, but neither may change other settings
    // through this narrow channel.
    settingsSender(event);
    if (!isThemeMode(value)) throw new Error('Некорректная тема.');
    const theme = value;
    await updateSettings((current) =>
      current.theme === theme ? current : { ...current, theme },
    );
    return toPublicSettings(settings);
  });
}

function registerLlmHandlers(): void {
  ipcMain.handle(LLM_CHANNELS.chat, async (event, value: unknown) => {
    assertTrustedSender(event);
    if (llmAbort)
      return {
        error: 'Модель уже отвечает. Дождитесь окончания или остановите ответ.',
      };
    let messages: ChatMessage[];
    try {
      messages = parseChatMessages(value);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
    const systemPrompt = settings.llm.systemPrompt.trim();
    const requestMessages: ChatMessage[] = systemPrompt
      ? [{ role: 'system', content: systemPrompt }, ...messages]
      : messages;
    const config = { ...settings.llm };
    const controller = new AbortController();
    llmAbort = controller;
    let pending = '';
    let flushTimer: NodeJS.Timeout | null = null;
    const flush = (): void => {
      flushTimer = null;
      if (!pending) return;
      const text = pending;
      pending = '';
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(LLM_CHANNELS.chunk, text);
    };
    try {
      await runLlmChat({
        config,
        messages: requestMessages,
        signal: controller.signal,
        fetchImpl: llmFetch,
        onDelta: (text) => {
          pending += text;
          if (!flushTimer) flushTimer = setTimeout(flush, 40);
        },
      });
      return { ok: true };
    } catch (error) {
      // The LLM client aborts its own internal controller on timeout, so only
      // an explicit stop from the user reaches this branch.
      if (controller.signal.aborted) return { stopped: true };
      return { error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (flushTimer) clearTimeout(flushTimer);
      flush();
      if (llmAbort === controller) llmAbort = null;
    }
  });
  ipcMain.handle(LLM_CHANNELS.stop, (event) => {
    assertTrustedSender(event);
    if (llmAbort) llmAbort.abort();
    return { ok: true };
  });
}

async function openSettingsWindow(): Promise<void> {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.focus();
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed())
    throw new Error('Главное окно недоступно.');
  const window = new BrowserWindow({
    parent: mainWindow,
    title: 'Настройки',
    width: 520,
    height: 680,
    minWidth: 380,
    minHeight: 480,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: backgroundColorFor(settings.theme),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      additionalArguments: [`--markdown-theme=${settings.theme}`],
    },
  });
  settingsWindow = window;
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-frame-navigate', (event) =>
    event.preventDefault(),
  );
  window.webContents.on('will-attach-webview', (event) =>
    event.preventDefault(),
  );
  window.on('closed', () => {
    if (settingsWindow === window) settingsWindow = null;
  });
  window.once('ready-to-show', () => {
    if (!window.isDestroyed()) window.show();
  });
  try {
    await window.loadURL(SETTINGS_URL);
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
}

function configureSecurity(): void {
  session.defaultSession.setPermissionRequestHandler(
    (_contents, _permission, callback) => callback(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.on('will-download', (event) => event.preventDefault());
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    try {
      const url = new URL(details.url);
      if (url.protocol === 'file:') {
        const relative = path.relative(APP_ROOT, fileURLToPath(url));
        callback({
          cancel:
            path.isAbsolute(relative) ||
            relative === '..' ||
            relative.startsWith(`..${path.sep}`),
        });
      } else {
        const allowed = ['markdown-image:', 'devtools:'];
        if (app.isPackaged) allowed.pop();
        callback({ cancel: !allowed.includes(url.protocol) });
      }
    } catch {
      callback({ cancel: true });
    }
  });
  protocol.handle('markdown-image', async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'local' || !currentFilePath)
        return new Response(null, { status: 404 });
      // URLSearchParams already percent-decodes the path; decoding it again
      // would break file names that legitimately contain `%`.
      const image = await readImage(
        url.searchParams.get('src') || '',
        path.dirname(currentFilePath),
      );
      if (!image) return new Response(null, { status: 404 });
      const mime = image.type === 'jpg' ? 'image/jpeg' : `image/${image.type}`;
      return new Response(new Uint8Array(image.data), {
        headers: {
          'Content-Type': mime,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

async function closeWithUnsavedChanges(): Promise<void> {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return;
  const choice = await askUnsavedChanges();
  if (choice === 'cancel') return;
  if (choice === 'save') {
    const content = await requestDocumentContent();
    if (content === null) return;
    try {
      const target = await selectSavePath(
        'md',
        defaultMarkdownPath(),
        'Сохранить Markdown',
      );
      if (!target) return;
      await writeFileAtomic(target, content);
      currentFilePath = target;
      edited = false;
      updateTitle();
    } catch (error) {
      await showErrorDialog(
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
  }
  closeApproved = true;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    title: 'Редактор Markdown',
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: backgroundColorFor(settings.theme),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      additionalArguments: [`--markdown-theme=${settings.theme}`],
    },
  });
  mainWindow.removeMenu();
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.on('will-frame-navigate', (event) =>
    event.preventDefault(),
  );
  mainWindow.webContents.on('will-attach-webview', (event) =>
    event.preventDefault(),
  );
  mainWindow.webContents.on('page-title-updated', (event) => {
    event.preventDefault();
    updateTitle();
  });
  mainWindow.on('close', (event) => {
    if (closeApproved || !edited) return;
    event.preventDefault();
    if (closePromptOpen) return;
    closePromptOpen = true;
    void closeWithUnsavedChanges().finally(() => {
      closePromptOpen = false;
    });
  });
  mainWindow.on('closed', () => {
    if (settingsWindow && !settingsWindow.isDestroyed())
      settingsWindow.destroy();
    settingsWindow = null;
    mainWindow = null;
    currentFilePath = null;
    edited = false;
    closeApproved = false;
    closePromptOpen = false;
    for (const finish of [...pendingContentRequests.values()]) finish(null);
    pendingContentRequests.clear();
  });
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    updateTitle();
  });
  await mainWindow.loadURL(INDEX_URL);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null);
      configureSecurity();
      settings = await loadSettings(app.getPath('userData'));
      registerHandlers();
      registerSettingsHandlers();
      registerLlmHandlers();
      await createWindow();
      app.on('activate', () => {
        if (!BrowserWindow.getAllWindows().length)
          createWindow().catch((error: Error) =>
            dialog.showErrorBox('Ошибка запуска', error.message),
          );
      });
    })
    .catch((error: Error) => {
      dialog.showErrorBox('Ошибка запуска', error.message);
      app.quit();
    });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
