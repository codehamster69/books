import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfPage {
  /** Text from the PDF's own text layer; empty for scanned PDFs. */
  text: string;
  canvas: HTMLCanvasElement;
}

interface TextItem {
  str: string;
  transform: number[];
}

/** Rebuilds lines from positioned text items, top to bottom. */
function itemsToText(items: TextItem[]): string {
  const rows = new Map<number, { x: number; str: string }[]>();
  for (const item of items) {
    if (!item.str.trim()) {
      continue;
    }
    const y = Math.round(item.transform[5] / 3) * 3;
    const row = rows.get(y) ?? [];
    row.push({ x: item.transform[4], str: item.str });
    rows.set(y, row);
  }
  return [...rows.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, row]) =>
      row
        .sort((a, b) => a.x - b.x)
        .map((r) => r.str)
        .join('  ')
    )
    .join('\n');
}

/** Reads up to `maxPages` pages: their text and a rendering for QR and OCR. */
export async function readPdf(file: Blob, maxPages = 2): Promise<PdfPage[]> {
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data });
  const pdf = await task.promise;
  const pages: PdfPage[] = [];
  try {
    for (let n = 1; n <= Math.min(pdf.numPages, maxPages); n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const text = itemsToText(content.items as TextItem[]);
      const viewport = page.getViewport({ scale: 2.5 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      pages.push({ text, canvas });
    }
  } finally {
    await task.destroy();
  }
  return pages;
}
