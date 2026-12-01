// Отдельный worker-поток для преобразования Markdown → DOCX.
//
// Причины выноса в поток: генерация DOCX может быть долгой и тяжёлой по
// памяти, а само преобразование — чистая функция от строки и параметров.
// Поэтому main-процесс создаёт worker, передаёт ему данные через `workerData`
// и ждёт ровно одно сообщение с готовым буфером (или с ошибкой).

import { parentPort, workerData } from 'node:worker_threads';
import {
  markdownToDocx,
  ConversionOptions,
} from '../src/converter/markdown-to-docx';

// Контракт входных данных (уже проверен в main-процессе).
interface ConversionRequest {
  markdown: string;
  options: ConversionOptions;
}
const request = workerData as ConversionRequest;
(async () => {
  try {
    const buffer = await markdownToDocx(request.markdown, request.options);
    // Отправляем буфер обратно; родитель конвертирует его во время ожидания.
    parentPort?.postMessage({ buffer });
  } catch (error) {
    // Ошибку передаём строкой, чтобы worker не упал необработанным исключением.
    parentPort?.postMessage({
      error:
        error instanceof Error
          ? error.message
          : 'Не удалось преобразовать Markdown.',
    });
  }
})();
