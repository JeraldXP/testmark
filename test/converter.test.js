const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');
const { markdownToDocx } = require('../build/src/converter/markdown-to-docx');
const { readImage } = require('../build/src/converter/images');
const { safeExternalUrl } = require('../build/src/converter/links');

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';

async function documentParts(markdown, options) {
  const buffer = await markdownToDocx(markdown, options);
  assert.ok(Buffer.isBuffer(buffer));
  assert.equal(buffer.subarray(0, 2).toString(), 'PK');
  const zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
  assert.ok(zip.file('[Content_Types].xml'));
  return {
    zip,
    xml: await zip.file('word/document.xml').async('string'),
    numbering: await zip.file('word/numbering.xml').async('string'),
    relationships: await zip
      .file('word/_rels/document.xml.rels')
      .async('string'),
  };
}

test('empty and whitespace-only Markdown produce a valid empty DOCX', async () => {
  for (const markdown of ['', '\n\n  ']) {
    const { xml } = await documentParts(markdown);
    assert.match(xml, /<w:document/);
    assert.match(xml, /<w:p[ >\/]/);
  }
});

test('page orientation uses A4 dimensions and defaults to portrait for invalid values', async () => {
  for (const [orientation, expected, width, height] of [
    [undefined, 'portrait', 11906, 16838],
    ['portrait', 'portrait', 11906, 16838],
    ['landscape', 'landscape', 16838, 11906],
    ['invalid', 'portrait', 11906, 16838],
    [null, 'portrait', 11906, 16838],
  ]) {
    const { xml } = await documentParts('Текст', { orientation });
    const pageSize = xml.match(/<w:pgSz\b[^>]*\/>/)[0];
    assert.match(pageSize, new RegExp(`w:w="${width}"`));
    assert.match(pageSize, new RegExp(`w:h="${height}"`));
    assert.match(pageSize, new RegExp(`w:orient="${expected}"`));
  }
});

test('default run language is Russian, supports English and rejects invalid values', async () => {
  for (const [language, expected] of [
    [undefined, 'ru-RU'],
    ['ru-RU', 'ru-RU'],
    ['en-US', 'en-US'],
    ['invalid', 'ru-RU'],
    [null, 'ru-RU'],
    [42, 'ru-RU'],
  ]) {
    const { zip } = await documentParts('# Заголовок\n\nТекст **жирный**', {
      language,
    });
    const styles = await zip.file('word/styles.xml').async('string');
    const defaults = styles.match(/<w:docDefaults>.*?<\/w:docDefaults>/)[0];
    assert.match(defaults, new RegExp(`<w:lang\\b[^>]*w:val="${expected}"`));
  }
});

test('all six headings, Russian text and document metadata are preserved', async () => {
  const { zip, xml } = await documentParts(
    Array.from(
      { length: 6 },
      (_, index) => `${'#'.repeat(index + 1)} Заголовок ${index + 1}`,
    ).join('\n\n'),
    { title: 'Проверка DOCX' },
  );
  for (let level = 1; level <= 6; level++) {
    assert.match(xml, new RegExp(`w:val="Heading${level}"`));
    assert.ok(xml.includes(`Заголовок ${level}`));
  }
  assert.match(
    await zip.file('docProps/core.xml').async('string'),
    /Проверка DOCX/,
  );
});

test('inline styles, line breaks, quotes, rules and code use Word formatting', async () => {
  const { xml } = await documentParts(
    '**жирный** *курсив* ~~удалено~~ `код`  \nстрока\n\n> Цитата\n\n---\n\n```js\nconst value = 1;\nconsole.log(value);\n```',
  );
  for (const pattern of [
    /<w:b\//,
    /<w:i\//,
    /<w:strike\//,
    /<w:br\//,
    /Courier New/,
    /w:fill="F1F5F9"/,
    /<w:left/,
    /<w:bottom/,
    /console.log\(value\);/,
  ])
    assert.match(xml, pattern);
});

test('ordered, unordered and nested lists use real Word numbering and starts', async () => {
  const { xml, numbering } = await documentParts(
    '3. Первый\n4. Второй\n   - Вложенный\n     1. Глубже\n\n- Маркер\n\n1. Новый список',
  );
  assert.match(xml, /<w:numPr>/);
  assert.match(xml, /w:ilvl w:val="1"/);
  assert.match(xml, /w:ilvl w:val="2"/);
  assert.match(numbering, /w:numFmt w:val="bullet"/);
  assert.match(numbering, /w:numFmt w:val="decimal"/);
  assert.match(numbering, /w:start w:val="3"/);
  assert.match(xml, /Новый список/);
});

test('tables have cells, visible borders, header shading and inline formatting', async () => {
  const { xml } = await documentParts(
    '| Имя | Значение |\n|:---|---:|\n| **А** | `1` |\n| Б | 2 |',
  );
  assert.match(xml, /<w:tbl>/);
  assert.match(xml, /<w:tblBorders>/);
  assert.equal((xml.match(/<w:tr[ >]/g) || []).length, 3);
  assert.equal((xml.match(/<w:tc[ >]/g) || []).length, 6);
  assert.match(xml, /w:fill="EEF2F6"/);
  assert.match(xml, /w:jc w:val="right"/);
});

test('safe links become external relationships and unsafe Markdown never executes', async () => {
  const { xml, relationships } = await documentParts(
    '[Сайт](https://example.org/page) [Почта](mailto:hello@example.org)\n\n[Опасно](javascript:alert(1))\n\n<script>alert("текст")</script>',
  );
  assert.match(xml, /<w:hyperlink/);
  assert.match(
    relationships,
    /Target="https:\/\/example.org\/page" TargetMode="External"/,
  );
  assert.match(relationships, /mailto:hello@example.org/);
  assert.doesNotMatch(relationships, /javascript:/);
  assert.match(xml, /&lt;script&gt;/);
});

test('data images are embedded, unsupported and remote images fall back to alt text', async () => {
  const { zip, xml } = await documentParts(
    `![Пиксель](data:image/png;base64,${PNG})\n\n![Сеть](https://example.org/image.png)\n\n![SVG](unsupported.svg)`,
  );
  assert.ok(
    Object.keys(zip.files).some(
      (name) => name.startsWith('word/media/') && name.endsWith('.png'),
    ),
  );
  assert.match(xml, /<w:drawing>/);
  assert.match(xml, /\[Изображение: Сеть\]/);
  assert.match(xml, /\[Изображение: SVG\]/);
});

test('local images are embedded only within the document directory, including symlink checks', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'markdown-images-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const basePath = path.join(root, 'document');
  await fs.mkdir(basePath);
  await fs.writeFile(
    path.join(basePath, 'image.png'),
    Buffer.from(PNG, 'base64'),
  );
  await fs.writeFile(
    path.join(root, 'outside.png'),
    Buffer.from(PNG, 'base64'),
  );
  await fs.symlink(
    path.join(root, 'outside.png'),
    path.join(basePath, 'linked.png'),
  );
  assert.ok(await readImage('image.png', basePath));
  for (const source of [
    '../outside.png',
    '%2e%2e/outside.png',
    'linked.png',
    path.join(root, 'outside.png'),
    'file:///etc/passwd',
    'https://example.org/image.png',
    'missing.png',
  ]) {
    assert.equal(await readImage(source, basePath), null, source);
  }
  const { xml } = await documentParts(
    '![Локально](image.png)\n\n![Нет](missing.png)',
    { basePath },
  );
  assert.match(xml, /<w:drawing>/);
  assert.match(xml, /\[Изображение: Нет\]/);
});

test('incomplete Markdown, HTML and unusual structures do not break conversion', async () => {
  for (const markdown of [
    '**незавершённый [текст',
    '```\nне закрыт',
    '> - > цитата\n\n    код',
    '-\n-\n\n| пустая |\n| --- |',
    '<iframe src="file:///etc/passwd"></iframe>',
    '# Заголовок\n\n' + 'Очень длинный текст. '.repeat(5000),
  ]) {
    const { xml } = await documentParts(markdown);
    assert.match(xml, /<w:body>/);
  }
});

test('external URL allowlist rejects non-network and dangerous schemes', () => {
  for (const url of [
    'https://example.org',
    'http://example.org/a',
    'mailto:user@example.org',
  ])
    assert.ok(safeExternalUrl(url));
  for (const url of [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,hello',
    '//example.org',
    ' https://example.org',
    'https://example.org\n',
    '',
    null,
  ])
    assert.equal(safeExternalUrl(url), null);
});

test('local images with a percent sign in the name are read literally', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'markdown-percent-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, '100%.png'), Buffer.from(PNG, 'base64'));
  const image = await readImage('100%.png', root);
  assert.ok(image);
  const { xml } = await documentParts('![Сто процентов](100%.png)', {
    basePath: root,
  });
  assert.match(xml, /<w:drawing>/);
});

test('a link that contains an image produces one safe relationship', async () => {
  const { xml, relationships } = await documentParts(
    `[![Пиксель](data:image/png;base64,${PNG})](https://example.org/target)`,
  );
  assert.match(xml, /<w:hyperlink/);
  assert.equal((relationships.match(/TargetMode="External"/g) || []).length, 1);
  assert.match(relationships, /https:\/\/example\.org\/target/);
});

test('a code block inside a list item does not consume its bullet', async () => {
  const { xml } = await documentParts(
    '- Первый\n\n  ```js\n  const value = 1;\n  ```\n\n- Второй',
  );
  assert.equal((xml.match(/<w:numPr>/g) || []).length, 2);
  assert.match(xml, /const value = 1;/);
});

test('non-string input produces an explicit error', async () => {
  await assert.rejects(() => markdownToDocx(null), /Ожидался текст Markdown/);
});
