import jsQR from 'jsqr';

/**
 * Looks for a QR code in an image. Phone photos are large and the QR on a
 * bill is small, so the image is tried at a few sizes and also in quarters.
 */
export function findQrText(canvas: HTMLCanvasElement): string | null {
  const attempts: { sx: number; sy: number; sw: number; sh: number }[] = [];
  const { width, height } = canvas;
  attempts.push({ sx: 0, sy: 0, sw: width, sh: height });
  const halfW = Math.floor(width / 2);
  const halfH = Math.floor(height / 2);
  // Overlapping quarters, the QR usually sits in a corner.
  for (const sx of [0, Math.floor(width / 4), halfW]) {
    for (const sy of [0, Math.floor(height / 4), halfH]) {
      attempts.push({ sx, sy, sw: halfW, sh: halfH });
    }
  }

  for (const target of [1600, 1000, 2400]) {
    for (const { sx, sy, sw, sh } of attempts) {
      const scale = Math.min(1, target / Math.max(sw, sh));
      const w = Math.max(1, Math.round(sw * scale));
      const h = Math.max(1, Math.round(sh * scale));
      const work = document.createElement('canvas');
      work.width = w;
      work.height = h;
      const ctx = work.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, w, h);
      const image = ctx.getImageData(0, 0, w, h);
      const code = jsQR(image.data, w, h, { inversionAttempts: 'attemptBoth' });
      if (code?.data) {
        return code.data;
      }
    }
  }
  return null;
}

export async function imageFileToCanvas(
  file: Blob
): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file, {
    imageOrientation: 'from-image',
  });
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}
