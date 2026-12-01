const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { writeFileAtomic } = require('../build/electron/atomic-write');

async function temporaryDirectory(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-write-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test('writeFileAtomic creates and replaces a file without leftovers', async (t) => {
  const directory = await temporaryDirectory(t);
  const target = path.join(directory, 'document.md');
  await writeFileAtomic(target, 'first');
  assert.equal(await fs.readFile(target, 'utf8'), 'first');
  await writeFileAtomic(target, Buffer.from('second'));
  assert.equal(await fs.readFile(target, 'utf8'), 'second');
  assert.deepEqual(await fs.readdir(directory), ['document.md']);
});

test('writeFileAtomic applies a restrictive mode to new files', async (t) => {
  const directory = await temporaryDirectory(t);
  const target = path.join(directory, 'secret.json');
  await writeFileAtomic(target, '{}', { mode: 0o600 });
  if (process.platform !== 'win32') {
    const stat = await fs.stat(target);
    assert.equal(stat.mode & 0o777, 0o600);
  }
});

test('writeFileAtomic keeps the previous file when the rename fails', async (t) => {
  const directory = await temporaryDirectory(t);
  const target = path.join(directory, 'document.md');
  await writeFileAtomic(target, 'original');
  t.mock.method(fs, 'rename', async () => {
    throw new Error('rename failed');
  });
  await assert.rejects(writeFileAtomic(target, 'replacement'), /rename failed/);
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  assert.deepEqual(await fs.readdir(directory), ['document.md']);
});
