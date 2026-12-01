declare const markdownit: typeof import('markdown-it');
declare const DOMPurify: {
  sanitize(html: string, options: object): DocumentFragment;
};
type Result = {
  ok?: boolean;
  canceled?: boolean;
  error?: string;
  text?: string;
  fileName?: string;
  filePath?: string;
};
type API = import('../shared/types').SettingsApi &
  import('../shared/types').LlmApi &
  import('../shared/types').DocumentApi & {
    initialTheme: import('../shared/types').ThemeMode;
    newDocument(): Promise<Result>;
    setDocumentEdited(value: boolean): Promise<Result>;
    openMarkdownFile(): Promise<Result>;
    saveMarkdownFile(payload: { markdown: string }): Promise<Result>;
    saveDocxFromMarkdown(payload: { markdown: string }): Promise<Result>;
    saveDocxFromClipboard(): Promise<Result>;
    openExternal(url: string): Promise<Result>;
  };
interface Window {
  api: API;
}

(() => {
  'use strict';
  const element = <T extends HTMLElement>(id: string): T =>
    document.getElementById(id) as T;
  const CodeMirror = (
    window as unknown as { CodeMirror: typeof import('codemirror') }
  ).CodeMirror;
  const editor = CodeMirror.fromTextArea(
    element<HTMLTextAreaElement>('editor'),
    {
      mode: 'gfm',
      lineNumbers: true,
      lineWrapping: false,
      indentUnit: 2,
      tabSize: 2,
      viewportMargin: 12,
      extraKeys: { Tab: (instance) => instance.replaceSelection('  ') },
    },
  );
  const parser = markdownit({ html: false, linkify: true, breaks: false });
  const preview = element<HTMLElement>('preview');
  // The default code renderers emit their own <pre>, ignoring token attributes.
  for (const type of ['fence', 'code_block'] as const) {
    const renderCode = parser.renderer.rules[type];
    if (renderCode) {
      parser.renderer.rules[type] = (tokens, index, options, env, renderer) => {
        const token = tokens[index];
        const html = renderCode(tokens, index, options, env, renderer);
        return token?.map
          ? html.replace(
              '<pre',
              `<pre data-line-start="${token.map[0]}" data-line-end="${token.map[1]}"`,
            )
          : html;
      };
    }
  }
  type MappedBlock = { element: HTMLElement; start: number; end: number };
  let mappedBlocks: MappedBlock[] = [];
  let previewStale = true;
  let syncFrame = 0;
  let navigatingPreview = false;
  function schedulePreviewSync(): void {
    if (navigatingPreview || syncFrame) return;
    syncFrame = requestAnimationFrame(() => {
      syncFrame = 0;
      if (previewStale) return;
      const line = editor.getCursor().line;
      let best: MappedBlock | undefined;
      for (const block of mappedBlocks) {
        if (block.start > line) continue;
        if (
          !best ||
          (line < block.end && line >= best.end) ||
          (line < block.end === line < best.end &&
            (block.start > best.start ||
              (block.start === best.start && block.end <= best.end)))
        )
          best = block;
      }
      if (!best) return;
      const previewBounds = preview.getBoundingClientRect();
      const blockBounds = best.element.getBoundingClientRect();
      const top = blockBounds.top - previewBounds.top + preview.scrollTop;
      const bottom = top + blockBounds.height;
      if (top < preview.scrollTop) preview.scrollTop = top;
      else if (bottom > preview.scrollTop + preview.clientHeight)
        preview.scrollTop =
          blockBounds.height > preview.clientHeight
            ? top
            : bottom - preview.clientHeight;
    });
  }
  editor.on('cursorActivity', schedulePreviewSync);
  const workspace = element<HTMLElement>('workspace');
  const splitter = element<HTMLElement>('splitter');
  const status = element<HTMLElement>('status');
  const stats = element<HTMLElement>('document-stats');
  const themeToggle = element<HTMLInputElement>('theme-toggle');
  const themeStorageKey = 'markdown-editor-theme';
  type ThemeMode = import('../shared/types').ThemeMode;
  function applyTheme(theme: ThemeMode): void {
    document.documentElement.dataset.theme = theme;
    themeToggle.checked = theme === 'dark';
  }
  function cachedTheme(): ThemeMode {
    try {
      return localStorage.getItem(themeStorageKey) === 'dark'
        ? 'dark'
        : 'light';
    } catch {
      return 'light';
    }
  }
  // The main process passes the saved theme through the preload, so the first
  // paint already uses the right palette. localStorage remains a cache for the
  // short interval before settings are read.
  applyTheme(window.api.initialTheme === 'dark' ? 'dark' : cachedTheme());
  themeToggle.addEventListener('change', () => {
    const theme: ThemeMode = themeToggle.checked ? 'dark' : 'light';
    applyTheme(theme);
    try {
      localStorage.setItem(themeStorageKey, theme);
    } catch {
      // Theme switching remains available if browser storage is disabled.
    }
    // The settings file is the source of truth; the renderer only caches it.
    window.api.setTheme(theme).catch(reportError);
  });
  const buttons = [
    ...document.querySelectorAll<HTMLButtonElement>('.toolbar button'),
  ];
  let previewTimer: ReturnType<typeof setTimeout>;
  let ratio = 0.5;
  let layout: import('../shared/types').EditorLayout = 'top-bottom';
  let loadingDocument = false;
  let busy = false;
  let savedText = '';
  let lastDirty = false;
  let fileName = 'Без названия';

  // --- Formatting toolbar -------------------------------------------------
  type Position = import('codemirror').Position;
  const formatToolbar = element<HTMLElement>('format-toolbar');
  const formatToggle = element<HTMLButtonElement>('format-toggle');
  const boldButton = element<HTMLButtonElement>('bold-button');
  const italicButton = element<HTMLButtonElement>('italic-button');
  const quoteButton = element<HTMLButtonElement>('quote-button');
  const headingSelect = element<HTMLSelectElement>('heading-select');
  const formatStorageKey = 'markdown-editor-format-toolbar';
  function applyFormatToolbar(visible: boolean): void {
    formatToolbar.hidden = !visible;
    formatToggle.setAttribute('aria-expanded', String(visible));
    formatToggle.setAttribute('aria-pressed', String(visible));
    try {
      localStorage.setItem(formatStorageKey, visible ? 'visible' : 'hidden');
    } catch {
      // Toolbar visibility still works if browser storage is unavailable.
    }
  }
  try {
    applyFormatToolbar(localStorage.getItem(formatStorageKey) === 'visible');
  } catch {
    applyFormatToolbar(false);
  }
  formatToggle.addEventListener('click', () => {
    applyFormatToolbar(formatToolbar.hidden === true);
    if (!formatToolbar.hidden) editor.focus();
  });
  function runFormatting(action: () => void): void {
    if (busy) return;
    editor.focus();
    action();
    editor.focus();
  }
  function currentOrWordSelection(): {
    text: string;
    from: Position;
    to: Position;
  } | null {
    const selected = editor.getSelection();
    if (selected)
      return {
        text: selected,
        from: editor.getCursor('from'),
        to: editor.getCursor('to'),
      };
    const cursor = editor.getCursor();
    const line = editor.getLine(cursor.line);
    const isWordChar = (ch: string): boolean => /\p{L}|\p{N}|_/u.test(ch);
    let start = cursor.ch;
    let end = cursor.ch;
    while (start > 0 && isWordChar(line.charAt(start - 1))) start--;
    while (end < line.length && isWordChar(line.charAt(end))) end++;
    if (start === end) return null;
    return {
      text: line.slice(start, end),
      from: { line: cursor.line, ch: start },
      to: { line: cursor.line, ch: end },
    };
  }
  function toggleInline(marker: string): void {
    const sel = currentOrWordSelection();
    if (!sel) {
      const cursor = editor.getCursor();
      editor.replaceRange(marker + marker, cursor);
      editor.setCursor({ line: cursor.line, ch: cursor.ch + marker.length });
      return;
    }
    const wrapped =
      sel.text.length > marker.length * 2 &&
      sel.text.startsWith(marker) &&
      sel.text.endsWith(marker);
    editor.setSelection(sel.from, sel.to);
    editor.replaceSelection(
      wrapped
        ? sel.text.slice(marker.length, -marker.length)
        : marker + sel.text + marker,
      'around',
    );
  }
  function toggleBlockquote(): void {
    const from = editor.getCursor('from');
    const to = editor.getCursor('to');
    const start = Math.min(from.line, to.line);
    const end = Math.max(from.line, to.line);
    editor.operation(() => {
      let allQuoted = true;
      for (let i = start; i <= end; i++) {
        const line = editor.getLine(i);
        if (line.trim() && !/^>\s?/.test(line)) {
          allQuoted = false;
          break;
        }
      }
      for (let i = end; i >= start; i--) {
        const line = editor.getLine(i);
        if (allQuoted) {
          if (/^>\s?/.test(line))
            editor.replaceRange(
              line.startsWith('> ') ? line.slice(2) : line.slice(1),
              { line: i, ch: 0 },
              { line: i, ch: line.length },
            );
        } else {
          editor.replaceRange(
            `> ${line}`,
            { line: i, ch: 0 },
            { line: i, ch: line.length },
          );
        }
      }
    });
  }
  function applyHeading(level: number): void {
    const from = editor.getCursor('from');
    const to = editor.getCursor('to');
    const start = Math.min(from.line, to.line);
    const end = Math.max(from.line, to.line);
    editor.operation(() => {
      for (let i = start; i <= end; i++) {
        const line = editor.getLine(i);
        if (!line.trim()) continue;
        const stripped = line.replace(/^\s*#{1,6}\s+/, '');
        const next = level > 0 ? `${'#'.repeat(level)} ${stripped}` : stripped;
        editor.replaceRange(
          next,
          { line: i, ch: 0 },
          { line: i, ch: line.length },
        );
      }
    });
  }
  function toggleHeading(level: number): void {
    const from = editor.getCursor('from');
    const to = editor.getCursor('to');
    const start = Math.min(from.line, to.line);
    const end = Math.max(from.line, to.line);
    let all = true;
    for (let i = start; i <= end; i++) {
      const line = editor.getLine(i);
      if (!line.trim()) continue;
      const match = line.match(/^\s*(#{1,6})\s+/);
      if (!match?.[1] || match[1].length !== level) {
        all = false;
        break;
      }
    }
    applyHeading(all ? 0 : level);
  }
  const formats = {
    bold: () => toggleInline('**'),
    italic: () => toggleInline('*'),
    quote: toggleBlockquote,
    heading: () => toggleHeading(Number(headingSelect.value) || 1),
  };
  boldButton.addEventListener('click', () => runFormatting(formats.bold));
  italicButton.addEventListener('click', () => runFormatting(formats.italic));
  quoteButton.addEventListener('click', () => runFormatting(formats.quote));
  headingSelect.addEventListener('change', () =>
    runFormatting(() => applyHeading(Number(headingSelect.value))),
  );
  for (const button of [boldButton, italicButton, quoteButton]) {
    button.addEventListener('mousedown', (event) => {
      if (event.button === 0) event.preventDefault();
    });
  }
  const shortcutFormats: Record<string, () => void> = {
    KeyB: formats.bold,
    KeyI: formats.italic,
    KeyQ: formats.quote,
    KeyH: formats.heading,
  };

  // --- LLM chat -----------------------------------------------------------
  type ChatMessage = import('../shared/types').ChatMessage;
  const chatPanel = element<HTMLElement>('chat-panel');
  const chatToggle = element<HTMLButtonElement>('chat-toggle');
  const chatClose = element<HTMLButtonElement>('chat-close');
  const chatForm = element<HTMLFormElement>('chat-form');
  const chatInput = element<HTMLTextAreaElement>('chat-input');
  const chatMessages = element<HTMLElement>('chat-messages');
  const chatSend = element<HTMLButtonElement>('chat-send');
  const chatStop = element<HTMLButtonElement>('chat-stop');
  const chatInsert = element<HTMLButtonElement>('chat-insert');
  const chatClear = element<HTMLButtonElement>('chat-clear');
  const chatStatusEl = element<HTMLElement>('chat-status');
  const chatStorageKey = 'markdown-editor-chat-open';
  const conversation: ChatMessage[] = [];
  let chatStreaming = false;
  let streamedText = '';
  let pendingInsert = '';
  let activeBubble: HTMLElement | null = null;

  function setChatStatus(text: string): void {
    chatStatusEl.textContent = text;
  }
  function showChatEmpty(): void {
    if (chatMessages.querySelector('.chat-message, .chat-empty')) return;
    const empty = document.createElement('div');
    empty.className = 'chat-empty';
    empty.textContent =
      'Задайте вопрос или попросите составить текст. Ответ можно вставить в редактор.';
    chatMessages.append(empty);
  }
  function appendChatMessage(
    role: 'user' | 'assistant' | 'error',
    text: string,
  ): HTMLElement {
    for (const placeholder of chatMessages.querySelectorAll('.chat-empty'))
      placeholder.remove();
    const bubble = document.createElement('div');
    bubble.className = `chat-message ${role}`;
    const label = document.createElement('span');
    label.className = 'chat-role';
    label.textContent =
      role === 'user' ? 'Вы' : role === 'error' ? 'Ошибка' : 'Модель';
    const body = document.createElement('span');
    body.className = 'chat-text';
    body.textContent = text;
    bubble.append(label, body);
    chatMessages.append(bubble);
    chatMessages.scrollTop = chatMessages.scrollHeight;
    return bubble;
  }
  function bubbleBody(bubble: HTMLElement): HTMLElement {
    return bubble.querySelector<HTMLElement>('.chat-text') as HTMLElement;
  }
  function updateChatControls(): void {
    chatSend.disabled = busy || chatStreaming;
    chatStop.disabled = !chatStreaming;
    chatInput.disabled = busy || chatStreaming;
    chatInsert.disabled = busy || chatStreaming || !pendingInsert;
    chatClear.disabled = busy || chatStreaming;
  }
  function applyChatPanel(visible: boolean): void {
    chatPanel.hidden = !visible;
    chatToggle.setAttribute('aria-expanded', String(visible));
    chatToggle.setAttribute('aria-pressed', String(visible));
    try {
      localStorage.setItem(chatStorageKey, visible ? 'open' : 'closed');
    } catch {
      // The panel still works if browser storage is unavailable.
    }
    if (visible) {
      showChatEmpty();
      updateChatControls();
      chatInput.focus();
    } else {
      editor.focus();
    }
    applySplit();
  }
  const unsubscribeChatChunks = window.api.onLlmChunk((text) => {
    if (!chatStreaming || !activeBubble) return;
    streamedText += text;
    bubbleBody(activeBubble).textContent = streamedText;
    chatMessages.scrollTop = chatMessages.scrollHeight;
  });
  window.addEventListener('unload', unsubscribeChatChunks, { once: true });
  async function sendChat(): Promise<void> {
    if (busy || chatStreaming) return;
    const prompt = chatInput.value.trim();
    if (!prompt) {
      chatInput.focus();
      return;
    }
    chatInput.value = '';
    // The main process rejects histories over 100 messages; trim the oldest
    // turns before that happens, keeping the most recent context.
    if (conversation.length >= 98)
      conversation.splice(0, conversation.length - 96);
    pendingInsert = '';
    conversation.push({ role: 'user', content: prompt });
    appendChatMessage('user', prompt);
    streamedText = '';
    activeBubble = appendChatMessage('assistant', '');
    bubbleBody(activeBubble).textContent = '…';
    chatStreaming = true;
    // Streaming every fragment through a polite live region would make screen
    // readers repeat the whole answer. Announce the final state instead.
    chatMessages.setAttribute('aria-live', 'off');
    updateChatControls();
    setChatStatus('Модель отвечает…');
    try {
      const result = await window.api.llmChat({ messages: conversation });
      const last = conversation.at(-1);
      if (result?.error) {
        activeBubble.remove();
        appendChatMessage('error', result.error);
        setChatStatus('');
        if (last?.role === 'user' && last.content === prompt)
          conversation.pop();
      } else if (result?.stopped) {
        const answer = streamedText.trim();
        if (answer) {
          conversation.push({ role: 'assistant', content: answer });
          pendingInsert = answer;
          setChatStatus('Ответ остановлен.');
        } else {
          activeBubble.remove();
          setChatStatus('Ответ остановлен до генерации текста.');
          if (last?.role === 'user' && last.content === prompt)
            conversation.pop();
        }
      } else {
        const answer = streamedText.trim();
        if (answer) {
          conversation.push({ role: 'assistant', content: answer });
          pendingInsert = answer;
          setChatStatus('');
        } else {
          activeBubble.remove();
          appendChatMessage('error', 'Модель вернула пустой ответ.');
          setChatStatus('');
          if (last?.role === 'user' && last.content === prompt)
            conversation.pop();
        }
      }
    } catch (error) {
      activeBubble?.remove();
      appendChatMessage(
        'error',
        error instanceof Error ? error.message : String(error),
      );
      setChatStatus('');
      const last = conversation.at(-1);
      if (last?.role === 'user' && last.content === prompt) conversation.pop();
    } finally {
      chatStreaming = false;
      activeBubble = null;
      chatMessages.setAttribute('aria-live', 'polite');
      updateChatControls();
    }
  }
  function insertChatAnswer(): void {
    if (busy || chatStreaming) return;
    const text = pendingInsert.trim();
    if (!text) return;
    const from = editor.getCursor('from');
    const to = editor.getCursor('to');
    const fromLine = editor.getLine(from.line);
    const toLine = editor.getLine(to.line);
    const before =
      from.ch > 0 && fromLine.slice(0, from.ch).trim() ? '\n\n' : '';
    const after = to.ch < toLine.length ? '\n\n' : '';
    editor.focus();
    editor.replaceRange(before + text + after, from, to);
    editor.focus();
    // The answer can only be inserted once; the user can ask for another one.
    pendingInsert = '';
    updateChatControls();
    setChatStatus('Ответ вставлен в редактор.');
  }
  try {
    applyChatPanel(localStorage.getItem(chatStorageKey) === 'open');
  } catch {
    applyChatPanel(false);
  }
  chatToggle.addEventListener('click', () =>
    applyChatPanel(chatPanel.hidden === true),
  );
  chatClose.addEventListener('click', () => applyChatPanel(false));
  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void sendChat();
  });
  chatStop.addEventListener('click', () => {
    window.api.llmStop().catch(reportError);
  });
  chatInsert.addEventListener('click', insertChatAnswer);
  chatClear.addEventListener('click', () => {
    if (chatStreaming) return;
    conversation.length = 0;
    pendingInsert = '';
    streamedText = '';
    chatMessages.replaceChildren();
    setChatStatus('');
    showChatEmpty();
    updateChatControls();
    chatInput.focus();
  });
  chatInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendChat();
    }
  });

  function reportError(error: unknown): void {
    status.textContent = `Ошибка: ${error instanceof Error ? error.message : String(error)}`;
  }
  function notifyDirty(value: boolean): void {
    if (lastDirty === value) return;
    lastDirty = value;
    window.api.setDocumentEdited(value).catch(reportError);
  }
  /**
   * Returns true when it is safe to replace the current document. The main
   * process owns the dialog so the same question is asked on window close.
   */
  async function confirmDiscardIfNeeded(): Promise<boolean> {
    if (!lastDirty) return true;
    let confirmation: import('../shared/types').DocumentConfirmation;
    try {
      confirmation = await window.api.confirmDiscard();
    } catch (error) {
      reportError(error);
      return false;
    }
    if (confirmation?.action === 'cancel') return false;
    if (confirmation?.action === 'save') {
      const markdown = editor.getValue();
      const result = await window.api.saveMarkdownFile({ markdown });
      if (result?.error) {
        status.textContent = `Ошибка: ${result.error}`;
        return false;
      }
      if (result?.canceled) return false;
      savedText = markdown;
      fileName = result.fileName!;
      renderPreview();
      notifyDirty(editor.getValue() !== savedText);
      status.textContent = `Сохранено: ${fileName}`;
    }
    return true;
  }
  function renderPreview(): void {
    clearTimeout(previewTimer);
    const text = editor.getValue();
    stats.textContent = `Строк: ${editor.lineCount()} · Символов: ${text.length.toLocaleString('ru-RU')}`;
    try {
      const env = {};
      const tokens = parser.parse(text, env);
      for (const token of tokens) {
        if (token.block && token.map && token.tag && token.nesting !== -1) {
          token.attrSet('data-line-start', String(token.map[0]));
          token.attrSet('data-line-end', String(token.map[1]));
        }
      }
      const html = parser.renderer.render(tokens, parser.options, env);
      const fragment = DOMPurify.sanitize(html, {
        RETURN_DOM_FRAGMENT: true,
        ALLOW_DATA_ATTR: false,
        ADD_ATTR: ['data-line-start', 'data-line-end'],
        FORBID_TAGS: [
          'style',
          'form',
          'input',
          'button',
          'iframe',
          'object',
          'embed',
          'svg',
          'math',
        ],
        FORBID_ATTR: ['style', 'srcset', 'id', 'name'],
      });
      for (const image of fragment.querySelectorAll('img')) {
        const source = image.getAttribute('src') || '';
        if (
          /^data:image\/(?:png|jpe?g|gif|bmp);base64,[a-z\d+/=\s]+$/i.test(
            source,
          )
        )
          image.setAttribute('src', source);
        else if (source && !/^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(source))
          image.setAttribute(
            'src',
            `markdown-image://local/?src=${encodeURIComponent(source)}`,
          );
        else
          image.replaceWith(
            document.createTextNode(
              `[Изображение: ${image.alt || 'недоступно'}]`,
            ),
          );
      }
      for (const link of fragment.querySelectorAll('a')) {
        const source = link.getAttribute('href') || '';
        if (!/^(?:https?:|mailto:)/i.test(source)) link.removeAttribute('href');
        link.removeAttribute('target');
        link.setAttribute('rel', 'noopener noreferrer');
      }
      preview.replaceChildren(fragment);
      mappedBlocks = Array.from(
        preview.querySelectorAll<HTMLElement>(
          '[data-line-start][data-line-end]',
        ),
        (element) => ({
          element,
          start: Number(element.dataset.lineStart),
          end: Number(element.dataset.lineEnd),
        }),
      ).filter(
        (block) =>
          Number.isInteger(block.start) &&
          Number.isInteger(block.end) &&
          block.start >= 0 &&
          block.end > block.start &&
          block.start < editor.lineCount(),
      );
      previewStale = false;
      schedulePreviewSync();
    } catch (error) {
      mappedBlocks = [];
      previewStale = true;
      preview.textContent = 'Не удалось обновить предпросмотр.';
      reportError(error);
    }
  }
  preview.addEventListener(
    'error',
    (event) => {
      if (event.target instanceof HTMLImageElement)
        event.target.replaceWith(
          document.createTextNode(
            `[Изображение: ${event.target.alt || 'недоступно'}]`,
          ),
        );
    },
    true,
  );
  preview.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest('a');
    if (link) {
      event.preventDefault();
      const href = link.getAttribute('href');
      if (href) window.api.openExternal(href).catch(reportError);
      return;
    }
    if (
      event.button !== 0 ||
      event.defaultPrevented ||
      target.closest(
        'button, input, select, textarea, label, summary, details, [contenteditable], [tabindex], [role="button"], [role="link"]',
      ) ||
      previewStale
    )
      return;
    const mapped = target.closest<HTMLElement>(
      '[data-line-start][data-line-end]',
    );
    const block = mappedBlocks.find((item) => item.element === mapped);
    if (!block || block.start < 0 || block.start >= editor.lineCount()) return;
    if (syncFrame) cancelAnimationFrame(syncFrame);
    syncFrame = 0;
    navigatingPreview = true;
    try {
      editor.setCursor({ line: block.start, ch: 0 });
      editor.scrollIntoView({ line: block.start, ch: 0 });
    } finally {
      navigatingPreview = false;
    }
  });
  preview.addEventListener('auxclick', (event) => event.preventDefault());
  document.addEventListener('dragover', (event) => event.preventDefault());
  document.addEventListener('drop', (event) => event.preventDefault());
  editor.on('change', () => {
    previewStale = true;
    if (loadingDocument) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, 180);
    notifyDirty(editor.getValue() !== savedText);
  });
  function setDocument(text: string, name: string): void {
    loadingDocument = true;
    savedText = text;
    lastDirty = false;
    fileName = name;
    try {
      editor.setValue(text);
      editor.clearHistory();
      editor.scrollTo(0, 0);
      preview.scrollTop = 0;
      renderPreview();
      status.textContent = fileName;
    } finally {
      loadingDocument = false;
    }
  }
  async function runAction(
    action: () => Promise<Result>,
    pendingMessage: string,
  ): Promise<void> {
    if (busy) return;
    busy = true;
    const previousStatus = status.textContent;
    buttons.forEach((button) => {
      button.disabled = true;
    });
    updateChatControls();
    editor.setOption('readOnly', true);
    status.textContent = pendingMessage;
    document.body.setAttribute('aria-busy', 'true');
    try {
      const result = await action();
      if (result?.error) status.textContent = `Ошибка: ${result.error}`;
      else if (result?.canceled) status.textContent = previousStatus;
    } catch (error) {
      reportError(error);
    } finally {
      buttons.forEach((button) => {
        button.disabled = false;
      });
      editor.setOption('readOnly', false);
      document.body.removeAttribute('aria-busy');
      busy = false;
      updateChatControls();
      editor.focus();
    }
  }
  const actions = {
    new: () =>
      runAction(async () => {
        if (!(await confirmDiscardIfNeeded())) return { canceled: true };
        const result = await window.api.newDocument();
        if (!result.error && !result.canceled) setDocument('', 'Без названия');
        return result;
      }, 'Создание документа…'),
    open: () =>
      runAction(async () => {
        if (!(await confirmDiscardIfNeeded())) return { canceled: true };
        const result = await window.api.openMarkdownFile();
        if (!result.error && !result.canceled)
          setDocument(result.text!, result.fileName!);
        return result;
      }, 'Открытие документа…'),
    save: () =>
      runAction(async () => {
        // Snapshot exactly what is written: the editor may change while the
        // disk write is in flight (for example, an inserted chat answer).
        const markdown = editor.getValue();
        const result = await window.api.saveMarkdownFile({ markdown });
        if (!result.error && !result.canceled) {
          savedText = markdown;
          fileName = result.fileName!;
          renderPreview();
          notifyDirty(editor.getValue() !== savedText);
          status.textContent = `Сохранено: ${fileName}`;
        }
        return result;
      }, 'Сохранение Markdown…'),
    docx: () =>
      runAction(async () => {
        const result = await window.api.saveDocxFromMarkdown({
          markdown: editor.getValue(),
        });
        if (!result.error && !result.canceled)
          status.textContent = `DOCX сохранён: ${result.fileName}`;
        return result;
      }, 'Преобразование в DOCX…'),
    clipboard: () =>
      runAction(async () => {
        const result = await window.api.saveDocxFromClipboard();
        if (!result.error && !result.canceled)
          status.textContent = `Буфер сохранён в DOCX: ${result.fileName}`;
        return result;
      }, 'Преобразование буфера обмена…'),
  } satisfies Record<string, () => Promise<void>>;
  type ActionName = keyof typeof actions;
  element('new-button').addEventListener('click', actions.new);
  element('open-button').addEventListener('click', actions.open);
  element('save-button').addEventListener('click', actions.save);
  element('docx-button').addEventListener('click', actions.docx);
  element('clipboard-button').addEventListener('click', actions.clipboard);
  element('settings-button').addEventListener('click', () => {
    window.api.openSettingsWindow().catch(reportError);
  });
  document.addEventListener(
    'keydown',
    (event) => {
      if ((!event.ctrlKey && !event.metaKey) || event.altKey) return;
      if (event.shiftKey) {
        // Formatting belongs to the document editor; Ctrl+Shift+Q/H typed in
        // the chat box must not edit the document behind it.
        if (!editor.hasFocus()) return;
        const format = shortcutFormats[event.code];
        if (format) {
          event.preventDefault();
          runFormatting(format);
        }
        return;
      }
      const actionName = (
        {
          KeyN: 'new',
          KeyO: 'open',
          KeyS: 'save',
        } as Record<string, ActionName | undefined>
      )[event.code];
      if (actionName) {
        event.preventDefault();
        void actions[actionName]();
      } else if (editor.hasFocus()) {
        const format = shortcutFormats[event.code];
        if (format) {
          event.preventDefault();
          runFormatting(format);
        }
      }
    },
    true,
  );
  function applySplit(): void {
    const horizontal = layout === 'left-right';
    const splitterSize = horizontal
      ? splitter.offsetWidth
      : splitter.offsetHeight;
    const available =
      (horizontal ? workspace.clientWidth : workspace.clientHeight) -
      splitterSize;
    if (available <= 0) return;
    const minimum = Math.min(80, available / 2);
    const first = Math.max(
      minimum,
      Math.min(available - minimum, available * ratio),
    );
    const tracks = `${first}px ${splitterSize}px minmax(0, 1fr)`;
    if (horizontal) workspace.style.gridTemplateColumns = tracks;
    else workspace.style.gridTemplateRows = tracks;
    splitter.setAttribute(
      'aria-valuemin',
      String(Math.round((minimum / available) * 100)),
    );
    splitter.setAttribute(
      'aria-valuemax',
      String(Math.round(((available - minimum) / available) * 100)),
    );
    splitter.setAttribute(
      'aria-valuenow',
      String(Math.round((first / available) * 100)),
    );
    editor.refresh();
    schedulePreviewSync();
  }
  function applyLayout(settings: {
    layoutMode: import('../shared/types').EditorLayout;
  }): void {
    if (
      settings.layoutMode !== 'top-bottom' &&
      settings.layoutMode !== 'left-right'
    )
      return;
    layout = settings.layoutMode;
    workspace.dataset.layout = layout;
    workspace.style.gridTemplateRows = '';
    workspace.style.gridTemplateColumns = '';
    splitter.setAttribute(
      'aria-orientation',
      layout === 'left-right' ? 'vertical' : 'horizontal',
    );
    applySplit();
  }
  function applySettings(
    settings: import('../shared/types').PublicSettings,
  ): void {
    applyLayout(settings);
    applyTheme(settings.theme);
  }
  let settingsUpdated = false;
  const unsubscribeSettings = window.api.onSettingsUpdated((settings) => {
    settingsUpdated = true;
    applySettings(settings);
  });
  window.addEventListener('unload', unsubscribeSettings, { once: true });
  // The main process asks for the live editor text before saving on close.
  const unsubscribeContent = window.api.onDocumentContentRequest(
    (requestId) => {
      window.api
        .provideDocumentContent(requestId, editor.getValue())
        .catch(reportError);
    },
  );
  window.addEventListener('unload', unsubscribeContent, { once: true });
  window.api
    .getSettings()
    .then((settings) => {
      if (!settingsUpdated) applySettings(settings);
    })
    .catch(reportError);
  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    splitter.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing');
    document.body.classList.toggle(
      'resizing-left-right',
      layout === 'left-right',
    );
  });
  splitter.addEventListener('pointermove', (event) => {
    if (!splitter.hasPointerCapture(event.pointerId)) return;
    const bounds = workspace.getBoundingClientRect();
    const horizontal = layout === 'left-right';
    const splitterSize = horizontal
      ? splitter.offsetWidth
      : splitter.offsetHeight;
    const available =
      (horizontal ? bounds.width : bounds.height) - splitterSize;
    if (available <= 0) return;
    const minimum = Math.min(80, available / 2);
    const position = horizontal
      ? event.clientX - bounds.left
      : event.clientY - bounds.top;
    ratio = Math.max(
      minimum / available,
      Math.min(
        1 - minimum / available,
        (position - splitterSize / 2) / available,
      ),
    );
    applySplit();
  });
  const stopResizing = () =>
    document.body.classList.remove('resizing', 'resizing-left-right');
  splitter.addEventListener('pointerup', (event) => {
    if (splitter.hasPointerCapture(event.pointerId))
      splitter.releasePointerCapture(event.pointerId);
    stopResizing();
  });
  splitter.addEventListener('lostpointercapture', stopResizing);
  splitter.addEventListener('pointercancel', stopResizing);
  splitter.addEventListener('dblclick', () => {
    ratio = 0.5;
    applySplit();
  });
  splitter.addEventListener('keydown', (event) => {
    const decrease = layout === 'left-right' ? 'ArrowLeft' : 'ArrowUp';
    const increase = layout === 'left-right' ? 'ArrowRight' : 'ArrowDown';
    if (![decrease, increase, 'Home'].includes(event.key)) return;
    event.preventDefault();
    const horizontal = layout === 'left-right';
    const available = horizontal
      ? workspace.clientWidth - splitter.offsetWidth
      : workspace.clientHeight - splitter.offsetHeight;
    if (available <= 0) return;
    const minimum = Math.min(80, available / 2) / available;
    const current = Math.max(minimum, Math.min(1 - minimum, ratio));
    ratio =
      event.key === 'Home'
        ? 0.5
        : Math.max(
            minimum,
            Math.min(
              1 - minimum,
              current + (event.key === decrease ? -0.05 : 0.05),
            ),
          );
    applySplit();
  });
  new ResizeObserver(applySplit).observe(workspace);
  setDocument('', 'Без названия');
  applySplit();
  editor.focus();
})();
