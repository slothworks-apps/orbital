/**
 * What dictation fetches into `<dataDir>/dictation/` before it can
 * transcribe (spec 2026-12-29-voice-dictation-design → Transcription on the
 * Mac, ADR dictation-fetches-its-transcriber): the transcriber, its
 * voice-activity model and the Whisper model the user chose. Each is pinned
 * by URL, SHA-256 and size; a file that does not match is never used.
 */
import type { DictationModel } from '@orbital/shared/dictation';

export type DictationAsset = {
  /** The file's name in `<dataDir>/dictation/`. */
  name: string;
  url: string;
  sha256: string;
  bytes: number;
  /** Made executable once verified. */
  executable?: true;
};

/**
 * The whisper.cpp release the transcriber is built from by
 * `.github/workflows/whisper-server.yml`, which uploads it to Orbital's
 * download bucket (ADR dictation-fetches-its-transcriber).
 */
const WHISPER_CPP_TAG = 'v1.7.6';

/**
 * whisper.cpp's `whisper-server` for macOS arm64.
 */
export const TRANSCRIBER: DictationAsset = {
  name: 'whisper-server',
  url: `https://apt.slothworks.io/dictation/whisper-server-${WHISPER_CPP_TAG}-darwin-arm64`,
  sha256: '86f185e6f8e53147d73bde7cb44f70c2c5d505f7047799a15afbb7c71946fee3',
  bytes: 2528592,
  executable: true,
};

/**
 * The Hugging Face commits the models are fetched at: a URL on `main` follows
 * whatever the repository pushes next, and a file replaced there would fail
 * its hash on every Mac until Orbital is updated.
 */
const WHISPER_VAD_REVISION = '9ffd54a1e1ee413ddf265af9913beaf518d1639b';
const WHISPER_CPP_MODELS_REVISION = '5359861c739e955e79d9a303bcbc70fb988958b1';

/** Silero VAD, which cuts silence before transcription. */
export const VAD_MODEL: DictationAsset = {
  name: 'ggml-silero-v5.1.2.bin',
  url: `https://huggingface.co/ggml-org/whisper-vad/resolve/${WHISPER_VAD_REVISION}/ggml-silero-v5.1.2.bin`,
  sha256: '29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf',
  bytes: 885098,
};

export const MODELS: Record<DictationModel, DictationAsset> = {
  'large-v3-turbo-q5_0': {
    name: 'ggml-large-v3-turbo-q5_0.bin',
    url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${WHISPER_CPP_MODELS_REVISION}/ggml-large-v3-turbo-q5_0.bin`,
    sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
    bytes: 574041195,
  },
  'large-v3-turbo': {
    name: 'ggml-large-v3-turbo.bin',
    url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${WHISPER_CPP_MODELS_REVISION}/ggml-large-v3-turbo.bin`,
    sha256: '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69',
    bytes: 1624555275,
  },
};

/** Everything dictation needs with `model`, the transcriber first. */
export function assetsFor(model: DictationModel): DictationAsset[] {
  return [TRANSCRIBER, VAD_MODEL, MODELS[model]];
}

/**
 * For development: `ORBITAL_DICTATION_TRANSCRIBER`, an absolute path to a
 * whisper-server built locally, run in place of `TRANSCRIBER` and never
 * fetched or verified. Null when unset or not absolute.
 */
export function transcriberOverride(env: NodeJS.ProcessEnv): string | null {
  const path = env.ORBITAL_DICTATION_TRANSCRIBER?.trim();
  return path && path.startsWith('/') ? path : null;
}
