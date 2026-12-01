// This harness runs only in the development Electron process, never in a package.
const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  clipboard,
  shell,
} = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');

// Keep persistent UI preferences isolated from a developer's normal profile.
const userData = fsSync.mkdtempSync(
  path.join(os.tmpdir(), 'markdown-electron-profile-'),
);
app.setPath('userData', userData);
process.on('exit', () => {
  fsSync.rmSync(userData, { recursive: true, force: true });
});

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const saveResponses = [];
const openResponses = [];
const messageResponses = [];
const messages = [];
const saveOptions = [];
const openOptions = [];
const externalUrls = [];
let clipboardReads = 0;
const originalReadText = clipboard.readText.bind(clipboard);
clipboard.readText = (...args) => {
  clipboardReads++;
  return originalReadText(...args);
};
dialog.showSaveDialog = async (_window, options) => {
  saveOptions.push(options);
  return saveResponses.shift() || { canceled: true };
};
dialog.showOpenDialog = async (_window, options) => {
  openOptions.push(options);
  return openResponses.shift() || { canceled: true, filePaths: [] };
};
dialog.showMessageBox = async (_window, options) => {
  messages.push(options);
  return { response: messageResponses.shift() ?? 0 };
};
shell.openExternal = async (url) => {
  externalUrls.push(url);
};

require(process.env.ELECTRON_SMOKE_MAIN || '../build/electron/main');

(async () => {
  let root;
  try {
    await app.whenReady();
    let window;
    for (let i = 0; i < 200; i++) {
      window = BrowserWindow.getAllWindows()[0];
      if (
        window &&
        !window.webContents.isLoading() &&
        (await window.webContents
          .executeJavaScript(
            'Boolean(window.api && document.querySelector(".CodeMirror"))',
          )
          .catch(() => false))
      )
        break;
      await pause(50);
    }
    assert.ok(window, 'Application window exists');
    const evaluate = (code) => window.webContents.executeJavaScript(code);
    async function waitFor(code, message) {
      for (let i = 0; i < 200; i++) {
        if (await evaluate(code)) return;
        await pause(50);
      }
      throw new Error(`Timed out: ${message}`);
    }
    async function click(id) {
      await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
      await waitFor(
        `!document.getElementById(${JSON.stringify(id)}).disabled`,
        id,
      );
    }
    const setText = (text) =>
      evaluate(
        `document.querySelector('.CodeMirror').CodeMirror.setValue(${JSON.stringify(text)})`,
      );
    const editorText = () =>
      evaluate("document.querySelector('.CodeMirror').CodeMirror.getValue()");
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'markdown-electron-'));

    assert.equal(Menu.getApplicationMenu(), null);
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    assert.deepEqual(
      await evaluate(
        "Array.from(document.querySelectorAll('.toolbar button'), button => button.textContent.trim())",
      ),
      [
        'Новый',
        'Открыть',
        'Сохранить',
        'Сохранить в DOCX',
        'Конвертировать буфер',
        'Настройки',
        'Формат',
      ],
    );
    assert.deepEqual(
      await evaluate(
        '[typeof require, typeof process, typeof window.api.openMarkdownFile]',
      ),
      ['undefined', 'undefined', 'function'],
    );
    assert.equal(
      window.webContents.getLastWebPreferences().contextIsolation,
      true,
    );
    assert.equal(
      window.webContents.getLastWebPreferences().nodeIntegration,
      false,
    );
    assert.equal(window.webContents.getLastWebPreferences().sandbox, true);

    // Settings are isolated in the temporary profile and applied without losing edits.
    const defaults = {
      layoutMode: 'top-bottom',
      docxOrientation: 'portrait',
      docxLanguage: 'ru-RU',
      theme: 'light',
      llm: {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        model: '',
        systemPrompt: '',
        temperature: 0.7,
      },
    };
    const defaultsPublic = {
      layoutMode: 'top-bottom',
      docxOrientation: 'portrait',
      docxLanguage: 'ru-RU',
      theme: 'light',
    };
    const updated = {
      layoutMode: 'left-right',
      docxOrientation: 'landscape',
      docxLanguage: 'en-US',
      theme: 'dark',
      llm: {
        baseUrl: 'http://localhost:1234/v1',
        apiKey: 'test-key',
        model: 'test-model',
        systemPrompt: 'Отвечай кратко.',
        temperature: 0.3,
      },
    };
    const updatedPublic = {
      layoutMode: 'left-right',
      docxOrientation: 'landscape',
      docxLanguage: 'en-US',
      theme: 'dark',
    };
    const settingsPath = path.join(userData, 'settings.json');
    assert.deepEqual(
      await evaluate('window.api.getSettings()'),
      defaultsPublic,
    );
    await setText('# Несохранённый документ\n\nПредпросмотр');
    await waitFor(
      "document.querySelector('#preview h1')?.textContent === 'Несохранённый документ'",
      'Unsaved preview',
    );
    await evaluate("document.getElementById('settings-button').click()");
    let settingsWindow;
    for (let i = 0; i < 200; i++) {
      settingsWindow = BrowserWindow.getAllWindows().find(
        (item) => item !== window,
      );
      if (
        settingsWindow &&
        !settingsWindow.webContents.isLoading() &&
        (await settingsWindow.webContents
          .executeJavaScript(
            "!!document.getElementById('settings-fields') && !document.getElementById('settings-fields').disabled",
          )
          .catch(() => false))
      )
        break;
      await pause(50);
    }
    assert.ok(settingsWindow, 'Settings window exists');
    const settingsEval = (code) =>
      settingsWindow.webContents.executeJavaScript(code);
    async function openSettingsForm() {
      await evaluate('window.api.openSettingsWindow()');
      settingsWindow = BrowserWindow.getAllWindows().find(
        (item) => item !== window,
      );
      for (let i = 0; i < 200; i++) {
        if (
          await settingsEval(
            "!!document.getElementById('settings-fields') && !document.getElementById('settings-fields').disabled",
          ).catch(() => false)
        )
          break;
        await pause(50);
      }
    }
    async function submitSettings(values) {
      await openSettingsForm();
      await settingsEval(`(() => {
        const values = ${JSON.stringify(values)};
        document.getElementById('theme').value = values.theme;
        document.getElementById('layout').value = values.layoutMode;
        document.getElementById('orientation').value = values.docxOrientation;
        document.getElementById('language').value = values.docxLanguage;
        document.getElementById('llm-base-url').value = values.llm.baseUrl;
        document.getElementById('llm-api-key').value = values.llm.apiKey;
        document.getElementById('llm-model').value = values.llm.model;
        document.getElementById('llm-system-prompt').value = values.llm.systemPrompt;
        document.getElementById('llm-temperature').value = String(values.llm.temperature);
        document.getElementById('settings-form').requestSubmit();
      })()`);
      for (let i = 0; i < 200; i++) {
        if (
          await settingsEval(
            "document.getElementById('settings-status').textContent === 'Настройки сохранены.'",
          ).catch(() => false)
        )
          break;
        await pause(50);
      }
      settingsWindow.close();
      await pause(100);
    }
    assert.equal(settingsWindow.getParentWindow(), window);
    assert.equal(settingsWindow.getTitle(), 'Настройки');
    const preferences = settingsWindow.webContents.getLastWebPreferences();
    assert.equal(preferences.contextIsolation, true);
    assert.equal(preferences.nodeIntegration, false);
    assert.equal(preferences.sandbox, true);
    assert.equal(preferences.webSecurity, true);
    assert.match(
      await settingsEval(
        'document.querySelector(\'meta[http-equiv="Content-Security-Policy"]\').content',
      ),
      /default-src 'none'/,
    );
    assert.equal(
      await settingsEval("window.open('https://example.org/') === null"),
      true,
    );
    await pause(100);
    assert.equal(
      BrowserWindow.getAllWindows().length,
      2,
      'Settings popups are denied',
    );
    assert.deepEqual(await settingsEval('[typeof require, typeof process]'), [
      'undefined',
      'undefined',
    ]);
    assert.deepEqual(
      await settingsEval(`[
      document.documentElement.lang, document.querySelector('h1').textContent,
      ...Array.from(document.querySelectorAll('label'), label => label.textContent.trim()),
      document.querySelector('button').textContent
    ]`),
      [
        'ru',
        'Настройки',
        'Тема оформления',
        'Расположение редактора и предпросмотра',
        'Ориентация страницы DOCX',
        'Язык документа DOCX',
        'Адрес API (OpenAI-совместимый)',
        'API-ключ',
        'Удалить сохранённый ключ',
        'Модель',
        'Системная инструкция (необязательно)',
        'Температура (от 0 до 2)',
        'Сохранить',
      ],
    );
    assert.deepEqual(
      await settingsEval(
        "['theme', 'layout', 'orientation', 'language'].map(id => document.getElementById(id).value)",
      ),
      [
        defaults.theme,
        defaults.layoutMode,
        defaults.docxOrientation,
        defaults.docxLanguage,
      ],
    );
    assert.deepEqual(
      await settingsEval(
        "['llm-base-url', 'llm-api-key', 'llm-model', 'llm-system-prompt', 'llm-temperature'].map(id => document.getElementById(id).value)",
      ),
      [
        defaults.llm.baseUrl,
        defaults.llm.apiKey,
        defaults.llm.model,
        defaults.llm.systemPrompt,
        String(defaults.llm.temperature),
      ],
    );
    await evaluate('window.api.openSettingsWindow()');
    assert.equal(
      BrowserWindow.getAllWindows().length,
      2,
      'Settings window is a singleton',
    );
    assert.equal(
      BrowserWindow.getFocusedWindow(),
      settingsWindow,
      'Existing settings window is focused',
    );
    await settingsEval(
      "document.getElementById('layout').value = 'left-right'",
    );
    settingsWindow.close(); // Closing without saving cancels the draft.
    await pause(100);
    assert.deepEqual(
      await evaluate('window.api.getSettings()'),
      defaultsPublic,
    );
    assert.deepEqual(
      JSON.parse(await fs.readFile(settingsPath, 'utf8')),
      defaults,
    );
    await evaluate('window.api.openSettingsWindow()');
    settingsWindow = BrowserWindow.getAllWindows().find(
      (item) => item !== window,
    );
    for (let i = 0; i < 200; i++) {
      if (
        await settingsEval(
          "!!document.getElementById('settings-fields') && !document.getElementById('settings-fields').disabled",
        ).catch(() => false)
      )
        break;
      await pause(50);
    }
    assert.equal(
      await settingsEval("document.getElementById('layout').value"),
      'top-bottom',
    );
    for (const value of [
      null,
      {},
      { layout: 'top-bottom', orientation: 'portrait', language: 'ru-RU' },
      { ...updated, layoutMode: 'diagonal' },
      { ...updated, docxOrientation: 'sideways' },
      { ...updated, docxLanguage: 'xx' },
      { ...updated, llm: null },
      { ...updated, llm: {} },
      { ...updated, llm: { ...updated.llm, baseUrl: 42 } },
      { ...updated, llm: { ...updated.llm, temperature: 5 } },
    ]) {
      await assert.rejects(
        settingsEval(`window.api.saveSettings(${JSON.stringify(value)})`),
        /Некорректные настройки/,
      );
    }
    assert.deepEqual(
      await evaluate('window.api.getSettings()'),
      defaultsPublic,
    );
    assert.deepEqual(
      JSON.parse(await fs.readFile(settingsPath, 'utf8')),
      defaults,
    );
    // An otherwise identical page in another webContents must not be trusted.
    const intruder = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.join(
          path.dirname(
            require.resolve(
              process.env.ELECTRON_SMOKE_MAIN || '../build/electron/main',
            ),
          ),
          'preload.js',
        ),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    try {
      await intruder.loadURL(settingsWindow.webContents.getURL());
      await assert.rejects(
        intruder.webContents.executeJavaScript('window.api.getSettings()'),
        /Недопустимый источник/,
      );
      await assert.rejects(
        intruder.webContents.executeJavaScript(
          `window.api.saveSettings(${JSON.stringify(updated)})`,
        ),
        /Недопустимый источник/,
      );
    } finally {
      intruder.destroy();
    }
    assert.deepEqual(
      await evaluate('window.api.getSettings()'),
      defaultsPublic,
    );
    const llmError = await evaluate(
      "window.api.llmChat({ messages: [{ role: 'user', content: 'Привет' }] })",
    );
    assert.match(llmError.error, /Не задана модель/, 'LLM needs a model');
    assert.deepEqual(await evaluate('window.api.llmStop()'), { ok: true });
    await settingsEval(`(() => {
      const values = ${JSON.stringify(updated)};
      document.getElementById('theme').value = values.theme;
      document.getElementById('layout').value = values.layoutMode;
      document.getElementById('orientation').value = values.docxOrientation;
      document.getElementById('language').value = values.docxLanguage;
      document.getElementById('llm-base-url').value = values.llm.baseUrl;
      document.getElementById('llm-api-key').value = values.llm.apiKey;
      document.getElementById('llm-model').value = values.llm.model;
      document.getElementById('llm-system-prompt').value = values.llm.systemPrompt;
      document.getElementById('llm-temperature').value = String(values.llm.temperature);
      document.getElementById('settings-form').requestSubmit();
    })()`);
    for (let i = 0; i < 200; i++) {
      if (
        await settingsEval(
          "document.getElementById('settings-status').textContent === 'Настройки сохранены.'",
        )
      )
        break;
      await pause(50);
    }
    assert.equal(
      await settingsEval(
        "document.getElementById('settings-status').textContent",
      ),
      'Настройки сохранены.',
    );
    assert.deepEqual(
      JSON.parse(await fs.readFile(settingsPath, 'utf8')),
      updated,
    );
    await waitFor(
      "document.getElementById('workspace').dataset.layout === 'left-right'",
      'Left-right layout',
    );
    assert.equal(
      await editorText(),
      '# Несохранённый документ\n\nПредпросмотр',
    );
    assert.equal(
      await evaluate("document.querySelector('#preview h1').textContent"),
      'Несохранённый документ',
    );
    assert.match(window.getTitle(), /•/);
    assert.equal(
      await evaluate(
        "document.getElementById('splitter').getAttribute('aria-orientation')",
      ),
      'vertical',
    );
    const widths = () =>
      evaluate(
        "[document.getElementById('editor-pane').clientWidth, document.getElementById('preview-pane').clientWidth]",
      );
    const dragHorizontal = async (targetX) => {
      const point = await evaluate(
        "(() => { const r = document.getElementById('splitter').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()",
      );
      window.webContents.debugger.attach('1.3');
      try {
        await window.webContents.debugger.sendCommand(
          'Input.dispatchMouseEvent',
          { type: 'mousePressed', ...point, button: 'left', clickCount: 1 },
        );
        await window.webContents.debugger.sendCommand(
          'Input.dispatchMouseEvent',
          {
            type: 'mouseMoved',
            x: targetX,
            y: point.y,
            button: 'left',
            buttons: 1,
          },
        );
        await window.webContents.debugger.sendCommand(
          'Input.dispatchMouseEvent',
          {
            type: 'mouseReleased',
            x: targetX,
            y: point.y,
            button: 'left',
            clickCount: 1,
          },
        );
      } finally {
        window.webContents.debugger.detach();
      }
    };
    const initialWidths = await widths();
    const splitX = await evaluate(
      "(() => { const r = document.getElementById('splitter').getBoundingClientRect(); return r.x + r.width / 2; })()",
    );
    await dragHorizontal(splitX + 100);
    assert.ok(
      (await widths())[0] > initialWidths[0] + 50,
      'Horizontal drag increases editor width',
    );
    const workspaceBounds = await evaluate(
      "(() => { const r = document.getElementById('workspace').getBoundingClientRect(); return { left: r.left, right: r.right }; })()",
    );
    await dragHorizontal(workspaceBounds.left + 1);
    assert.ok(
      (await widths())[0] >= 79 && (await widths())[0] <= 81,
      'Editor minimum width',
    );
    await dragHorizontal(workspaceBounds.right - 1);
    assert.ok(
      (await widths())[1] >= 79 && (await widths())[1] <= 81,
      'Preview minimum width',
    );
    settingsWindow.close();
    await window.webContents.reload();
    await waitFor(
      "document.querySelector('.CodeMirror') && document.getElementById('workspace').dataset.layout === 'left-right'",
      'Settings persist on reload',
    );
    assert.deepEqual(await evaluate('window.api.getSettings()'), updatedPublic);
    const vertical = { ...updated, layoutMode: 'top-bottom' };
    await submitSettings(vertical);
    await waitFor(
      "document.getElementById('workspace').dataset.layout === 'top-bottom'",
      'Return to top-bottom',
    );
    assert.equal(
      await evaluate(
        "document.getElementById('splitter').getAttribute('aria-orientation')",
      ),
      'horizontal',
    );
    assert.deepEqual(
      JSON.parse(await fs.readFile(settingsPath, 'utf8')),
      vertical,
    );
    await evaluate(
      "document.getElementById('splitter').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))",
    );

    // Switching changes all panes, preserves the document, and survives a reload.
    assert.deepEqual(
      await evaluate(`(() => {
      const toggle = document.getElementById('theme-toggle');
      return [document.documentElement.dataset.theme, toggle.checked,
        toggle.type, toggle.getAttribute('role'), toggle.labels[0].textContent.trim(),
        document.querySelector('.toolbar').lastElementChild.contains(toggle)];
    })()`),
      ['dark', true, 'checkbox', 'switch', 'Тёмная тема', true],
    );
    await setText('# Тема\n\nПроверка');
    await waitFor(
      "document.querySelector('#preview h1')?.textContent === 'Тема'",
      'Theme preview',
    );
    const lightColors =
      await evaluate(`['.toolbar', '.CodeMirror', '.preview-pane'].map(
      selector => getComputedStyle(document.querySelector(selector)).backgroundColor)`);
    await click('theme-toggle');
    assert.deepEqual(
      await evaluate(
        "[document.documentElement.dataset.theme, document.getElementById('theme-toggle').checked]",
      ),
      ['light', false],
    );
    const darkColors =
      await evaluate(`['.toolbar', '.CodeMirror', '.preview-pane'].map(
      selector => getComputedStyle(document.querySelector(selector)).backgroundColor)`);
    assert.ok(darkColors.every((color, index) => color !== lightColors[index]));
    assert.equal(await editorText(), '# Тема\n\nПроверка');
    assert.equal(
      await evaluate("document.querySelector('#preview h1').textContent"),
      'Тема',
    );
    await window.webContents.reload();
    await waitFor(
      "document.documentElement.dataset.theme === 'light' && !!document.querySelector('.CodeMirror')",
      'Theme persists on reload',
    );
    assert.equal(
      await evaluate("document.getElementById('theme-toggle').checked"),
      false,
    );
    await evaluate("document.getElementById('theme-toggle').focus()");
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    await waitFor(
      "document.documentElement.dataset.theme === 'dark'",
      'Keyboard theme toggle',
    );
    assert.equal(
      await evaluate('document.documentElement.dataset.theme'),
      'dark',
    );
    assert.equal(
      await evaluate("document.getElementById('theme-toggle').checked"),
      true,
    );
    window.setSize(900, 600);
    await pause(100);
    const toolbarFits = await evaluate(`(() => {
      const toolbar = document.querySelector('.toolbar').getBoundingClientRect();
      return Array.from(document.querySelectorAll('.toolbar button, .theme-switch')).every(control => {
        const rect = control.getBoundingClientRect();
        return rect.left >= toolbar.left && rect.right <= toolbar.right;
      });
    })()`);
    window.setSize(1280, 800);
    await pause(100);

    // Formatting toolbar: hide/show, bold, italic, quote, heading and shortcuts.
    assert.equal(
      await evaluate("document.getElementById('format-toolbar').hidden"),
      true,
      'Format toolbar hidden by default',
    );
    assert.equal(
      await evaluate(
        "document.getElementById('format-toggle').getAttribute('aria-expanded')",
      ),
      'false',
    );
    assert.equal(
      await evaluate(
        "document.getElementById('format-toggle').getAttribute('aria-pressed')",
      ),
      'false',
    );
    await click('format-toggle');
    assert.equal(
      await evaluate("document.getElementById('format-toolbar').hidden"),
      false,
      'Format toolbar shown',
    );
    assert.equal(
      await evaluate(
        "document.getElementById('format-toggle').getAttribute('aria-expanded')",
      ),
      'true',
    );
    assert.equal(
      await evaluate(
        "document.getElementById('format-toggle').getAttribute('aria-pressed')",
      ),
      'true',
    );
    const cmSetSelection = (text, from, to) =>
      evaluate(`(() => {
        const cm = document.querySelector('.CodeMirror').CodeMirror;
        cm.setValue(${JSON.stringify(text)});
        cm.setSelection(${JSON.stringify(from)}, ${JSON.stringify(to)});
      })()`);
    const shortcut = (code, shift) =>
      evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', {
        code: ${JSON.stringify(code)}, ctrlKey: true, shiftKey: ${!!shift},
        bubbles: true, cancelable: true
      }))`);
    await cmSetSelection('текст', { line: 0, ch: 0 }, { line: 0, ch: 5 });
    await evaluate("document.getElementById('bold-button').click()");
    assert.equal(await editorText(), '**текст**', 'Bold wraps selection');
    await evaluate("document.getElementById('bold-button').click()");
    assert.equal(await editorText(), 'текст', 'Bold unwraps selection');
    await cmSetSelection('текст', { line: 0, ch: 0 }, { line: 0, ch: 5 });
    await evaluate("document.getElementById('italic-button').click()");
    assert.equal(await editorText(), '*текст*', 'Italic wraps selection');
    await evaluate("document.getElementById('italic-button').click()");
    assert.equal(await editorText(), 'текст', 'Italic unwraps selection');
    await cmSetSelection(
      'строка один\nстрока два',
      { line: 0, ch: 0 },
      { line: 1, ch: 10 },
    );
    await evaluate("document.getElementById('quote-button').click()");
    assert.equal(
      await editorText(),
      '> строка один\n> строка два',
      'Quote prefixes lines',
    );
    await evaluate("document.getElementById('quote-button').click()");
    assert.equal(
      await editorText(),
      'строка один\nстрока два',
      'Quote removes prefixes',
    );
    await evaluate(`(() => {
      const cm = document.querySelector('.CodeMirror').CodeMirror;
      cm.setValue('Заголовок');
      cm.setCursor({ line: 0, ch: 0 });
    })()`);
    await evaluate(`(() => {
      const select = document.getElementById('heading-select');
      select.value = '3';
      select.dispatchEvent(new Event('change'));
    })()`);
    assert.equal(await editorText(), '### Заголовок', 'Heading level 3');
    await evaluate(`(() => {
      const select = document.getElementById('heading-select');
      select.value = '0';
      select.dispatchEvent(new Event('change'));
    })()`);
    assert.equal(await editorText(), 'Заголовок', 'Heading clears');
    await cmSetSelection('слово', { line: 0, ch: 0 }, { line: 0, ch: 5 });
    await shortcut('KeyB', false);
    assert.equal(await editorText(), '**слово**', 'Ctrl+B bolds');
    await cmSetSelection('слово', { line: 0, ch: 0 }, { line: 0, ch: 5 });
    await shortcut('KeyI', false);
    assert.equal(await editorText(), '*слово*', 'Ctrl+I italicises');
    await cmSetSelection(
      'строка один\nстрока два',
      { line: 0, ch: 0 },
      { line: 1, ch: 10 },
    );
    await shortcut('KeyQ', true);
    assert.equal(
      await editorText(),
      '> строка один\n> строка два',
      'Ctrl+Shift+Q quotes',
    );
    await shortcut('KeyQ', true);
    assert.equal(
      await editorText(),
      'строка один\nстрока два',
      'Ctrl+Shift+Q unquotes',
    );
    await evaluate(`(() => {
      const cm = document.querySelector('.CodeMirror').CodeMirror;
      cm.setValue('Заголовок');
      cm.setCursor({ line: 0, ch: 0 });
    })()`);
    await evaluate("document.getElementById('heading-select').value = '2'");
    await shortcut('KeyH', true);
    assert.equal(await editorText(), '## Заголовок', 'Ctrl+Shift+H headings');
    await shortcut('KeyH', true);
    assert.equal(await editorText(), 'Заголовок', 'Ctrl+Shift+H unheadings');
    await click('format-toggle');
    assert.equal(
      await evaluate("document.getElementById('format-toolbar').hidden"),
      true,
      'Format toolbar hides again',
    );
    assert.equal(
      await evaluate(
        "document.getElementById('format-toggle').getAttribute('aria-pressed')",
      ),
      'false',
    );

    // Chat drawer lives in the status bar so the toolbar still fits at 900px.
    assert.equal(
      await evaluate("document.getElementById('chat-panel').hidden"),
      true,
      'Chat panel hidden by default',
    );
    assert.equal(
      await evaluate(
        "document.getElementById('chat-toggle').getAttribute('aria-pressed')",
      ),
      'false',
    );
    await click('chat-toggle');
    assert.equal(
      await evaluate("document.getElementById('chat-panel').hidden"),
      false,
      'Chat panel shown',
    );
    assert.equal(
      await evaluate("document.getElementById('content').firstElementChild.id"),
      'chat-panel',
      'Chat panel is left of the editor and preview',
    );
    assert.equal(
      await evaluate(
        "document.querySelector('.statusbar').firstElementChild.id",
      ),
      'chat-toggle',
      'Chat button is at the left of the status bar',
    );
    assert.equal(
      await evaluate(`(() => {
        const chat = document.getElementById('chat-panel').getBoundingClientRect();
        const editor = document.getElementById('editor-pane').getBoundingClientRect();
        return chat.right <= editor.left + 1;
      })()`),
      true,
      'Chat sits to the left of the editor',
    );
    assert.equal(
      await evaluate(
        "document.getElementById('chat-toggle').getAttribute('aria-pressed')",
      ),
      'true',
    );
    assert.equal(
      await evaluate("document.getElementById('chat-insert').disabled"),
      true,
      'Nothing to insert before an answer',
    );
    assert.equal(
      await evaluate("document.getElementById('chat-stop').disabled"),
      true,
      'Stop is disabled while idle',
    );
    await click('chat-toggle');
    assert.equal(
      await evaluate("document.getElementById('chat-panel').hidden"),
      true,
      'Chat panel hides again',
    );
    assert.equal(
      await evaluate(
        "document.getElementById('chat-toggle').getAttribute('aria-pressed')",
      ),
      'false',
    );
    assert.equal(
      await evaluate(
        "document.querySelectorAll('#chat-messages .chat-empty').length",
      ),
      1,
      'Empty chat shows a single placeholder',
    );
    for (let round = 0; round < 3; round++) {
      await click('chat-toggle');
      await click('chat-toggle');
    }
    assert.equal(
      await evaluate(
        "document.querySelectorAll('#chat-messages .chat-empty').length",
      ),
      1,
      'Toggling the chat does not duplicate the empty placeholder',
    );
    assert.equal(
      await evaluate(
        "document.querySelector('#chat-messages .chat-empty')?.textContent",
      ),
      'Задайте вопрос или попросите составить текст. Ответ можно вставить в редактор.',
    );

    // Token maps are zero-based, end-exclusive, and only generated by the parser.
    const mappedText = [
      '# Heading',
      '',
      'First paragraph',
      'continued',
      '',
      '- Outer',
      '  - Inner',
      '  - Next',
      '- Last',
      '',
      '```js',
      'const value = 1;',
      '```',
      '',
      '| A | B |',
      '| --- | --- |',
      '| one | two |',
      '',
      '> Quote',
      '> continued',
      '',
      '<div data-line-start="999" data-line-end="1000" data-evil="yes">forged</div>',
      '',
      '[safe link](https://example.org/)',
    ].join('\n');
    await setText(mappedText);
    await waitFor(
      "document.querySelector('#preview a')?.textContent === 'safe link'",
      'Mapped preview rendered',
    );
    const map = (selector) =>
      evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        return element && [element.getAttribute('data-line-start'), element.getAttribute('data-line-end')];
      })()`);
    for (const [selector, range] of [
      ['#preview h1', ['0', '1']],
      ['#preview > p', ['2', '4']],
      ['#preview > ul', ['5', '10']],
      ['#preview > ul > li', ['5', '8']],
      ['#preview ul ul > li', ['6', '7']],
      ['#preview pre', ['10', '13']],
      ['#preview table', ['14', '17']],
      ['#preview blockquote', ['18', '20']],
      ['#preview blockquote p', ['18', '20']],
    ]) {
      assert.deepEqual(
        await map(selector),
        range,
        `Source map for ${selector}`,
      );
    }
    assert.equal(
      await evaluate(
        'document.querySelectorAll(\'#preview div, #preview [data-evil], #preview [data-line-start="999"]\').length',
      ),
      0,
    );
    assert.ok(
      await evaluate(
        "document.getElementById('preview').textContent.includes('<div data-line-start=\"999\"')",
      ),
    );
    const cursor = () =>
      evaluate(
        "document.querySelector('.CodeMirror').CodeMirror.getCursor().line",
      );
    const clickPreview = (selector, options = {}) =>
      evaluate(
        `document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...${JSON.stringify(options)} }))`,
      );
    await clickPreview('#preview ul ul > li');
    assert.equal(
      await cursor(),
      6,
      'Nested list click selects its own source line',
    );
    await clickPreview('#preview pre code');
    assert.equal(await cursor(), 10, 'Code child click selects the fence');
    await clickPreview('#preview table td');
    assert.equal(await cursor(), 16, 'Table cell click selects its mapped row');
    await clickPreview('#preview blockquote p');
    assert.equal(await cursor(), 18, 'Quote click selects its source');
    await clickPreview('#preview', {});
    assert.equal(await cursor(), 18, 'Unmapped preview background is harmless');
    await clickPreview('#preview h1', { button: 2 });
    assert.equal(await cursor(), 18, 'Non-primary clicks do not navigate');
    await clickPreview('#preview a');
    for (let i = 0; i < 200 && externalUrls.length === 0; i++) await pause(50);
    assert.deepEqual(externalUrls, ['https://example.org/']);
    assert.equal(
      await cursor(),
      18,
      'Following a link does not move the editor',
    );
    externalUrls.length = 0;
    // A click on old DOM during the debounce must not use stale source maps.
    await evaluate(`(() => {
      const editor = document.querySelector('.CodeMirror').CodeMirror;
      editor.setValue('Changed before rendering');
      editor.setCursor({ line: 0, ch: 0 });
      document.querySelector('#preview ul ul > li').click();
    })()`);
    assert.equal(await cursor(), 0, 'Stale preview clicks are ignored');

    // Many short blocks ensure there is something to scroll in either layout.
    const longLines = Array.from({ length: 100 }, (_, i) => `Block ${i}\n`);
    const longText = longLines.join('\n');
    const frames = () =>
      evaluate(
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
      );
    const setCursor = (line) =>
      evaluate(
        `document.querySelector('.CodeMirror').CodeMirror.setCursor({ line: ${line}, ch: 0 })`,
      );
    const blockVisible = (index) =>
      evaluate(`(() => {
      const preview = document.getElementById('preview');
      const block = preview.children[${index}];
      const p = preview.getBoundingClientRect(), b = block.getBoundingClientRect();
      return b.top >= p.top - 1 && b.bottom <= p.bottom + 1;
    })()`);
    await setText(longText);
    await waitFor(
      "document.querySelector('#preview')?.children.length === 100",
      'Long preview rendered',
    );
    for (const layout of ['top-bottom', 'left-right']) {
      const layoutSettings = layout === 'top-bottom' ? vertical : updated;
      await submitSettings(layoutSettings);
      await waitFor(
        `document.getElementById('workspace').dataset.layout === ${JSON.stringify(layout)}`,
        `Layout ${layout}`,
      );
      await setCursor(0);
      await frames();
      await setCursor(160);
      await frames();
      assert.ok(
        await blockVisible(80),
        `Distant cursor scrolls preview in ${layout}`,
      );
      assert.ok(
        await evaluate("document.getElementById('preview').scrollTop > 0"),
      );
      // A blank line has no containing block; the nearest preceding block wins.
      await setCursor(0);
      await frames();
      await setCursor(161);
      await frames();
      assert.ok(
        await blockVisible(80),
        `Blank source line falls back to preceding block in ${layout}`,
      );
      await clickPreview('#preview p:nth-child(75)');
      assert.equal(await cursor(), 148, `Preview click navigates in ${layout}`);
    }
    // Dispatch an actual mouse click at a visible block, not just a DOM event.
    await setCursor(0);
    await frames();
    // Cursor sync may have scrolled away; make the target visible again.
    await evaluate(
      "document.querySelector('#preview p:nth-child(75)').scrollIntoView({ block: 'center' })",
    );
    const mousePoint = await evaluate(`(() => {
      const r = document.querySelector('#preview p:nth-child(75)').getBoundingClientRect();
      return { x: Math.round(r.left + 10), y: Math.round(r.top + r.height / 2) };
    })()`);
    window.webContents.sendInputEvent({
      type: 'mouseDown',
      ...mousePoint,
      button: 'left',
      clickCount: 1,
    });
    window.webContents.sendInputEvent({
      type: 'mouseUp',
      ...mousePoint,
      button: 'left',
      clickCount: 1,
    });
    await waitFor(
      "document.querySelector('.CodeMirror').CodeMirror.getCursor().line === 148",
      'Mouse preview navigation',
    );
    // Real keyboard navigation raises cursorActivity too.
    await setCursor(0);
    await frames();
    await evaluate("document.querySelector('.CodeMirror').CodeMirror.focus()");
    window.webContents.sendInputEvent({
      type: 'keyDown',
      keyCode: 'End',
      modifiers: ['control'],
    });
    window.webContents.sendInputEvent({
      type: 'keyUp',
      keyCode: 'End',
      modifiers: ['control'],
    });
    await waitFor(
      "document.querySelector('.CodeMirror').CodeMirror.getCursor().line >= 198",
      'Keyboard cursor movement',
    );
    await frames();
    assert.ok(
      await blockVisible(99),
      'Keyboard cursor movement scrolls preview',
    );
    await setText('# Rerendered\n\n' + longText);
    await waitFor(
      "document.querySelector('#preview h1')?.textContent === 'Rerendered'",
      'Preview rerendered',
    );
    await setCursor(164);
    await frames();
    assert.ok(await blockVisible(82), 'New maps synchronize after rerender');
    await clickPreview('#preview p:nth-child(82)');
    assert.equal(
      await cursor(),
      162,
      'Preview click uses new maps after rerender',
    );
    await submitSettings(vertical);
    await waitFor(
      "document.getElementById('workspace').dataset.layout === 'top-bottom'",
      'Restore layout',
    );

    const text =
      '# Проверка\n\n**Жирный** и [ссылка](https://example.org/)\n\n- Первый\n- Второй\n\n![Локально](pixel.png)';
    const input = path.join(root, 'input.markdown');
    await fs.writeFile(input, text, 'utf8');
    await fs.writeFile(
      path.join(root, 'pixel.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=',
        'base64',
      ),
    );
    openResponses.push({ canceled: false, filePaths: [input] });
    messageResponses.push(1); // Discard the unsaved '# Rerendered' buffer.
    await click('open-button');
    assert.equal(await editorText(), text);
    assert.match(window.getTitle(), /input.markdown/);
    assert.deepEqual(openOptions.at(-1).filters[0].extensions, [
      'md',
      'markdown',
    ]);
    await waitFor(
      "document.querySelector('#preview h1')?.textContent === 'Проверка'",
      'Preview heading',
    );
    await waitFor(
      "document.querySelector('#preview img')?.naturalWidth === 1",
      'Local image preview',
    );
    assert.equal(
      await evaluate("document.querySelectorAll('#preview li').length"),
      2,
    );
    await evaluate("document.querySelector('#preview a').click()");
    await pause(100);
    assert.deepEqual(externalUrls, ['https://example.org/']);

    // Exercise the real draggable splitter via Chromium's input protocol.
    const sizes = () =>
      evaluate(
        "({ top: document.getElementById('editor-pane').clientHeight, bottom: document.getElementById('preview-pane').clientHeight })",
      );
    const initial = await sizes();
    assert.ok(Math.abs(initial.top - initial.bottom) <= 1);
    const bounds = await evaluate(
      "(() => { const r = document.getElementById('splitter').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()",
    );
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: bounds.x,
      y: bounds.y,
      button: 'left',
      clickCount: 1,
    });
    await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: bounds.x,
      y: bounds.y + 60,
      button: 'left',
      buttons: 1,
    });
    await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: bounds.x,
      y: bounds.y + 60,
      button: 'left',
      clickCount: 1,
    });
    window.webContents.debugger.detach();
    await pause(100);
    const dragged = await sizes();
    assert.ok(
      dragged.top > initial.top + 30,
      'Dragging increases editor height',
    );
    const draggedRatio = dragged.top / (dragged.top + dragged.bottom);
    window.setSize(1100, 700);
    await pause(150);
    const resized = await sizes();
    assert.ok(
      Math.abs(resized.top / (resized.top + resized.bottom) - draggedRatio) <
        0.01,
    );
    await evaluate(
      "document.getElementById('splitter').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))",
    );
    const reset = await sizes();
    assert.ok(Math.abs(reset.top - reset.bottom) <= 1);

    const changed = text + '\n\nИзменения';
    await setText(changed);
    await waitFor(
      "document.getElementById('document-stats').textContent.includes('Символов:') && document.querySelector('#preview').textContent.includes('Изменения')",
      'Updated preview',
    );
    const mdTarget = path.join(root, 'saved');
    saveResponses.push({ canceled: false, filePath: mdTarget });
    await click('save-button');
    assert.equal(await fs.readFile(`${mdTarget}.md`, 'utf8'), changed);
    assert.match(window.getTitle(), /saved.md/);
    assert.match(saveOptions.at(-1).defaultPath, /input.markdown$/);

    // Extension appending must not overwrite another file without confirmation.
    await setText('Не перезаписывать');
    saveResponses.push({ canceled: false, filePath: mdTarget });
    messageResponses.push(0);
    await click('save-button');
    assert.equal(await fs.readFile(`${mdTarget}.md`, 'utf8'), changed);
    saveResponses.push({ canceled: false, filePath: mdTarget });
    messageResponses.push(1);
    await click('save-button');
    assert.equal(
      await fs.readFile(`${mdTarget}.md`, 'utf8'),
      'Не перезаписывать',
    );

    const docxTarget = path.join(root, 'export');
    saveResponses.push({ canceled: false, filePath: docxTarget });
    await click('docx-button');
    const exported = await JSZip.loadAsync(
      await fs.readFile(`${docxTarget}.docx`),
      { checkCRC32: true },
    );
    assert.match(
      await exported.file('word/document.xml').async('string'),
      /Не перезаписывать/,
    );
    const assertDocxSettings = async (zip) => {
      const documentXml = await zip.file('word/document.xml').async('string');
      const stylesXml = await zip.file('word/styles.xml').async('string');
      assert.match(documentXml, /<w:pgSz\b[^>]*w:orient="landscape"/);
      assert.match(stylesXml, /<w:lang\b[^>]*w:val="en-US"/);
    };
    await assertDocxSettings(exported);
    assert.match(saveOptions.at(-1).defaultPath, /saved.docx$/);
    assert.deepEqual(saveOptions.at(-1).filters[0].extensions, ['docx']);

    await clipboard.writeText('# Только из буфера');
    const clipboardTarget = path.join(root, 'clipboard.docx');
    saveResponses.push({ canceled: false, filePath: clipboardTarget });
    await click('clipboard-button');
    const clipZip = await JSZip.loadAsync(await fs.readFile(clipboardTarget));
    const clipXml = await clipZip.file('word/document.xml').async('string');
    await assertDocxSettings(clipZip);
    assert.match(clipXml, /Только из буфера/);
    assert.doesNotMatch(clipXml, /Не перезаписывать/);
    assert.equal(await editorText(), 'Не перезаписывать');
    clipboard.clear();
    const emptyTarget = path.join(root, 'empty.docx');
    saveResponses.push({ canceled: false, filePath: emptyTarget });
    await click('clipboard-button');
    assert.ok(
      (await JSZip.loadAsync(await fs.readFile(emptyTarget))).file(
        'word/document.xml',
      ),
    );

    for (const id of [
      'open-button',
      'save-button',
      'docx-button',
      'clipboard-button',
    ]) {
      const before = await editorText();
      const reads = clipboardReads;
      await click(id);
      assert.equal(await editorText(), before);
      // The clipboard button reads the system clipboard exactly once; the other
      // buttons must not touch it.
      if (id === 'clipboard-button') assert.equal(clipboardReads, reads + 1);
      else assert.equal(clipboardReads, reads);
    }

    const beforeError = await editorText();
    openResponses.push({
      canceled: false,
      filePaths: [path.join(root, 'missing.md')],
    });
    await click('open-button');
    assert.equal(await editorText(), beforeError);
    assert.equal(messages.at(-1).type, 'error');
    saveResponses.push({
      canceled: false,
      filePath: path.join(root, 'missing-directory', 'file.md'),
    });
    await click('save-button');
    assert.equal(messages.at(-1).type, 'error');
    const unsafeResult = await evaluate(
      "window.api.openExternal('file:///etc/passwd')",
    );
    assert.ok(unsafeResult.error);
    assert.equal(externalUrls.length, 1);

    await setText(
      '<script>window.previewExecuted = true</script>\n\n![Сеть](https://example.org/tracker.png)',
    );
    await waitFor(
      "document.querySelector('#preview').textContent.includes('[Изображение: Сеть]')",
      'Remote images blocked',
    );
    assert.equal(await evaluate('window.previewExecuted'), undefined);
    assert.equal(
      await evaluate(
        "document.querySelectorAll('#preview script, #preview img').length",
      ),
      0,
    );

    messageResponses.length = 0;
    messageResponses.push(1); // Discard the unsaved buffer before New.
    await click('new-button');
    assert.equal(await editorText(), '');
    assert.equal(
      await evaluate("document.getElementById('preview').innerHTML"),
      '',
    );
    assert.match(window.getTitle(), /Без названия/);
    assert.equal(
      await evaluate(
        "document.querySelector('.CodeMirror').CodeMirror.hasFocus()",
      ),
      true,
    );
    assert.equal(toolbarFits, true, 'Toolbar controls fit at minimum width');
    await fs.rm(root, { recursive: true, force: true });
    root = null;
    console.log(
      'Electron smoke test passed: Russian UI, secure IPC, preview, local images, splitter, file dialogs, DOCX, clipboard, cancellations and errors.',
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    console.error('Dialogs:', messages, 'Open calls:', openOptions);
    const failedWindow = BrowserWindow.getAllWindows()[0];
    if (failedWindow)
      console.error(
        'Renderer:',
        await failedWindow.webContents
          .executeJavaScript(
            "({ status: document.getElementById('status')?.textContent, parser: typeof window.markdownit, sanitizer: typeof DOMPurify })",
          )
          .catch(() => null),
      );
    if (root)
      await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    app.exit(1);
  }
})();
