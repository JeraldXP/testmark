// Помощник для диалогов сохранения: подставляет нужное расширение, если
// пользователь его не указал, и при этом не портит имена, где точка является
// частью имени (например `v1.2`) или где расширение уже верное.
//
// Намеренно не используется `path.extname`: он считает `v1.2`, `report.`,
// `.md` именами с расширением, хотя для диалога сохранения это не так.

// Типы файлов, для которых умеем подбирать расширение.
export type SaveExtension = 'md' | 'docx';

// Регулярные выражения, проверяющие, что файл уже оканчивается нужным
// расширением. Для `.md` допускаются и `.md`, и `.markdown`.
const EXPECTED_EXTENSION: Record<SaveExtension, RegExp> = {
  md: /\.(?:md|markdown)$/u,
  docx: /\.docx$/u,
};

/**
 * Добавляет расширение по умолчанию, когда выбранное имя файла им ещё не
 * заканчивается. Сначала отбрасываются хвостовые точки (чтобы `report.` стало
 * `report.md`, а не `report..md`), затем проверяется фактическое окончание.
 *
 * Если расширение уже подходящее — имя возвращается как есть; иначе дописываем
 * `.<extension>`. Регистр окончания не важен (`Report.MD` → `Report.MD`).
 */
export function withDefaultExtension(
  selected: string,
  extension: SaveExtension,
): string {
  const withoutTrailingDots = selected.replace(/\.+$/u, '');
  if (EXPECTED_EXTENSION[extension].test(withoutTrailingDots.toLowerCase()))
    return withoutTrailingDots;
  return `${withoutTrailingDots}.${extension}`;
}
