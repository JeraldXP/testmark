// Валидация входящего запроса к LLM-чату, приходящего из renderer по IPC.
// Renderer считается ненадёжным: здесь проверяется тип, роли, размер истории и
// ограничивается общий объём текста, чтобы не отправлять в модель гигантские
// или некорректные данные.

import type { ChatMessage } from '../src/shared/types';

// Жёсткие лимиты истории чата.
export const MAX_CHAT_MESSAGES = 100;
export const MAX_CHAT_CHARS = 200_000;

/**
 * Проверяет и нормализует полезную нагрузку `{ messages: [...] }`.
 *
 * Требования к каждому сообщению: роль `user` или `assistant`, а содержимое —
 * строка. Пустые по содержимому сообщения пропускаются, а если после фильтрации
 * не осталось ни одного — выбрасывается исключение (пустой запрос смысла не
 * имеет). Суммарная длина всех сообщений ограничивается константой.
 *
 * Попутно отбрасываются лишние поля, поэтому результат безопасно класть в
 * запрос к API.
 */
export function parseChatMessages(value: unknown): ChatMessage[] {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Некорректный запрос к модели.');
  const raw = (value as { messages?: unknown }).messages;
  // Нет массива или он пуст — запрос невалиден.
  if (!Array.isArray(raw) || raw.length === 0)
    throw new Error('Пустой запрос к модели.');
  if (raw.length > MAX_CHAT_MESSAGES)
    throw new Error('Слишком длинная история чата.');
  let total = 0;
  const messages: ChatMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('Некорректное сообщение чата.');
    const record = item as Record<string, unknown>;
    const role = record.role;
    const content = record.content;
    if (
      (role !== 'user' && role !== 'assistant') ||
      typeof content !== 'string'
    )
      throw new Error('Некорректное сообщение чата.');
    // Пустые по содержимому сообщения не несём в модель.
    if (!content.trim()) continue;
    total += content.length;
    if (total > MAX_CHAT_CHARS)
      throw new Error('История чата слишком длинная.');
    messages.push({ role, content });
  }
  if (!messages.length) throw new Error('Пустой запрос к модели.');
  return messages;
}
