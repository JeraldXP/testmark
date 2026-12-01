(() => {
  'use strict';
  type SettingsView = import('../shared/types').SettingsView;
  type SettingsInput = import('../shared/types').SettingsInput;
  type LlmConfig = import('../shared/types').LlmConfig;
  type ThemeMode = import('../shared/types').ThemeMode;
  const api = (
    window as unknown as { api: import('../shared/types').SettingsWindowApi }
  ).api;
  const form = document.getElementById('settings-form') as HTMLFormElement;
  const fields = document.getElementById(
    'settings-fields',
  ) as HTMLFieldSetElement;
  const theme = document.getElementById('theme') as HTMLSelectElement;
  const layout = document.getElementById('layout') as HTMLSelectElement;
  const orientation = document.getElementById(
    'orientation',
  ) as HTMLSelectElement;
  const language = document.getElementById('language') as HTMLSelectElement;
  const llmBaseUrl = document.getElementById(
    'llm-base-url',
  ) as HTMLInputElement;
  const llmApiKey = document.getElementById('llm-api-key') as HTMLInputElement;
  const llmApiKeyStatus = document.getElementById(
    'llm-api-key-status',
  ) as HTMLParagraphElement;
  const llmApiKeyClear = document.getElementById(
    'llm-api-key-clear',
  ) as HTMLInputElement;
  const llmModel = document.getElementById('llm-model') as HTMLInputElement;
  const llmSystemPrompt = document.getElementById(
    'llm-system-prompt',
  ) as HTMLTextAreaElement;
  const llmTemperature = document.getElementById(
    'llm-temperature',
  ) as HTMLInputElement;
  const status = document.getElementById(
    'settings-status',
  ) as HTMLParagraphElement;
  const applyTheme = (value: ThemeMode): void => {
    document.documentElement.dataset.theme = value;
    theme.value = value;
  };
  const apply = (settings: SettingsView): void => {
    applyTheme(settings.theme);
    layout.value = settings.layoutMode;
    orientation.value = settings.docxOrientation;
    language.value = settings.docxLanguage;
    llmBaseUrl.value = settings.llm.baseUrl;
    // The saved key is never sent back to any renderer.
    llmApiKey.value = '';
    llmApiKey.placeholder = settings.apiKeyConfigured
      ? 'Ключ сохранён — оставьте поле пустым, чтобы не менять'
      : 'Ключ не задан';
    llmApiKeyStatus.textContent = settings.apiKeyConfigured
      ? 'Ключ сохранён. Введите новый ключ, чтобы заменить его.'
      : 'Ключ не задан.';
    llmApiKeyClear.checked = false;
    llmApiKeyClear.disabled = !settings.apiKeyConfigured;
    llmModel.value = settings.llm.model;
    llmSystemPrompt.value = settings.llm.systemPrompt;
    llmTemperature.value = String(settings.llm.temperature);
  };
  const showError = (error: unknown): void => {
    status.textContent = `Ошибка: ${error instanceof Error ? error.message : String(error)}`;
  };
  const readLlmConfig = (): LlmConfig => {
    const baseUrl = llmBaseUrl.value.trim();
    if (baseUrl) {
      let url: URL;
      try {
        url = new URL(baseUrl);
      } catch {
        throw new Error('Некорректный адрес API.');
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:')
        throw new Error('Адрес API должен начинаться с http:// или https://.');
      if (baseUrl.length > 2048) throw new Error('Адрес API слишком длинный.');
    }
    if (llmSystemPrompt.value.length > 32 * 1024)
      throw new Error('Системная инструкция слишком длинная.');
    const temperature = Number(llmTemperature.value.trim().replace(',', '.'));
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)
      throw new Error('Температура должна быть числом от 0 до 2.');
    return {
      baseUrl,
      apiKey: llmApiKey.value,
      model: llmModel.value.trim(),
      systemPrompt: llmSystemPrompt.value,
      temperature,
    };
  };
  const unsubscribe = api.onSettingsUpdated((updated) => {
    // Only the theme is synchronized while the window is open, so a theme
    // switch in the main window does not discard the settings draft.
    applyTheme(updated.theme);
  });
  window.addEventListener('unload', unsubscribe, { once: true });
  api
    .getSettings()
    .then((settings) => {
      apply(settings);
      fields.disabled = false;
    })
    .catch(showError);
  theme.addEventListener('change', () =>
    applyTheme(theme.value === 'dark' ? 'dark' : 'light'),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    let llm: LlmConfig;
    try {
      llm = readLlmConfig();
    } catch (error) {
      showError(error);
      return;
    }
    fields.disabled = true;
    status.textContent = '';
    const input: SettingsInput = {
      theme: theme.value === 'dark' ? 'dark' : 'light',
      layoutMode: layout.value as import('../shared/types').EditorLayout,
      docxOrientation:
        orientation.value as import('../shared/types').PageOrientation,
      docxLanguage:
        language.value as import('../shared/types').DocumentLanguage,
      llm,
      clearApiKey: llmApiKeyClear.checked,
    };
    api
      .saveSettings(input)
      .then((settings) => {
        apply(settings);
        status.textContent = 'Настройки сохранены.';
      })
      .catch(showError)
      .finally(() => {
        fields.disabled = false;
      });
  });
})();
