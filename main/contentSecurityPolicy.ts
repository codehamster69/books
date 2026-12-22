/**
 * What Ledra's window may load and connect to. The page comes from the
 * installer; the only outside hosts are the exchange rate service and
 * Hugging Face, for the optional voice model download.
 *
 * 'unsafe-eval' is needed because print templates are compiled at runtime
 * (Vue's template compiler), 'wasm-unsafe-eval' for voice and scanning.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self' blob: 'unsafe-eval' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self' data: blob: https://api.vatcomply.com https://huggingface.co https://*.huggingface.co https://*.hf.co",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
