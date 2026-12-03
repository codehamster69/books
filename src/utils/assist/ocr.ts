import type { Worker } from 'tesseract.js';
import { assetUrl } from '.';

let worker: Promise<Worker> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

async function getWorker(): Promise<Worker> {
  if (!worker) {
    worker = import('tesseract.js').then(({ createWorker }) =>
      createWorker('eng', 1, {
        // Everything is loaded from files shipped with Ledra: no internet.
        workerPath: assetUrl('assist/tesseract/worker.min.js'),
        corePath: assetUrl('assist/tesseract/'),
        langPath: assetUrl('assist/tesseract/lang'),
        gzip: true,
        cacheMethod: 'none',
        workerBlobURL: false,
      })
    );
    worker.catch(() => (worker = null));
  }
  return worker;
}

/** Reads the text of a bill image on this computer. */
export async function recognizeText(
  canvas: HTMLCanvasElement
): Promise<string> {
  if (idleTimer) {
    clearTimeout(idleTimer);
  }
  const ocr = await getWorker();
  const { data } = await ocr.recognize(canvas);
  // Free the memory if no other bill is scanned within a minute.
  idleTimer = setTimeout(() => {
    const current = worker;
    worker = null;
    void current?.then((w) => w.terminate());
  }, 60_000);
  return data.text;
}
