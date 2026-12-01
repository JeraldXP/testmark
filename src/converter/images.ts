// Чтение локальных изображений из Markdown с безопасной привязкой к каталогу
// документа. Используется двумя способами:
//   * при предпросмотре — через протокол `markdown-image://local/...`;
//   * при экспорте в DOCX — внутри `markdown-to-docx.ts`.
//
// Разрешены только растровые форматы (PNG/JPEG/GIF/BMP), размер ограничен, а
// путь всегда резолвится относительно каталога документа (или `data:`-URI).
// Никаких внешних URL и обходов корневого каталога.

import fs from 'node:fs/promises';
import path from 'node:path';
import { imageSize } from 'image-size';

// Максимальный размер файла изображения (10 МиБ), чтобы не читать в память
// гигантские картинки. Для base64-строк допускается запас ~40% сверху.
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = new Set(['png', 'jpg', 'gif', 'bmp']);

// Готовое к встраиванию изображение: сырые байты, тип и реальные размеры.
export interface LocalImage {
  data: Buffer;
  type: 'png' | 'jpg' | 'gif' | 'bmp';
  width: number;
  height: number;
}

// Изображения ограничены растрами и каталогом документа.
/**
 * Читает изображение по источнику (`src`) и возвращает описание либо `null`.
 *
 * `source` — либо `data:`-URI (base64), либо относительный путь/имя файла
 * относительно `basePath` (обычно это каталог открытого Markdown-документа).
 *
 * Пути с абсолютными префиксами (схемы `http:`, `https:`, `file:` и т. п.) или
 * с ведущим `/`/`\` сразу отклоняются: изображения должны быть локальными.
 * Вложенные пути не обязаны находиться строго внутри `basePath` — проверяется
 * только отсутствие выхода за его пределы через `..`.
 * Любая ошибка (нет файла, слишком большой, неверный формат) приводит к `null`,
 * а не к исключению — вызывающий код в таком случае просто пропустит картинку.
 */
export async function readImage(
  source: string,
  basePath?: string,
): Promise<LocalImage | null> {
  try {
    let data: Buffer;
    if (/^data:/i.test(source)) {
      // data:-URI: вытаскиваем base64-полезную нагрузку и декодируем её.
      const match =
        /^data:image\/(?:png|jpe?g|gif|bmp);base64,([a-z\d+/=\s]+)$/i.exec(
          source,
        );
      const payload = match?.[1];
      if (!payload || payload.length > MAX_IMAGE_BYTES * 1.4) return null;
      data = Buffer.from(payload, 'base64');
    } else {
      // Локальный файл: запрещаем любые схемы и абсолютные пути.
      if (!basePath || !source || /^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(source))
        return null;
      // `realpath` раскрывает символьные ссылки — это и есть эталонный корень,
      // от которого затем проверяется, что результат не вышел за пределы.
      const root = await fs.realpath(basePath);
      // Вызывающий передаёт уже готовое имя файла: протокол предпросмотра
      // декодировал свою query-строку, а в Markdown источники записаны как есть.
      // Повторный decode испортил бы имена, содержащие `%`.
      const imagePath = await fs.realpath(path.resolve(root, source));
      const relative = path.relative(root, imagePath);
      // Если файл лежит вне каталога документа — отбрасываем.
      if (
        !relative ||
        relative.startsWith(`..${path.sep}`) ||
        relative === '..' ||
        path.isAbsolute(relative)
      )
        return null;
      const handle = await fs.open(imagePath, 'r');
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) return null;
        data = await handle.readFile();
      } finally {
        // Файл закрываем в любом случае, даже после ошибки.
        await handle.close();
      }
    }
    // Общая проверка: пустые и чрезмерно большие данные не принимаем.
    if (!data.length || data.length > MAX_IMAGE_BYTES) return null;
    const dimensions = imageSize(data);
    if (
      !dimensions.type ||
      !IMAGE_TYPES.has(dimensions.type) ||
      !dimensions.width ||
      !dimensions.height
    )
      return null;
    return {
      data,
      type: dimensions.type as LocalImage['type'],
      width: dimensions.width,
      height: dimensions.height,
    };
  } catch {
    // Любая ошибка чтения/разбора трактуется как «изображение недоступно».
    return null;
  }
}
