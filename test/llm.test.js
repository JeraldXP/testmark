const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildChatEndpoint,
  createSseParser,
  describeNetworkError,
  extractDeltaText,
  extractMessageText,
  runLlmChat,
} = require('../build/src/llm/client');

const baseConfig = {
  baseUrl: 'https://example.test/v1',
  apiKey: 'secret',
  model: 'test-model',
  systemPrompt: '',
  temperature: 0.2,
};

function sseResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    {
      status,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    },
  );
}

test('SSE parser handles split events, comments and multiple data lines', () => {
  const events = [];
  const parser = createSseParser((data) => events.push(data));
  parser.push(': keep-alive\n\n');
  parser.push('data: first');
  parser.push(' line\n');
  parser.push('data: second line\n\n');
  parser.push('data: {"choices":');
  parser.push('[{"delta":{"content":"x"}}]}\r\n\r');
  parser.push('\n');
  parser.flush();
  assert.deepEqual(events, [
    'first line\nsecond line',
    '{"choices":[{"delta":{"content":"x"}}]}',
  ]);
});

test('chat endpoint appends the completions path only once', () => {
  assert.equal(
    buildChatEndpoint('https://example.test/v1/'),
    'https://example.test/v1/chat/completions',
  );
  assert.equal(
    buildChatEndpoint('https://example.test/v1/chat/completions'),
    'https://example.test/v1/chat/completions',
  );
  assert.equal(
    buildChatEndpoint('http://localhost:11434/v1'),
    'http://localhost:11434/v1/chat/completions',
  );
  assert.throws(() => buildChatEndpoint('  '), /Не задан адрес API/);
  assert.throws(
    () => buildChatEndpoint('ftp://host/v1'),
    /http:\/\/ или https/,
  );
  assert.throws(() => buildChatEndpoint('not a url'), /Некорректный адрес/);
});

test('network error details include the endpoint and cause chain', async () => {
  const cause = Object.assign(
    new Error('getaddrinfo ENOTFOUND api.example.test'),
    {
      code: 'ENOTFOUND',
      syscall: 'getaddrinfo',
      hostname: 'api.example.test',
    },
  );
  const error = new TypeError('fetch failed');
  error.cause = cause;
  const text = describeNetworkError(error);
  assert.match(text, /fetch failed/);
  assert.match(text, /ENOTFOUND/);
  assert.match(text, /api\.example\.test/);
  assert.equal(describeNetworkError(null), 'неизвестная сетевая ошибка');
  await assert.rejects(
    runLlmChat({
      config: baseConfig,
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: () => {},
      fetchImpl: async () => {
        throw error;
      },
    }),
    /Не удалось подключиться к API «https:\/\/example\.test\/v1\/chat\/completions»: fetch failed · getaddrinfo ENOTFOUND api\.example\.test · ENOTFOUND · getaddrinfo · api\.example\.test/,
  );
});

test('delta and message text extractors tolerate provider variations', () => {
  assert.equal(
    extractDeltaText({
      choices: [{ delta: { content: 'текст' } }],
    }),
    'текст',
  );
  assert.equal(
    extractDeltaText({
      choices: [{ delta: { content: [{ type: 'text', text: 'раз' }, 'два'] } }],
    }),
    'раздва',
  );
  assert.equal(
    extractMessageText({ choices: [{ message: { content: 'готово' } }] }),
    'готово',
  );
  assert.equal(extractMessageText({ choices: [{ text: 'plain' }] }), 'plain');
  assert.equal(extractDeltaText(null), '');
  assert.equal(extractDeltaText({ choices: [] }), '');
});

test('runLlmChat streams deltas from SSE and sends an authorized request', async () => {
  let captured;
  const deltas = [];
  const response = sseResponse([
    'data: {"choices":[{"delta":{"cont',
    'ent":"При"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"вет"}}]}\n\n',
    'data: [DONE]\n\n',
  ]);
  await runLlmChat({
    config: baseConfig,
    messages: [{ role: 'user', content: 'Привет' }],
    onDelta: (text) => deltas.push(text),
    fetchImpl: async (input, init) => {
      captured = { input, init };
      return response;
    },
  });
  assert.equal(captured.input, 'https://example.test/v1/chat/completions');
  assert.equal(captured.init.headers.Authorization, 'Bearer secret');
  const body = JSON.parse(captured.init.body);
  assert.equal(body.model, 'test-model');
  assert.equal(body.stream, true);
  assert.equal(body.temperature, 0.2);
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Привет' }]);
  assert.equal(deltas.join(''), 'Привет');
});

test('runLlmChat omits the authorization header without an API key', async () => {
  let headers;
  await runLlmChat({
    config: { ...baseConfig, apiKey: '  ' },
    messages: [{ role: 'user', content: 'hi' }],
    onDelta: () => {},
    fetchImpl: async (_input, init) => {
      headers = init.headers;
      return sseResponse(['data: [DONE]\n\n']);
    },
  });
  assert.equal(headers.Authorization, undefined);
});

test('runLlmChat falls back to plain JSON responses', async () => {
  const deltas = [];
  await runLlmChat({
    config: baseConfig,
    messages: [{ role: 'user', content: 'hi' }],
    onDelta: (text) => deltas.push(text),
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Готовый текст' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  });
  assert.deepEqual(deltas, ['Готовый текст']);
});

test('runLlmChat reports HTTP errors with the API message', async () => {
  await assert.rejects(
    runLlmChat({
      config: baseConfig,
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: () => {},
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { message: 'bad key' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    }),
    /Ошибка API \(401\): bad key/,
  );
});

test('runLlmChat surfaces errors sent inside the stream', async () => {
  await assert.rejects(
    runLlmChat({
      config: baseConfig,
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: () => {},
      fetchImpl: async () =>
        sseResponse(['data: {"error":{"message":"quota"}}\n\n']),
    }),
    /Ошибка API: quota/,
  );
});

test('runLlmChat validates the model before calling the network', async () => {
  let called = false;
  await assert.rejects(
    runLlmChat({
      config: { ...baseConfig, model: '   ' },
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: () => {},
      fetchImpl: async () => {
        called = true;
        return sseResponse([]);
      },
    }),
    /Не задана модель/,
  );
  assert.equal(called, false);
});

test('runLlmChat aborts a stalled connection after the idle timeout', async () => {
  await assert.rejects(
    runLlmChat({
      config: baseConfig,
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: () => {},
      timeoutMs: 20,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            const error = new Error('The operation was aborted.');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    }),
    /не ответила за отведённое время/,
  );
});

test('runLlmChat rejects responses with a declared oversized body', async () => {
  await assert.rejects(
    runLlmChat({
      config: baseConfig,
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: () => {},
      fetchImpl: async () =>
        new Response('x', {
          status: 200,
          headers: {
            'content-type': 'text/event-stream',
            'content-length': String(2 * 1024 * 1024),
          },
        }),
    }),
    /Ответ модели слишком большой/,
  );
});

test('runLlmChat stops reading a stream that grows past the limit', async () => {
  const chunk = 'x'.repeat(300 * 1024);
  await assert.rejects(
    runLlmChat({
      config: baseConfig,
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: () => {},
      fetchImpl: async () => sseResponse([chunk, chunk, chunk, chunk]),
    }),
    /Ответ модели слишком большой/,
  );
});
