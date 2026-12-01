// Чтение и запись `settings.json` в пользовательском каталоге данных
// (`app.getPath('userData')`). Это единственное место, которое знает, как
// устроен файл настроек на диске; всё остальное общается с ним через функции
// `loadSettings` / `persistSettings`.

import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  SETTINGS_LIMITS,
  Settings,
} from '../src/shared/types';
import { writeFileAtomic } from './atomic-write';

// Возвращает глубокую копию значений по умолчанию: объект `llm` тоже
// копируется, чтобы не мутировать общий `DEFAULT_SETTINGS` (он заморожен).
function defaults(): Settings {
  return { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm } };
}

/**
 * Загружает настройки из `settings.json`. Отсутствующий файл, пустой JSON,
 * некорректные значения и чрезмерно большой файл трактуются одинаково:
 *
 * - файл просто не существует — создаём файл с настройками по умолчанию;
 * - файл больше лимита или не читается как JSON — отдаём значения по умолчанию.
 *
 * Ни одна из ошибок не приводит к падению приложения: пользователь получает
 * безопасные настройки по умолчанию, а повреждённый/большой файл не удаляется
 * (его можно изучить вручную).
 */
export async function loadSettings(userData: string): Promise<Settings> {
  const target = path.join(userData, 'settings.json');
  let text: string;
  try {
    const stat = await fs.stat(target);
    // Чрезмерно большой файл настроек не читаем в память — считаем его
    // невалидным, но оставляем на диске нетронутым.
    if (stat.size > SETTINGS_LIMITS.fileBytes) return defaults();
    text = await fs.readFile(target, 'utf8');
  } catch (error) {
    // Файла нет — создаём его с настройками по умолчанию и возвращаем их.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      const initial = defaults();
      await persistSettings(userData, initial).catch(() => {});
      return initial;
    }
    // Любая другая ошибка (например, нет прав) пробрасывается наверх.
    throw error;
  }
  try {
    // `normalizeSettings` помимо проверки восстанавливает значения по
    // умолчанию для устаревших/повреждённых полей.
    return normalizeSettings(JSON.parse(text));
  } catch {
    // Невалидный JSON трактуем как некорректные настройки.
  }
  return defaults();
}

/**
 * Сохраняет настройки в `settings.json`. Каталог создаётся при необходимости,
 * файл пишется атомарно и с ограниченными правами `0600` (доступ только
 * владельцу), чтобы API-ключ не читался другими пользователями системы.
 */
export async function persistSettings(
  userData: string,
  settings: Settings,
): Promise<void> {
  await fs.mkdir(userData, { recursive: true });
  await writeFileAtomic(
    path.join(userData, 'settings.json'),
    `${JSON.stringify(settings, null, 2)}\n`,
    { mode: 0o600 },
  );
}
