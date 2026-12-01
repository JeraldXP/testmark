import type { ChatMessage, LlmConfig } from '../shared/types';

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export const DEFAULT_LLM_TIMEOUT_MS = 120_000;
export const MAX_LLM_RESPONSE_BYTES = 1024 * 1024;

export interface SseParser {
  push(chunk: string): void;
  flush(): void;
}

/**
 * Minimal Server-Sent Events parser. It accepts arbitrary text chunks (network
 * boundaries do not have to follow event boundaries) and forwards the `data`
 * payload of every complete event.
 */
export function createSseParser(onEvent: (data: string) => void): SseParser {
  let buffer = '';
  let dataLines: string[] = [];
  const processLine = (line: string): void => {
    if (line === '') {
      if (dataLines.length) {
        const data = dataLines.join('\n');
        dataLines = [];
        onEvent(data);
      }
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
  };
  return {
    push(chunk: string): void {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        let line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        processLine(line);
        newline = buffer.indexOf('\n');
      }
    },
    flush(): void {
      if (buffer) {
        let line = buffer;
        buffer = '';
        if (line.endsWith('\r')) line = line.slice(0, -1);
        processLine(line);
      }
      processLine('');
    },
  };
}

export function buildChatEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed)
    throw new Error('Не задан адрес API. Укажите его в настройках.');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Некорректный адрес API в настройках.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error('Адрес API должен начинаться с http:// или https://.');
  const pathname = url.pathname.replace(/\/+$/, '');
  const base = `${url.origin}${pathname}`;
  if (/\/chat\/completions$/.test(pathname)) return `${base}${url.search}`;
  return `${base}/chat/completions${url.search}`;
}

function contentToString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  let text = '';
  for (const part of value) {
    if (typeof part === 'string') text += part;
    else if (part && typeof part === 'object') {
      const item = part as Record<string, unknown>;
      if (typeof item.text === 'string') text += item.text;
    }
  }
  return text;
}

function firstChoice(parsed: unknown): Record<string, unknown> | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const choices = (parsed as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || !choices.length) return null;
  const choice = choices[0];
  return choice && typeof choice === 'object'
    ? (choice as Record<string, unknown>)
    : null;
}

export function extractDeltaText(parsed: unknown): string {
  const choice = firstChoice(parsed);
  if (!choice) return '';
  const delta = choice.delta;
  if (delta && typeof delta === 'object')
    return contentToString((delta as Record<string, unknown>).content);
  return typeof choice.text === 'string' ? choice.text : '';
}

export function extractMessageText(parsed: unknown): string {
  const choice = firstChoice(parsed);
  if (!choice) return '';
  const message = choice.message;
  if (message && typeof message === 'object')
    return contentToString((message as Record<string, unknown>).content);
  return typeof choice.text === 'string' ? choice.text : '';
}

function extractErrorMessage(parsed: unknown): string {
  if (!parsed || typeof parsed !== 'object') return '';
  const error = (parsed as { error?: unknown }).error;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return '';
}

async function readErrorDetail(response: Response): Promise<string> {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return response.statusText || 'без описания';
  }
  try {
    const parsed: unknown = JSON.parse(text);
    const message = extractErrorMessage(parsed);
    if (message) text = message;
  } catch {
    // Plain-text error bodies are used as-is.
  }
  text = text.trim();
  return text ? text.slice(0, 500) : response.statusText || 'без описания';
}

/**
 * Turns a Node/Chromium network failure into a readable chain of causes, e.g.
 * `fetch failed · getaddrinfo ENOTFOUND api.example.com · ENOTFOUND`.
 */
export function describeNetworkError(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    const record = value as Record<string, unknown>;
    const message =
      typeof record.message === 'string' ? record.message.trim() : '';
    if (message && !parts.includes(message)) parts.push(message);
    for (const key of ['code', 'errno', 'syscall', 'hostname'] as const) {
      const item = record[key];
      const text =
        typeof item === 'string' || typeof item === 'number'
          ? String(item).trim()
          : '';
      if (text && !parts.includes(text)) parts.push(text);
    }
    visit(record.cause);
    const nested = record.errors;
    if (Array.isArray(nested)) for (const item of nested) visit(item);
  };
  visit(error);
  return parts.length ? parts.join(' · ') : 'неизвестная сетевая ошибка';
}

export interface RunLlmChatOptions {
  config: LlmConfig;
  messages: ChatMessage[];
  onDelta: (text: string) => void;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  /** Idle timeout: reset on every received chunk. Zero disables it. */
  timeoutMs?: number;
}

function timeoutError(): Error {
  return new Error(
    'Модель не ответила за отведённое время. Проверьте подключение и повторите запрос.',
  );
}

/**
 * Sends an OpenAI-compatible chat completion request and streams text deltas.
 * `fetchImpl` is injectable so the parser and error handling can be unit-tested
 * without network access. A stalled connection is aborted by an idle timeout,
 * and the response body is capped to protect memory.
 */
export async function runLlmChat(options: RunLlmChatOptions): Promise<void> {
  const { config, messages, onDelta, signal } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  if (!config.model.trim())
    throw new Error('Не задана модель. Укажите её в настройках.');
  const endpoint = buildChatEndpoint(config.baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (config.apiKey.trim())
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;

  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = (): void => {
    if (!timeoutMs) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  };
  const onExternalAbort = (): void => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const normalizeError = (error: unknown): Error => {
    if (
      signal?.aborted ||
      (error as { name?: string } | null)?.name === 'AbortError'
    )
      return error instanceof Error ? error : new Error(String(error));
    if (timedOut) return timeoutError();
    return error instanceof Error ? error : new Error(String(error));
  };

  arm();
  try {
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: config.model.trim(),
          messages,
          stream: true,
          temperature: config.temperature,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (timedOut) throw timeoutError();
      throw new Error(
        `Не удалось подключиться к API «${endpoint}»: ${describeNetworkError(error)}`,
      );
    }
    arm();
    if (!response.ok)
      throw new Error(
        `Ошибка API (${response.status}): ${await readErrorDetail(response)}`,
      );

    const declaredLength = Number(response.headers.get('content-length'));
    if (
      Number.isFinite(declaredLength) &&
      declaredLength > MAX_LLM_RESPONSE_BYTES
    )
      throw new Error('Ответ модели слишком большой.');

    const contentType = (
      response.headers.get('content-type') || ''
    ).toLowerCase();
    if (!contentType.includes('text/event-stream')) {
      // Some compatible servers ignore `stream: true` and return plain JSON.
      const body = await response.text();
      if (body.length > MAX_LLM_RESPONSE_BYTES)
        throw new Error('Ответ модели слишком большой.');
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(body);
      } catch {
        // An empty or malformed body is handled like an empty answer.
      }
      const text = extractMessageText(parsed);
      if (text) onDelta(text);
      return;
    }
    if (!response.body) throw new Error('API вернул пустой ответ.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let finished = false;
    let received = 0;
    const parser = createSseParser((data) => {
      if (data === '[DONE]') {
        finished = true;
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return; // Ignore comments and malformed keep-alive events.
      }
      const error = extractErrorMessage(parsed);
      if (error) throw new Error(`Ошибка API: ${error}`);
      const delta = extractDeltaText(parsed);
      if (delta) {
        arm();
        onDelta(delta);
      }
    });

    try {
      while (!finished) {
        const { done, value } = await reader.read();
        if (done) break;
        arm();
        if (value) {
          received += value.byteLength;
          if (received > MAX_LLM_RESPONSE_BYTES)
            throw new Error('Ответ модели слишком большой.');
          parser.push(decoder.decode(value, { stream: true }));
        }
      }
      if (!finished) {
        const rest = decoder.decode();
        if (rest) parser.push(rest);
        parser.flush();
      }
    } catch (error) {
      throw normalizeError(error);
    } finally {
      reader.cancel().catch(() => {});
    }
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}
