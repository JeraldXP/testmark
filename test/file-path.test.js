const test = require('node:test');
const assert = require('node:assert/strict');
const { withDefaultExtension } = require('../build/electron/file-path');

test('withDefaultExtension appends the expected extension', () => {
  assert.equal(withDefaultExtension('/tmp/report', 'md'), '/tmp/report.md');
  assert.equal(withDefaultExtension('/tmp/report', 'docx'), '/tmp/report.docx');
  assert.equal(withDefaultExtension('report.1.2', 'md'), 'report.1.2.md');
  assert.equal(withDefaultExtension('report.', 'md'), 'report.md');
});

test('withDefaultExtension keeps an existing expected extension', () => {
  assert.equal(withDefaultExtension('/tmp/report.md', 'md'), '/tmp/report.md');
  assert.equal(
    withDefaultExtension('/tmp/report.markdown', 'md'),
    '/tmp/report.markdown',
  );
  assert.equal(
    withDefaultExtension('/tmp/report.DOCX', 'docx'),
    '/tmp/report.DOCX',
  );
});

test('withDefaultExtension replaces a mismatched extension', () => {
  assert.equal(
    withDefaultExtension('/tmp/report.txt', 'md'),
    '/tmp/report.txt.md',
  );
  assert.equal(
    withDefaultExtension('/tmp/report.md', 'docx'),
    '/tmp/report.md.docx',
  );
});
