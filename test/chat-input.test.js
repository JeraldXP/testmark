const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_CHAT_CHARS,
  MAX_CHAT_MESSAGES,
  parseChatMessages,
} = require('../build/electron/chat-input');

test('parseChatMessages accepts valid user and assistant turns', () => {
  assert.deepEqual(
    parseChatMessages({
      messages: [
        { role: 'user', content: 'Привет' },
        { role: 'assistant', content: 'Здравствуйте' },
      ],
    }),
    [
      { role: 'user', content: 'Привет' },
      { role: 'assistant', content: 'Здравствуйте' },
    ],
  );
});

test('parseChatMessages drops empty turns', () => {
  assert.deepEqual(
    parseChatMessages({
      messages: [
        { role: 'user', content: '  ' },
        { role: 'user', content: 'ok' },
      ],
    }),
    [{ role: 'user', content: 'ok' }],
  );
});

test('parseChatMessages rejects malformed payloads', () => {
  for (const value of [
    undefined,
    null,
    {},
    { messages: 'hello' },
    { messages: [] },
    { messages: [{ role: 'system', content: 'x' }] },
    { messages: [{ role: 'user', content: 42 }] },
    { messages: [null] },
  ]) {
    assert.throws(() => parseChatMessages(value), /Некорректн|Пустой/);
  }
});

test('parseChatMessages limits message count and total size', () => {
  const tooMany = Array.from({ length: MAX_CHAT_MESSAGES + 1 }, () => ({
    role: 'user',
    content: 'x',
  }));
  assert.throws(
    () => parseChatMessages({ messages: tooMany }),
    /Слишком длинная история чата/,
  );
  assert.throws(
    () =>
      parseChatMessages({
        messages: [{ role: 'user', content: 'x'.repeat(MAX_CHAT_CHARS + 1) }],
      }),
    /История чата слишком длинная/,
  );
});
