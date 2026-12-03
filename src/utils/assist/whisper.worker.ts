/**
 * Runs Whisper speech recognition on this computer, in a worker so the
 * window stays responsive. The model is downloaded once on first use and
 * kept in the app's cache; after that, recognition needs no internet.
 */
import { env, pipeline } from '@huggingface/transformers';

type Request = {
  id: number;
  type: 'transcribe';
  audio: Float32Array;
  model: string;
  language: 'en' | 'hi';
  assetBase: string;
};

type Transcriber = (
  audio: Float32Array,
  options: Record<string, unknown>
) => Promise<{ text: string } | { text: string }[]>;

let loaded: { model: string; transcriber: Promise<Transcriber> } | null = null;

function getTranscriber(model: string, assetBase: string, id: number) {
  if (loaded?.model === model) {
    return loaded.transcriber;
  }
  env.allowLocalModels = false;
  env.useBrowserCache = true;
  const onnx = env.backends.onnx as { wasm?: Record<string, unknown> };
  if (onnx.wasm) {
    // Use the runtime shipped with Ledra instead of a CDN.
    onnx.wasm.wasmPaths = {
      mjs: `${assetBase}assist/ort/ort-wasm-simd-threaded.asyncify.mjs`,
      wasm: `${assetBase}assist/ort/ort-wasm-simd-threaded.asyncify.wasm`,
    };
    onnx.wasm.numThreads = 1;
  }
  const transcriber = pipeline('automatic-speech-recognition', model, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: (progress: unknown) => {
      self.postMessage({ id, type: 'progress', progress });
    },
  }) as unknown as Promise<Transcriber>;
  loaded = { model, transcriber };
  transcriber.catch(() => (loaded = null));
  return transcriber;
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, audio, model, language, assetBase } = event.data;
  try {
    const transcriber = await getTranscriber(model, assetBase, id);
    // Hindi and Hinglish are translated to English text, which the
    // command parser understands; names come through transliterated.
    const output = await transcriber(audio, {
      language: language === 'hi' ? 'hindi' : 'english',
      task: language === 'hi' ? 'translate' : 'transcribe',
      chunk_length_s: 30,
    });
    const text = Array.isArray(output)
      ? output.map((o) => o.text).join(' ')
      : output.text;
    self.postMessage({ id, type: 'result', text: text.trim() });
  } catch (error) {
    self.postMessage({
      id,
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
