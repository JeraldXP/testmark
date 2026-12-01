# AGENTS.md

This file contains instructions for AI coding agents and developers working on this project.

## Project Overview

This is a desktop application built with **Electron** and **TypeScript** for editing Markdown files.

The application allows users to:

- create a new Markdown document;
- open an existing `.md` / `.markdown` file;
- save Markdown content to a `.md` file;
- convert current editor content to `.docx`;
- convert clipboard Markdown content to `.docx`;
- preview rendered Markdown in real time;
- switch editor/preview layout;
- switch light/dark theme;
- configure DOCX output orientation;
- store user settings in the standard per-user application data directory;
- build distributable Linux packages: `AppImage` and `deb`.

The application must remain simple, secure, locally executable, and independent from external conversion utilities at runtime.

---

## Critical Non-Negotiable Rules

### 1. No external conversion utilities at runtime

Do **not** use external tools for Markdown-to-DOCX conversion.

Forbidden at runtime:

- Pandoc
- LibreOffice
- catdoc
- antiword
- shell scripts
- external binaries
- web services for conversion
- `child_process` for conversion logic

DOCX conversion must be implemented in TypeScript/JavaScript inside the application.

Build-time and packaging-time tools are allowed, for example:

- TypeScript compiler
- bundler
- electron-builder
- system packaging helpers used by electron-builder

But the final installed application must not require external conversion utilities.

---

### 2. Russian UI labels must remain unchanged

The main toolbar must contain these Russian labels exactly:

```text
Новый
Открыть
Сохранить
Сохранить в DOCX
Конвертировать буфер
Настройки
```

Do not translate them into English.
Do not replace them with Latin transliterations.
Do not change wording.

The theme switcher is located in the right part of the toolbar.

If the theme switcher uses text, it should also be in Russian, for example:

```text
Переключить тему
```

or:

```text
Тема
```

If it is icon-only, provide a Russian tooltip or `aria-label`.

---

### 3. Electron security rules

Always preserve secure Electron defaults.

Required:

```ts
contextIsolation: true
nodeIntegration: false
sandbox: false // only if required by preload/setup, otherwise prefer sandbox where possible
```

Forbidden:

- `@electron/remote`
- direct Node.js API access from renderer
- direct `fs`, `path`, `child_process`, or `clipboard` usage in renderer
- unsafe `preload` exposing raw `ipcRenderer` without validation

All privileged operations must happen in the main process:

- file dialogs
- file reading/writing
- settings persistence
- clipboard reading
- DOCX conversion
- opening external links, if implemented

Use `contextBridge` to expose a minimal, typed, safe API.

---

### 4. TypeScript is the project language

The project uses TypeScript.

Do not revert the project to JavaScript.

Rules:

- write new code in TypeScript;
- use meaningful types;
- avoid `any` unless absolutely unavoidable;
- define shared types in a shared module, for example `src/shared/types.ts`;
- validate data read from disk or IPC at runtime;
- keep Electron main, preload, renderer, and shared types compatible with the chosen build system.

---

## Recommended Project Structure

Use or preserve a structure similar to this:

```text
package.json
electron/
  main.ts
  preload.ts
src/
  shared/
    types.ts
  converter/
    markdown-to-docx.ts
  renderer/
    index.html
    main.ts
    styles.css
    editor.ts
    preview.ts
    settings-ui.ts
    theme.ts
    scroll-sync.ts
README.md
AGENTS.md
```

The exact structure may differ if the project already has an established convention.
When modifying the project, prefer existing conventions over introducing new ones.

---

## Commands

Expected scripts:

```bash
npm install
```

Run development/build:

```bash
npm run build
npm start
```

Type checking, if configured:

```bash
npm run typecheck
```

Linux packaging:

```bash
npm run dist
npm run dist:appimage
npm run dist:deb
```

If a script is missing and can be added safely, add it.

Recommended scripts:

```json
{
  "typecheck": "tsc --noEmit",
  "build": "tsc && vite build",
  "start": "electron .",
  "dist": "npm run build && electron-builder --linux AppImage deb --publish never",
  "dist:appimage": "npm run build && electron-builder --linux AppImage --publish never",
  "dist:deb": "npm run build && electron-builder --linux deb --publish never"
}
```

Adjust the scripts to the actual build setup.
Do not break existing working commands.

---

## Application Architecture

### Main process responsibilities

The Electron main process is responsible for:

- creating the main window;
- creating the settings window;
- disabling standard Electron menus;
- file open/save dialogs;
- reading and writing Markdown files;
- reading clipboard text;
- loading and saving settings;
- invoking Markdown-to-DOCX conversion;
- passing DOCX settings to the converter;
- error dialogs;
- safe external link opening, if implemented.

The main process owns persistent state.

---

### Preload responsibilities

The preload script must expose only safe APIs via `contextBridge`.

Example shape:

```ts
window.api = {
  openMarkdownFile,
  saveMarkdownFile,
  saveDocxFromMarkdown,
  saveDocxFromClipboard,
  openSettingsWindow,
  getSettings,
  saveSettings,
  onSettingsUpdated,
  openExternal
}
```

Do not expose raw Node.js APIs.
Do not expose unrestricted `ipcRenderer`.

---

### Renderer responsibilities

The renderer is responsible for:

- toolbar UI;
- Markdown editor;
- Markdown preview;
- splitter behavior;
- layout switching;
- theme switching UI;
- settings window UI;
- scroll synchronization;
- preview rendering;
- calling safe IPC APIs.

The renderer must not directly access Node.js APIs.

---

## Settings

Settings are stored in a JSON file in the standard per-user application data directory.

Use Electron APIs to resolve the path:

```ts
app.getPath('userData')
```

Recommended settings file:

```ts
path.join(app.getPath('userData'), 'settings.json')
```

Do not hardcode Linux or Windows paths.

The application must work correctly if the settings file:

- does not exist;
- is empty;
- contains invalid JSON;
- contains invalid values.

In those cases, fall back to safe defaults.

---

## Settings Schema

Recommended TypeScript types:

```ts
export type LayoutMode = 'top-bottom' | 'left-right';
export type DocxOrientation = 'portrait' | 'landscape';
export type ThemeMode = 'light' | 'dark';

export interface AppSettings {
  layoutMode: LayoutMode;
  docxOrientation: DocxOrientation;
  docxLanguage: string;
  theme: ThemeMode;
}
```

Default settings:

```json
{
  "layoutMode": "top-bottom",
  "docxOrientation": "portrait",
  "docxLanguage": "ru-RU",
  "theme": "light"
}
```

Rules:

- settings must be loaded on startup;
- settings must be validated at runtime;
- invalid values must be replaced with defaults;
- settings changes must not clear editor content;
- settings changes must not lose unsaved changes.

---

## Toolbar Requirements

Toolbar contains action buttons and a theme switcher.

Main buttons:

```text
Новый
Открыть
Сохранить
Сохранить в DOCX
Конвертировать буфер
Настройки
```

Theme switcher:

- placed in the right part of the toolbar;
- switches between light and dark themes;
- must be keyboard-accessible;
- if icon-only, must have a Russian tooltip or aria-label;
- must not clear editor content;
- must apply theme immediately.

Do not remove or reorder required Russian button labels unless specifically instructed.

---

## Theme Support

The application supports two themes:

- light
- dark

Default theme:

```text
light
```

Theme behavior:

- theme is saved in settings;
- theme is applied immediately;
- theme persists after restart;
- invalid theme value falls back to light;
- theme must not affect DOCX conversion output;
- theme must not require internet access.

Theme must apply to:

- main window;
- toolbar;
- editor;
- preview;
- splitter;
- settings window;
- scrollbars, where practical.

Prefer CSS variables for theming.

Example theme variables:

```css
:root {
  --background: #ffffff;
  --foreground: #111111;
  --border: #cccccc;
  --toolbar-background: #f3f3f3;
  --editor-background: #ffffff;
  --preview-background: #ffffff;
  --code-background: #f5f5f5;
}

[data-theme="dark"] {
  --background: #1e1e1e;
  --foreground: #e0e0e0;
  --border: #444444;
  --toolbar-background: #2a2a2a;
  --editor-background: #1e1e1e;
  --preview-background: #1e1e1e;
  --code-background: #2d2d2d;
}
```

If CodeMirror is used:

- ensure light and dark editor themes are readable;
- ensure line numbers, cursor, and selection remain visible;
- refresh CodeMirror after theme or layout changes if needed.

---

## Editor and Preview Layout

The editor and preview can be displayed in two modes.

### top-bottom

Default mode.

- editor on top;
- preview below;
- horizontal splitter;
- splitter dragged vertically.

### left-right

- editor on the left;
- preview on the right;
- vertical splitter;
- splitter dragged horizontally.

Requirements:

- both panes initially have equal size;
- splitter must remain draggable in both modes;
- minimum pane sizes must be enforced;
- editor must refresh after layout changes;
- preview must scroll independently;
- layout mode must be saved in settings;
- layout mode must be restored on startup.

---

## Markdown Preview

Preview requirements:

- rendered Markdown updates when editor content changes;
- update may be debounced;
- HTML output must be sanitized;
- scripts must never execute;
- local-only resources are allowed;
- no remote styles, fonts, scripts, or images;
- preview must be readable in both light and dark themes.

Supported preview elements:

- headings;
- paragraphs;
- lists;
- blockquotes;
- inline code;
- code blocks;
- tables;
- links;
- horizontal rules;
- images, where safe and local.

If using `markdown-it` and `DOMPurify`:

- preserve safe mapping attributes if needed;
- configure DOMPurify to allow attributes such as:

```text
data-line-start
data-line-end
```

or add those attributes after sanitization in a controlled way.

Do not disable sanitization.

---

## Scroll Synchronization

The project should support best-effort synchronized scrolling.

### Editor to preview

When the cursor or selection changes in the Markdown editor:

- find the corresponding rendered preview block;
- scroll the preview to that block;
- if exact line mapping is unavailable, use nearest previous mapped block;
- if no mapping is available, do nothing.

Implementation hints:

- use `markdown-it` token `map` data where possible;
- attach `data-line-start` and optionally `data-line-end` to rendered block elements;
- debounce or throttle synchronization;
- avoid performance degradation;
- prevent programmatic scroll loops.

---

### Preview to editor

When the user clicks a non-interactive preview element:

- find nearest element with `data-line-start`;
- scroll the editor to the corresponding source line;
- optionally place cursor on that line;
- do not hijack link clicks;
- do not interfere with buttons, inputs, or interactive elements;
- if no mapping exists, do nothing.

This feature is best-effort.
It must not break preview rendering or editor stability.

---

## Markdown-to-DOCX Conversion

Conversion must be implemented in TypeScript.

Recommended approach:

- parse Markdown with `markdown-it`;
- convert tokens/AST to `docx` structures;
- generate DOCX buffer using `docx` `Packer.toBuffer`;
- write buffer from main process using `fs`.

The converter should be isolated, for example:

```ts
src/converter/markdown-to-docx.ts
```

Recommended options type:

```ts
export interface MarkdownToDocxOptions {
  basePath?: string;
  title?: string;
  orientation?: DocxOrientation;
  language?: string;
}
```

DOCX generation rules:

- default language must be Russian: `ru-RU`;
- fallback language may be `ru`;
- page orientation must be read from settings;
- default orientation is `portrait`;
- conversion must not fail on empty Markdown;
- conversion must not fail on unsupported Markdown elements;
- unknown elements should fall back to plain text;
- generated DOCX should be openable in Word or LibreOffice.

Required Markdown support:

- headings;
- paragraphs;
- bold;
- italic;
- strikethrough where supported;
- inline code;
- code blocks;
- ordered and unordered lists;
- nested lists;
- blockquotes;
- links;
- tables;
- horizontal rules;
- line breaks.

Optional best-effort support:

- images;
- task lists;
- complex nested structures.

If images cannot be embedded safely:

- do not fail conversion;
- insert alternative text or skip the image.

---

## Clipboard Conversion

The button:

```text
Конвертировать буфер
```

must:

- open a save dialog for `.docx`;
- read clipboard text in the main process;
- convert clipboard Markdown to DOCX;
- save the resulting file.

Rules:

- do not use editor content for this operation;
- if clipboard is empty, generate a valid empty DOCX or a DOCX with one empty paragraph;
- clipboard access must happen in main process using Electron `clipboard` API;
- do not rely on renderer `navigator.clipboard` as primary mechanism.

---

## File Dialog Rules

Use standard OS dialogs through Electron.

Markdown open dialog:

- default extensions: `.md`, `.markdown`
- read file as UTF-8

Markdown save dialog:

- default extension: `.md`
- write file as UTF-8

DOCX save dialog:

- default extension: `.docx`
- generated DOCX must be written as binary buffer

Rules:

- if user cancels dialog, do nothing;
- if file name has no extension, append appropriate extension;
- remember last used directory where practical;
- show understandable error messages on failure.

---

## Packaging

Linux packaging must be supported.

Targets:

- AppImage
- deb

Use `electron-builder` unless the project already has another suitable packaging system.

Recommended electron-builder targets:

```json
{
  "linux": {
    "target": ["AppImage", "deb"],
    "category": "Utility;Office;TextEditor;"
  }
}
```

Packaging rules:

- runtime dependencies must be included in the package;
- do not place runtime-required libraries only in `devDependencies` unless they are bundled;
- build scripts must run the renderer/main build before electron-builder if needed;
- packaging should not publish artifacts automatically;
- use `--publish never` unless publishing is explicitly required.

Example output directory:

```text
dist/
```

or:

```text
release/
```

Packaging tools are build-time tools.
They are allowed.
External conversion utilities at runtime are still forbidden.

---

## Error Handling

The application must fail gracefully.

Handle:

- canceled dialogs;
- missing files;
- unreadable files;
- write errors;
- invalid settings;
- empty clipboard;
- empty editor;
- conversion errors;
- missing DOM elements;
- missing scroll mapping;
- invalid IPC payloads.

Rules:

- show user-friendly error dialogs where appropriate;
- do not crash the main process;
- do not leave unhandled promise rejections;
- log errors to console where useful;
- preserve user content when possible.

---

## Performance Rules

- debounce preview rendering where appropriate;
- debounce or throttle scroll synchronization;
- avoid heavy DOM operations on every keystroke;
- avoid synchronous file operations for large files;
- avoid unnecessary re-renders;
- refresh CodeMirror only when needed;
- keep startup fast.

---

## Accessibility

Prefer accessible UI.

Minimum requirements:

- buttons must be keyboard focusable;
- theme switcher must be accessible;
- icon-only controls need `aria-label` or tooltip;
- Russian labels should be used for user-facing controls;
- focus should be visible where practical.

---

## Coding Guidelines

When modifying the project:

1. Read existing code first.
2. Preserve existing architecture if it is reasonable.
3. Prefer small, focused changes.
4. Do not rewrite working modules without necessity.
5. Keep TypeScript types up to date.
6. Validate external data at runtime.
7. Do not introduce network dependencies.
8. Do not introduce CDN assets.
9. Do not disable sanitization.
10. Do not weaken Electron security.

Naming:

- use clear file names;
- use camelCase for functions and variables;
- use PascalCase for classes/components/types where appropriate;
- use kebab-case for CSS files if already used;
- follow existing project style.

---

## Common Mistakes to Avoid

Do not:

- translate Russian toolbar labels into English;
- enable `nodeIntegration` in renderer;
- expose raw Node APIs to renderer;
- use Pandoc or other external conversion tools;
- store settings only in `localStorage` if main-process settings already exist;
- hardcode `/home/...` or `C:\...` paths;
- break theme switching;
- break layout switching;
- remove settings window;
- remove data attributes needed for scroll synchronization;
- disable DOMPurify;
- load remote fonts, styles, scripts, or images;
- make DOCX output depend on UI theme;
- place runtime dependencies only in `devDependencies` without bundling;
- leave TypeScript type errors unresolved.

---

## Manual Testing Checklist

Before considering a task complete, verify:

### Application startup

- [ ] application starts after documented install/build commands;
- [ ] standard Electron menu is absent;
- [ ] toolbar is visible;
- [ ] Russian toolbar labels are correct;
- [ ] theme switcher is visible in the right part of toolbar.

### Files

- [ ] New clears editor and preview;
- [ ] Open loads `.md` / `.markdown` file;
- [ ] Save writes `.md` file;
- [ ] Save DOCX creates `.docx`;
- [ ] Convert clipboard creates `.docx`;
- [ ] canceling dialogs does not crash app.

### Editor/Preview

- [ ] editor shows line numbers;
- [ ] Markdown syntax highlighting works;
- [ ] preview updates on edit;
- [ ] splitter works in top-bottom mode;
- [ ] splitter works in left-right mode;
- [ ] layout mode persists after restart.

### Theme

- [ ] light theme works;
- [ ] dark theme works;
- [ ] theme switcher applies theme immediately;
- [ ] theme persists after restart;
- [ ] editor and preview remain readable in both themes.

### Settings

- [ ] settings window opens;
- [ ] settings save correctly;
- [ ] invalid settings do not crash app;
- [ ] settings file is stored in standard user data directory.

### DOCX

- [ ] DOCX orientation respects setting;
- [ ] DOCX default language is Russian;
- [ ] DOCX opens in Word/LibreOffice;
- [ ] empty Markdown generates valid DOCX.

### Scroll sync

- [ ] cursor movement in editor scrolls preview, where possible;
- [ ] click in preview scrolls editor to source, where possible;
- [ ] link clicks are not broken;
- [ ] no console errors during synchronization.

### Packaging

- [ ] `npm run dist` or equivalent builds packages;
- [ ] AppImage artifact is produced;
- [ ] deb artifact is produced;
- [ ] packaged app starts on Linux where testable.

---

## Definition of Done

A task is done when:

- the feature works;
- TypeScript build/typecheck passes;
- existing functionality is not broken;
- Russian UI labels remain unchanged;
- security rules are preserved;
- settings behavior is preserved;
- theme behavior is preserved;
- layout behavior is preserved;
- DOCX conversion still works;
- no external runtime conversion utilities are introduced;
- README is updated if user-facing behavior changed;
- manual checklist passes where applicable.

---

## Guidance for Autonomous Agents

If requirements are ambiguous:

1. Prefer the safest, most stable implementation.
2. Preserve existing behavior.
3. Avoid unnecessary refactoring.
4. Keep the app directly runnable.
5. Keep UI labels in Russian where required.
6. Keep runtime conversion local and internal.
7. Document assumptions briefly if needed.

If the environment cannot launch Electron GUI:

- verify TypeScript compilation/build;
- verify bundling/preload/main entry correctness;
- verify settings/converter logic with unit tests if available;
- ensure packaging configuration is syntactically valid;
- document manual GUI checks in README or PR notes.

---

## Quick Reference

```text
Language: TypeScript
UI framework: Electron + renderer UI
Editor: CodeMirror or equivalent local editor
Markdown parser: markdown-it
Preview sanitizer: DOMPurify
DOCX generator: docx
Settings path: app.getPath('userData') + settings.json
Default layout: top-bottom
Default DOCX orientation: portrait
Default DOCX language: ru-RU
Default theme: light
Toolbar labels: Russian
Theme switcher: right side of toolbar
Linux packages: AppImage, deb
External conversion utilities: forbidden at runtime
```