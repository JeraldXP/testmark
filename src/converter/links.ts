// Разрешение внешних ссылок для печати/экспорта и для открытия в браузере.
// Используется и при генерации DOCX (чтобы в документ попадали только
// безопасные схемы), и в main-процессе при обработке `shell:open-external`.
//
// Принцип: не доверяем строке из Markdown, а нормализуем её через `URL` и
// возвращаем по значению либо полный `href`, либо `null`.

/**
 * Проверяет и нормализует одну внешнюю ссылку.
 *
 * Возвращает нормализованный URL или `null`, если значение:
 * - не строка, слишком длинное или содержит управляющие/пробельные символы;
 * - не является `http:`, `https:` или `mailto:`;
 * - для не-mailto схем не имеет имени хоста.
 *
 * Исключаем также опасные схемы (`javascript:`, `data:`, `file:` и т. п.),
 * поэтому результат безопасно отдавать в `shell.openExternal`.
 */
export function safeExternalUrl(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 8192 ||
    /[\u0000-\u0020\u007f]/.test(value)
  )
    return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return null;
    // Для обычных веб-ссылок нужен хост (у `mailto:` его нет — это ок).
    if (url.protocol !== 'mailto:' && !url.hostname) return null;
    return url.href;
  } catch {
    // Строка не распозналась как URL — отбрасываем.
    return null;
  }
}
