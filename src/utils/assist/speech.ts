/**
 * Voice capture and offline speech-to-text for Voice Entry.
 */
export type SpeechLanguage = 'en' | 'hi';

export interface ModelProgress {
  status: string;
  file?: string;
  progress?: number;
}

const SAMPLE_RATE = 16000;

export class Recorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream);
    this.recorder.ondataavailable = (e) =>
      e.data.size && this.chunks.push(e.data);
    this.recorder.start();
  }

  /** Stops recording and returns 16 kHz mono samples for Whisper. */
  async stop(): Promise<Float32Array> {
    const recorder = this.recorder;
    if (!recorder) {
      return new Float32Array();
    }
    await new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
      recorder.stop();
    });
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.recorder = null;
    const blob = new Blob(this.chunks, { type: recorder.mimeType });
    return decodeTo16k(blob);
  }

  cancel() {
    this.recorder?.stop();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.recorder = null;
  }
}

/** True when the loudest sample is below about -46 dBFS. */
export function isSilent(audio: Float32Array, threshold = 0.005): boolean {
  for (let i = 0; i < audio.length; i++) {
    if (Math.abs(audio[i]) >= threshold) {
      return false;
    }
  }
  return true;
}

export async function decodeTo16k(blob: Blob): Promise<Float32Array> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    const length = Math.ceil(decoded.duration * SAMPLE_RATE);
    const offline = new OfflineAudioContext(
      1,
      Math.max(1, length),
      SAMPLE_RATE
    );
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0);
  } finally {
    await context.close();
  }
}

let worker: Worker | null = null;
let nextId = 1;

export function transcribe(
  audio: Float32Array,
  options: {
    model: string;
    language: SpeechLanguage;
    onProgress?: (progress: ModelProgress) => void;
  }
): Promise<string> {
  worker ??= new Worker(new URL('./whisper.worker.ts', import.meta.url), {
    type: 'module',
  });
  const id = nextId++;
  const current = worker;
  return new Promise((resolve, reject) => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        id: number;
        type: string;
        text?: string;
        message?: string;
        progress?: ModelProgress;
      };
      if (data.id !== id) {
        return;
      }
      if (data.type === 'progress' && data.progress) {
        options.onProgress?.(data.progress);
        return;
      }
      current.removeEventListener('message', onMessage);
      if (data.type === 'result') {
        resolve(data.text ?? '');
      } else {
        reject(new Error(data.message ?? 'Speech recognition failed'));
      }
    };
    current.addEventListener('message', onMessage);
    current.postMessage(
      {
        id,
        type: 'transcribe',
        audio,
        model: options.model,
        language: options.language,
        assetBase: `${window.location.origin}/`,
      },
      [audio.buffer]
    );
  });
}
