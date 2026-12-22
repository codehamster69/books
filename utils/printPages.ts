/** Most documents that "Print all" puts in one file. */
export const MAX_PRINT_ALL = 200;

/** Joins rendered documents so that each one starts on a new page. */
export function joinPrintPages(documents: string[]): string {
  return documents
    .map((html, i) => {
      const breakAfter = i < documents.length - 1 ? 'page' : 'auto';
      return `<div class="print-document" style="break-after:${breakAfter}">${html}</div>`;
    })
    .join('');
}
