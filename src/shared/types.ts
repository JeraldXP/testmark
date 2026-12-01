// Общие типы и валидаторы, которыми пользуются все части приложения:
// main-процесс, preload, renderer и конвертер. Здесь же описаны контракты
// IPC-каналов (названия событий) и «экраны» (view) настроек, чтобы каждая
// сторона знала, какие данные ей можно передать и принимать.
//
// Всё, что приходит с диска (`settings.json`) или от renderer по IPC, — это
// ненадёжные данные, поэтому в этом модуле есть функции-валидаторы
// `isSettings` / `isSettingsInput` и «мягкий» читатель `normalizeSettings`.

// Геометрия редактора и предпросмотра.
export type EditorLayout = 'top-bottom' | 'left-right';
// Ориентация страницы DOCX.
export type PageOrientation = 'portrait' | 'landscape';
// Язык документа DOCX.
export type DocumentLanguage = 'ru-RU' | 'en-US';
// Оформление интерфейса.
export type ThemeMode = 'light' | 'dark';

// Жёсткие пределы для значений, читаемых с диска или приходящих по IPC.
export const SETTINGS_LIMITS = Object.freeze({
  fileBytes: 1024 * 1024,
  baseUrlChars: 2048,
  apiKeyChars: 8192,
  modelChars: 256,
  systemPromptChars: 32 * 1024,
});

// Параметры подключения к LLM (OpenAI-совместимый API).
export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  temperature: number;
}

// Полные настройки приложения (то, что хранится в settings.json).
export interface Settings {
  layoutMode: EditorLayout;
  docxOrientation: PageOrientation;
  docxLanguage: DocumentLanguage;
  theme: ThemeMode;
  llm: LlmConfig;
}

/**
 * Настройки, которые видит главное окно. API-ключ сюда никогда не попадает,
 * потому что это окно может открывать внешние ссылки.
 */
export interface PublicSettings {
  layoutMode: EditorLayout;
  docxOrientation: PageOrientation;
  docxLanguage: DocumentLanguage;
  theme: ThemeMode;
}

/**
 * Настройки, которые видит окно «Настройки». Сохранённый ключ представлен
 * только флагом `apiKeyConfigured`; пустое поле при сохранении означает
 * «оставить прежний ключ».
 */
export interface SettingsView extends PublicSettings {
  llm: Omit<LlmConfig, 'apiKey'>;
  apiKeyConfigured: boolean;
}

/** Обновление, принимаемое каналом `settings:save` из окна настроек. */
export interface SettingsInput extends Settings {
  clearApiKey?: boolean;
}

// Значения по умолчанию для параметров LLM.
export const DEFAULT_LLM_CONFIG: Readonly<LlmConfig> = Object.freeze({
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: '',
  systemPrompt: '',
  temperature: 0.7,
});

// Полные настройки по умолчанию (используются при первом запуске и как
// «безопасный» запасной вариант при повреждённом файле настроек).
export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  layoutMode: 'top-bottom',
  docxOrientation: 'portrait',
  docxLanguage: 'ru-RU',
  theme: 'light',
  llm: DEFAULT_LLM_CONFIG,
});

// Проверка, что значение — обычный объект (не массив и не `null`).
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// --- Узкие проверки отдельных значений -----------------------------------

function isEditorLayout(value: unknown): value is EditorLayout {
  return value === 'top-bottom' || value === 'left-right';
}

function isPageOrientation(value: unknown): value is PageOrientation {
  return value === 'portrait' || value === 'landscape';
}

function isDocumentLanguage(value: unknown): value is DocumentLanguage {
  return value === 'ru-RU' || value === 'en-US';
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark';
}

// Строка заданной максимальной длины.
function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

// Проверка всей конфигурации LLM (включая диапазон температуры 0..2).
export function isLlmConfig(value: unknown): value is LlmConfig {
  if (!isRecord(value)) return false;
  return (
    isBoundedString(value.baseUrl, SETTINGS_LIMITS.baseUrlChars) &&
    isBoundedString(value.apiKey, SETTINGS_LIMITS.apiKeyChars) &&
    isBoundedString(value.model, SETTINGS_LIMITS.modelChars) &&
    isBoundedString(value.systemPrompt, SETTINGS_LIMITS.systemPromptChars) &&
    typeof value.temperature === 'number' &&
    Number.isFinite(value.temperature) &&
    value.temperature >= 0 &&
    value.temperature <= 2
  );
}

// Приводит значение к корректной конфигурации LLM; невалидное заменяется
// значениями по умолчанию.
export function normalizeLlmConfig(value: unknown): LlmConfig {
  if (!isLlmConfig(value)) return { ...DEFAULT_LLM_CONFIG };
  return {
    baseUrl: value.baseUrl,
    apiKey: value.apiKey,
    model: value.model,
    systemPrompt: value.systemPrompt,
    temperature: value.temperature,
  };
}

/**
 * Терпимый читатель `settings.json`. Старые файлы без объекта `llm` сохраняют
 * остальные значения, а вот любое невалидное «базовое» поле (расположение,
 * ориентация, язык) сбрасывает весь файл к безопасным значениям по умолчанию.
 * Тема — особая случай: устаревший/некорректный тег темы заменяется на
 * `light`, не затирая остальные настройки.
 *
 * В отличие от `isSettings` (строгого, применяемого при сохранении по IPC),
 * этот валидатор допускает частично повреждённые файлы на диске.
 */
export function normalizeSettings(value: unknown): Settings {
  if (
    !isRecord(value) ||
    !isEditorLayout(value.layoutMode) ||
    !isPageOrientation(value.docxOrientation) ||
    !isDocumentLanguage(value.docxLanguage)
  )
    return {
      ...DEFAULT_SETTINGS,
      llm: { ...DEFAULT_LLM_CONFIG },
    };
  return {
    layoutMode: value.layoutMode,
    docxOrientation: value.docxOrientation,
    docxLanguage: value.docxLanguage,
    // Отсутствующая/неверная тема (легаси-настройки) откатывается на светлую,
    // при этом остальные корректные предпочтения не теряются.
    theme: isThemeMode(value.theme) ? value.theme : 'light',
    llm: normalizeLlmConfig(value.llm),
  };
}

// --- Имена IPC-каналов ----------------------------------------------------
// Названия событий собраны в одном месте, чтобы preload, main-процесс и
// renderer использовали одни и те же строки (sandboxed preload не может
// подключать локальные модули, поэтому здесь их дублирование допустимо).

export const SETTINGS_CHANNELS = Object.freeze({
  openWindow: 'settings:open-window',
  get: 'settings:get',
  save: 'settings:save',
  updated: 'settings:updated',
  setTheme: 'settings:set-theme',
});

export const DOCUMENT_CHANNELS = Object.freeze({
  contentRequest: 'document:content-request',
  content: 'document:content',
  confirmDiscard: 'document:confirm-discard',
});

export const LLM_CHANNELS = Object.freeze({
  chat: 'llm:chat',
  stop: 'llm:stop',
  chunk: 'llm:chunk',
});

// --- Типы чата и контракты API, доступного в renderer ----------------------

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface LlmChatPayload {
  messages: ChatMessage[];
}

export interface LlmChatResult {
  ok?: boolean;
  stopped?: boolean;
  error?: string;
}

// API чата, доступное renderer через `window.api`.
export interface LlmApi {
  llmChat(payload: LlmChatPayload): Promise<LlmChatResult>;
  llmStop(): Promise<LlmChatResult>;
  onLlmChunk(callback: (text: string) => void): () => void;
}

// API настроек главного окна.
export interface SettingsApi {
  openSettingsWindow(): Promise<void>;
  getSettings(): Promise<PublicSettings>;
  saveSettings(settings: Settings): Promise<Settings>;
  setTheme(theme: ThemeMode): Promise<PublicSettings>;
  onSettingsUpdated(callback: (settings: PublicSettings) => void): () => void;
}

// API настроек окна «Настройки» (работает с более широким view и умеет
// сохранять `SettingsInput`).
export interface SettingsWindowApi {
  openSettingsWindow(): Promise<void>;
  getSettings(): Promise<SettingsView>;
  saveSettings(settings: SettingsInput): Promise<SettingsView>;
  setTheme(theme: ThemeMode): Promise<PublicSettings>;
  onSettingsUpdated(callback: (settings: SettingsView) => void): () => void;
}

// Ответ на вопрос «сохранить ли несохранённые изменения».
export interface DocumentConfirmation {
  action: 'save' | 'discard' | 'cancel';
}

// API работы с документом: подтверждение потери изменений и передача живого
// содержимого редактора в main-процесс (нужно при сохранении во время закрытия).
export interface DocumentApi {
  confirmDiscard(): Promise<DocumentConfirmation>;
  onDocumentContentRequest(callback: (requestId: string) => void): () => void;
  provideDocumentContent(requestId: string, markdown: string): Promise<void>;
}

// Строгая проверка корректности полных настроек (используется при сохранении
// по IPC из окна настроек). В отличие от `normalizeSettings`, не «чинит»
// значения, а требует точного соответствия.
export function isSettings(value: unknown): value is Settings {
  if (!isRecord(value)) return false;
  return (
    isEditorLayout(value.layoutMode) &&
    isPageOrientation(value.docxOrientation) &&
    isDocumentLanguage(value.docxLanguage) &&
    isThemeMode(value.theme) &&
    isLlmConfig(value.llm)
  );
}

// Проверка обновления из окна настроек: к корректным настройкам добавляется
// требование, что `clearApiKey` (если присутствует) — булево значение.
export function isSettingsInput(value: unknown): value is SettingsInput {
  return (
    isSettings(value) &&
    (!('clearApiKey' in value) || typeof value.clearApiKey === 'boolean')
  );
}
