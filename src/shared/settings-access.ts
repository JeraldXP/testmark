// Преобразования между внутренним объектом `Settings` и тем, что показывается
// каждому окну, а также применение изменений из окна настроек.
//
// Главный принцип безопасности: renderer'ы не должны видеть API-ключ. Поэтому
// для главного окна существует урезанный `PublicSettings`, а для окна настроек —
// `SettingsView`, где вместо ключа приходит только флаг `apiKeyConfigured`.

import type {
  PublicSettings,
  Settings,
  SettingsInput,
  SettingsView,
} from './types';

/**
 * Возвращает подмножество настроек, безопасное для главного окна. Сюда не
 * попадают параметры LLM и, главное, API-ключ, потому что именно это окно умеет
 * открывать внешние URL и могло бы «увести» секрет при компрометации.
 */
export function toPublicSettings(settings: Settings): PublicSettings {
  return {
    layoutMode: settings.layoutMode,
    docxOrientation: settings.docxOrientation,
    docxLanguage: settings.docxLanguage,
    theme: settings.theme,
  };
}

/**
 * Возвращает представление настроек для окна «Настройки». Сохранённый ключ
 * заменяется булевым флагом `apiKeyConfigured`, поэтому renderer физически не
 * может прочитать секрет. Сами поля LLM (кроме ключа) передаются, чтобы
 * пользователь видел текущий адрес, модель и температуру.
 */
export function toSettingsView(settings: Settings): SettingsView {
  return {
    ...toPublicSettings(settings),
    llm: {
      baseUrl: settings.llm.baseUrl,
      model: settings.llm.model,
      systemPrompt: settings.llm.systemPrompt,
      temperature: settings.llm.temperature,
    },
    apiKeyConfigured: settings.llm.apiKey !== '',
  };
}

/**
 * Собирает новое состояние настроек из обновления, присланного окном настроек.
 * Здесь решается судьба API-ключа:
 *
 * - `clearApiKey` выставлен — ключ стирается;
 * - поле ключа непустое — ключ заменяется на введённый;
 * - поле ключа пустое и `clearApiKey` выключен — остаётся прежний ключ.
 *
 * Остальные поля берутся напрямую из `input` (они уже прошли `isSettingsInput`).
 */
export function mergeSettingsInput(
  current: Settings,
  input: SettingsInput,
): Settings {
  const apiKey = input.clearApiKey
    ? ''
    : input.llm.apiKey !== ''
      ? input.llm.apiKey
      : current.llm.apiKey;
  return {
    layoutMode: input.layoutMode,
    docxOrientation: input.docxOrientation,
    docxLanguage: input.docxLanguage,
    theme: input.theme,
    llm: {
      baseUrl: input.llm.baseUrl,
      apiKey,
      model: input.llm.model,
      systemPrompt: input.llm.systemPrompt,
      temperature: input.llm.temperature,
    },
  };
}
