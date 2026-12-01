const test = require('node:test');
const assert = require('node:assert/strict');
const {
  mergeSettingsInput,
  toPublicSettings,
  toSettingsView,
} = require('../build/src/shared/settings-access');

const settings = {
  layoutMode: 'left-right',
  docxOrientation: 'landscape',
  docxLanguage: 'en-US',
  theme: 'dark',
  llm: {
    baseUrl: 'https://example.test/v1',
    apiKey: 'secret-key',
    model: 'model',
    systemPrompt: 'prompt',
    temperature: 0.5,
  },
};

test('toPublicSettings never exposes the API key or LLM configuration', () => {
  const result = toPublicSettings(settings);
  assert.deepEqual(result, {
    layoutMode: 'left-right',
    docxOrientation: 'landscape',
    docxLanguage: 'en-US',
    theme: 'dark',
  });
  assert.equal('llm' in result, false);
});

test('toSettingsView replaces the key with a configured flag', () => {
  assert.deepEqual(toSettingsView(settings), {
    layoutMode: 'left-right',
    docxOrientation: 'landscape',
    docxLanguage: 'en-US',
    theme: 'dark',
    llm: {
      baseUrl: 'https://example.test/v1',
      model: 'model',
      systemPrompt: 'prompt',
      temperature: 0.5,
    },
    apiKeyConfigured: true,
  });
  assert.equal(
    toSettingsView({ ...settings, llm: { ...settings.llm, apiKey: '' } })
      .apiKeyConfigured,
    false,
  );
});

test('mergeSettingsInput keeps the stored key when the field is empty', () => {
  const merged = mergeSettingsInput(settings, {
    ...settings,
    theme: 'light',
    llm: { ...settings.llm, apiKey: '' },
  });
  assert.equal(merged.llm.apiKey, 'secret-key');
  assert.equal(merged.theme, 'light');
});

test('mergeSettingsInput replaces the key and supports explicit removal', () => {
  const replaced = mergeSettingsInput(settings, {
    ...settings,
    llm: { ...settings.llm, apiKey: 'new-key' },
  });
  assert.equal(replaced.llm.apiKey, 'new-key');
  const cleared = mergeSettingsInput(settings, {
    ...settings,
    llm: { ...settings.llm, apiKey: '' },
    clearApiKey: true,
  });
  assert.equal(cleared.llm.apiKey, '');
});
