/**
 * Ships the offline engines behind Scan Bill and Voice Entry with the app,
 * so they work without internet: the Tesseract OCR worker, its WebAssembly
 * core and English data, and the ONNX runtime that runs Whisper.
 *
 * In dev the files are served from node_modules; in a build they are
 * copied into the renderer output under assist/.
 */
import fs from 'fs';
import path from 'path';

const ASSETS = {
  'assist/tesseract/worker.min.js': 'tesseract.js/dist/worker.min.js',
  'assist/tesseract/tesseract-core-lstm.wasm.js':
    'tesseract.js-core/tesseract-core-lstm.wasm.js',
  'assist/tesseract/tesseract-core-simd-lstm.wasm.js':
    'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'assist/tesseract/tesseract-core-relaxedsimd-lstm.wasm.js':
    'tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js',
  'assist/tesseract/lang/eng.traineddata.gz':
    '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
  'assist/ort/ort-wasm-simd-threaded.asyncify.mjs':
    'onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs',
  'assist/ort/ort-wasm-simd-threaded.asyncify.wasm':
    'onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm',
};

const TYPES = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.gz': 'application/octet-stream',
};

export function assistAssets(root) {
  const source = (file) => path.join(root, 'node_modules', ASSETS[file]);
  return {
    name: 'ledra-assist-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = decodeURIComponent((req.url ?? '').split('?')[0]).replace(
          /^\//,
          ''
        );
        if (!ASSETS[file]) {
          return next();
        }
        res.setHeader(
          'Content-Type',
          TYPES[path.extname(file)] ?? 'application/octet-stream'
        );
        fs.createReadStream(source(file)).pipe(res);
      });
    },
    generateBundle() {
      for (const file of Object.keys(ASSETS)) {
        this.emitFile({
          type: 'asset',
          fileName: file,
          source: fs.readFileSync(source(file)),
        });
      }
    },
  };
}
