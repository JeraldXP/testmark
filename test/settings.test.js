const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadSettings, persistSettings } = require('../build/electron/settings');
const { DEFAULT_SETTINGS, isSettings } = require('../build/src/shared/types');

const validLlm = {
  baseUrl: 'http://localhost:11434/v1',
  apiKey: 'secret-key',
  model: 'llama3',
  systemPrompt: 'Пиши кратко.',
  temperature: 0.5,
};

const validSettings = {
  layoutMode: 'left-right',
  docxOrientation: 'landscape',
  docxLanguage: 'en-US',
  theme: 'dark',
  llm: validLlm,
};

async function temporaryDirectory(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'settings-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test('loading a missing userData directory creates a settings file with defaults', async (t) => {
  const directory = path.join(
    await temporaryDirectory(t),
    'nested',
    'userData',
  );
  const settings = await loadSettings(directory);

  assert.deepEqual(settings, DEFAULT_SETTINGS);
  assert.notStrictEqual(settings, DEFAULT_SETTINGS);
  assert.deepEqual(
    JSON.parse(
      await fs.readFile(path.join(directory, 'settings.json'), 'utf8'),
    ),
    DEFAULT_SETTINGS,
  );
  assert.deepEqual(await fs.readdir(directory), ['settings.json']);
});

test('empty, corrupt, and invalid settings safely fall back to defaults', async (t) => {
  const directory = await temporaryDirectory(t);
  const file = path.join(directory, 'settings.json');
  const invalidContents = [
    '',
    '   ',
    '{broken json',
    'null',
    '[]',
    JSON.stringify({}),
    JSON.stringify({ ...validSettings, layoutMode: 'diagonal' }),
    JSON.stringify({ ...validSettings, docxOrientation: null }),
    JSON.stringify({ ...validSettings, docxLanguage: 42 }),
  ];
  for (const content of invalidContents) {
    await fs.writeFile(file, content);
    assert.deepEqual(await loadSettings(directory), DEFAULT_SETTINGS, content);
    assert.equal(await fs.readFile(file, 'utf8'), content);
  }
});

test('valid settings are preserved and extra properties are omitted', async (t) => {
  const directory = await temporaryDirectory(t);
  await fs.writeFile(
    path.join(directory, 'settings.json'),
    JSON.stringify({ ...validSettings, extra: 'ignored' }),
  );
  assert.deepEqual(await loadSettings(directory), validSettings);
});

test('legacy settings without llm or theme keep their values and receive defaults', async (t) => {
  const directory = await temporaryDirectory(t);
  const legacy = {
    layoutMode: 'left-right',
    docxOrientation: 'landscape',
    docxLanguage: 'en-US',
  };
  await fs.writeFile(
    path.join(directory, 'settings.json'),
    JSON.stringify(legacy),
  );
  assert.deepEqual(await loadSettings(directory), {
    ...legacy,
    theme: 'light',
    llm: DEFAULT_SETTINGS.llm,
  });
});

test('an invalid theme falls back to light without resetting other preferences', async (t) => {
  const directory = await temporaryDirectory(t);
  await fs.writeFile(
    path.join(directory, 'settings.json'),
    JSON.stringify({ ...validSettings, theme: 'solarized' }),
  );
  assert.deepEqual(await loadSettings(directory), {
    ...validSettings,
    theme: 'light',
  });
});

test('an oversized settings file is ignored instead of being read', async (t) => {
  const directory = await temporaryDirectory(t);
  const file = path.join(directory, 'settings.json');
  await fs.writeFile(file, 'x'.repeat(1024 * 1024 + 1));
  assert.deepEqual(await loadSettings(directory), DEFAULT_SETTINGS);
});

test('invalid llm configuration falls back to defaults without losing other values', async (t) => {
  const directory = await temporaryDirectory(t);
  await fs.writeFile(
    path.join(directory, 'settings.json'),
    JSON.stringify({ ...validSettings, llm: { ...validLlm, temperature: 9 } }),
  );
  assert.deepEqual(await loadSettings(directory), {
    ...validSettings,
    llm: DEFAULT_SETTINGS.llm,
  });
});

test('persist writes a temporary file and atomically renames it over existing settings', async (t) => {
  const directory = await temporaryDirectory(t);
  const target = path.join(directory, 'settings.json');
  await persistSettings(directory, DEFAULT_SETTINGS);
  const rename = fs.rename;
  let observedRename = false;
  t.mock.method(fs, 'rename', async (temporary, destination) => {
    observedRename = true;
    assert.equal(destination, target);
    assert.equal(path.dirname(temporary), directory);
    assert.match(path.basename(temporary), /^\.settings\.json-.*\.tmp$/);
    assert.deepEqual(
      JSON.parse(await fs.readFile(target, 'utf8')),
      DEFAULT_SETTINGS,
    );
    assert.deepEqual(
      JSON.parse(await fs.readFile(temporary, 'utf8')),
      validSettings,
    );
    return rename(temporary, destination);
  });

  await persistSettings(directory, validSettings);
  assert.equal(observedRename, true);
  assert.deepEqual(await loadSettings(directory), validSettings);
  assert.deepEqual(await fs.readdir(directory), ['settings.json']);
});

test('a failed rename preserves existing settings and cleans up the temporary file', async (t) => {
  const directory = await temporaryDirectory(t);
  await persistSettings(directory, DEFAULT_SETTINGS);
  t.mock.method(fs, 'rename', async () => {
    throw new Error('rename failed');
  });

  await assert.rejects(
    persistSettings(directory, validSettings),
    /rename failed/,
  );
  assert.deepEqual(await loadSettings(directory), DEFAULT_SETTINGS);
  assert.deepEqual(await fs.readdir(directory), ['settings.json']);
});

test('isSettings accepts valid settings and rejects invalid runtime values', () => {
  assert.equal(isSettings(DEFAULT_SETTINGS), true);
  assert.equal(isSettings(validSettings), true);
  for (const value of [
    undefined,
    null,
    false,
    1,
    'settings',
    [],
    {},
    { ...validSettings, layoutMode: undefined },
    { ...validSettings, layoutMode: 'LEFT-RIGHT' },
    { ...validSettings, docxOrientation: 'square' },
    { ...validSettings, docxLanguage: 'en' },
    { ...validSettings, docxLanguage: null },
    { ...validSettings, theme: 'solarized' },
    { ...validSettings, theme: undefined },
    { ...validSettings, llm: undefined },
    { ...validSettings, llm: null },
    { ...validSettings, llm: {} },
    { ...validSettings, llm: { ...validLlm, baseUrl: 42 } },
    { ...validSettings, llm: { ...validLlm, temperature: 'hot' } },
    { ...validSettings, llm: { ...validLlm, temperature: -0.1 } },
    { ...validSettings, llm: { ...validLlm, temperature: 2.1 } },
  ]) {
    assert.equal(isSettings(value), false, JSON.stringify(value));
  }
});
