import { App, BrowserWindow } from 'electron';
import fs from 'fs/promises';
import path from 'path';

export async function saveHtmlAsPdf(
  html: string,
  savePath: string,
  app: App,
  width: number, // centimeters
  height: number // centimeters
): Promise<boolean> {
  const printOptions = {
    margins: { top: 0, bottom: 0, left: 0, right: 0 }, // equivalent to previous 'marginType: 1'
    pageSize: {
      height: height / 2.54, // Convert from centimeters to inches
      width: width / 2.54, // Convert from centimeters to inches
    },
    printBackground: true,
  };

  const data = await withPrintWindow(html, app, width, height, (window) =>
    window.webContents.printToPDF(printOptions)
  );
  await fs.writeFile(savePath, data);
  return true;
}

/**
 * Loads the html in a hidden window for `print`. It goes through a file in a
 * private temporary folder, removed with the window even when printing fails.
 * The html is a finished document, so scripts in it never run.
 */
export async function withPrintWindow<T>(
  html: string,
  app: App,
  width: number, // centimeters
  height: number, // centimeters
  print: (window: BrowserWindow) => Promise<T>
): Promise<T> {
  const tempDir = await fs.mkdtemp(
    path.join(app.getPath('temp'), 'ledra-print-')
  );
  let printWindow: BrowserWindow | undefined;
  try {
    const htmlPath = path.join(tempDir, 'print.html');
    await fs.writeFile(htmlPath, html, { encoding: 'utf-8' });
    printWindow = new BrowserWindow({
      width: Math.floor(width * 28.333333), // pixels
      height: Math.floor(height * 28.333333), // pixels
      show: false,
      webPreferences: { javascript: false, sandbox: true },
    });
    await printWindow.loadFile(htmlPath);
    return await print(printWindow);
  } finally {
    printWindow?.destroy();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}
