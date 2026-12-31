/**
 * Dictation's routes (spec 2026-12-29-voice-dictation-design → Server API),
 * all behind the API token like every route.
 *
 * Every route acts on this Mac's own model choice (`DICTATION_SETTING.model`
 * is per device), and the transcription reads the language and the
 * vocabulary from the settings, never from the request. A route that acts
 * answers 409 `unavailable` off the Mac (`dictationAvailable`) and once the
 * server has begun to close (`close`); downloading,
 * warming and transcribing answer 409 `off` while the Labs switch is off, and
 * warming and transcribing 409 `not_ready` until everything the model needs
 * is downloaded. Cancelling a download and deleting the model work with the
 * switch off. Off the Mac
 * nothing is spawned and nothing downloaded.
 *
 * The phone reaches the status and the warm-up through the allowlist; its
 * recordings arrive as a blob and go through `transcribeForMember`, which
 * decides exactly as the HTTP route does.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  DICTATION_PUT_MAX_BYTES,
  type DictationError,
  type DictationRefusal,
  type DictationSettings,
  type DictationStatus,
  type DictationUnavailableReason,
} from '@orbital/shared/dictation';
import type { AssetStore } from './download.js';
import { TranscriberError, type DictationEngine } from './engine.js';

/**
 * whisper-server's deployment target, macOS 13.3, as the Darwin kernel
 * release it comes with (`os.release()`): major, minor.
 */
const MIN_DARWIN_RELEASE = [22, 4] as const;

/** Why this machine cannot transcribe; null on a Mac on Apple silicon, at least whisper-server's deployment target. */
export function dictationUnavailableReason(platform: NodeJS.Platform, arch: string, kernelRelease: string): DictationUnavailableReason | null {
  if (platform !== 'darwin') return 'not_macos';
  if (arch !== 'arm64') return 'not_apple_silicon';
  const match = /^(\d+)\.(\d+)/.exec(kernelRelease);
  if (!match) return 'macos_too_old';
  const [major, minor] = [Number(match[1]), Number(match[2])];
  const [minMajor, minMinor] = MIN_DARWIN_RELEASE;
  return major > minMajor || (major === minMajor && minor >= minMinor) ? null : 'macos_too_old';
}

/** Whether this machine can transcribe: a Mac on Apple silicon, at least whisper-server's deployment target. */
export function dictationAvailable(platform: NodeJS.Platform, arch: string, kernelRelease: string): boolean {
  return dictationUnavailableReason(platform, arch, kernelRelease) === null;
}

export type DictationDeps = {
  /** `dictationAvailable` for this host. */
  available: boolean;
  /** `dictationUnavailableReason` for this host, said in the status when `available` is false. */
  unavailableReason?: DictationUnavailableReason | null;
  /** The settings as stored on this Mac, read per call so a change applies at once. */
  settings: () => DictationSettings;
  store: Pick<AssetStore, 'state' | 'start' | 'cancel' | 'remove'>;
  engine: Pick<DictationEngine, 'warm' | 'transcribe' | 'running' | 'model' | 'stop'>;
  /** The names a spoken command may say (`houston/vocabulary.ts`), added to the vocabulary for a recording of one. */
  commandNames?: () => string;
  /**
   * Told of a transcription that failed, with its reason: the server records
   * it in the error log. The caller only ever hears `failed`.
   */
  onTranscriptionFailed?: (failure: { message: string; detail: string | null; context: Record<string, unknown> }) => void;
};

/** What a route needs besides this Mac: nothing more, the switch on, or the switch on and the assets present. */
type Needs = 'anywhere' | 'on' | 'ready';

export type MemberTranscription = { text: string } | { error: DictationError };

export type Dictation = {
  status(): DictationStatus;
  /**
   * The refusal for a route that acts, if any: `unavailable` off the Mac or
   * once `close` has begun;
   * then, for `'on'` routes, `off`; then, for `'ready'` routes, `not_ready`.
   * Cancelling and deleting are `'anywhere'`: freeing the disk needs no switch.
   */
  refusal(needs: Needs): DictationRefusal | null;
  settings(): DictationSettings;
  deps: DictationDeps;
  /** A recording from a member of the group, transcribed as the HTTP route would; `command`: spoken into Houston. */
  transcribeForMember(wav: Buffer, command?: boolean): Promise<MemberTranscription>;
  /**
   * Refuses every call from now on, cancels a download and resolves once the
   * transcriber's process is gone. A phone recording that lands while the
   * rest of the server closes never spawns a process nobody would stop.
   */
  close(): Promise<void>;
  /** Some settings changed: with the switch turned off, a download is cancelled and the transcriber stops. */
  settingsChanged(): void;
};

export function createDictation(deps: DictationDeps): Dictation {
  const { store, engine } = deps;
  /** Set by `close`, never cleared: a closing server starts nothing. */
  let closing = false;

  function status(): DictationStatus {
    const settings = deps.settings();
    const assets = store.state(settings.model);
    return {
      available: deps.available,
      ...(!deps.available && deps.unavailableReason ? { unavailableReason: deps.unavailableReason } : {}),
      enabled: settings.enabled,
      ready: deps.available && settings.enabled && assets.state === 'present',
      model: settings.model,
      assets,
      running: engine.running(),
    };
  }

  function refusal(needs: Needs): DictationRefusal | null {
    if (!deps.available || closing) return 'unavailable';
    if (needs === 'anywhere') return null;
    const settings = deps.settings();
    if (!settings.enabled) return 'off';
    if (needs === 'ready' && store.state(settings.model).state !== 'present') return 'not_ready';
    return null;
  }

  return {
    status,
    refusal,
    settings: deps.settings,
    deps,
    async transcribeForMember(wav, command = false) {
      const refused = refusal('ready');
      if (refused) return { error: refused };
      const { model, language, vocabulary } = deps.settings();
      const names = command ? (deps.commandNames?.() ?? '') : '';
      try {
        return { text: await engine.transcribe(model, wav, { language, prompt: [vocabulary, names].filter(Boolean).join(', ') }) };
      } catch (err) {
        const words = err instanceof Error ? err.message : String(err);
        console.warn(`[dictation] transcription failed: ${words}`);
        // A transcriber stopped on purpose (the switch off, the server closing) is no failure to keep.
        if (!(err instanceof TranscriberError && err.code === 'stopped')) deps.onTranscriptionFailed?.({
          message: `A dictation could not be transcribed: ${err instanceof TranscriberError ? err.code : 'unexpected error'}.`,
          // A crash's or a stuck start's stderr tail rides in the message of a TranscriberError, so in its stack.
          detail: err instanceof Error ? (err.stack ?? words) : words,
          context: {
            ...(err instanceof TranscriberError ? { code: err.code } : {}),
            model,
            language,
            bytes: wav.length,
          },
        });
        return { error: 'failed' };
      }
    },
    async close() {
      closing = true;
      store.cancel();
      await engine.stop();
    },
    settingsChanged() {
      if (deps.settings().enabled) return;
      // Off on any device of the group: nothing more is fetched; what is on disk stays (83g TURNING IT OFF).
      store.cancel();
      void engine.stop();
    },
  };
}

export function registerDictationRoutes(app: FastifyInstance, dictation: Dictation): void {
  const { store, engine } = dictation.deps;

  /** Sends the refusal and says so; false when the route may act. */
  function refused(reply: FastifyReply, needs: Needs): boolean {
    const error = dictation.refusal(needs);
    if (!error) return false;
    void reply.code(409).send({ error });
    return true;
  }

  // Before the requests in flight are waited for: stopping the transcriber
  // ends a transcription or a model load under way, so its request finishes
  // and the close is not held up until a deadline or a SIGKILL cuts it short.
  app.addHook('preClose', () => dictation.close());

  app.get('/api/dictation', () => dictation.status());

  // Turning dictation on, or "Download the model" on another Mac of the group.
  app.post('/api/dictation/download', (_req, reply) => {
    if (refused(reply, 'on')) return reply;
    store.start(dictation.settings().model);
    return reply.code(202).send(dictation.status());
  });

  // Cancelling and deleting work with the switch off too: freeing the disk must not mean turning dictation on.
  app.delete('/api/dictation/download', (_req, reply) => {
    if (refused(reply, 'anywhere')) return reply;
    store.cancel();
    return dictation.status();
  });

  app.delete('/api/dictation/model', (_req, reply) => {
    if (refused(reply, 'anywhere')) return reply;
    const { model } = dictation.settings();
    store.remove(model);
    // A loaded model keeps its file open: the process goes with it, so the disk is freed.
    if (engine.model() === model) void engine.stop();
    return dictation.status();
  });

  // The mic press: the model loads while the user speaks.
  app.post('/api/dictation/warm', (_req, reply) => {
    if (refused(reply, 'ready')) return reply;
    engine.warm(dictation.settings().model);
    return reply.code(204).send();
  });

  app.post('/api/dictation/transcribe', async (req, reply) => {
    if (refused(reply, 'ready')) return reply;
    // One byte past the cap tells a recording over it from one exactly at it.
    const part = await req.file({ limits: { fileSize: DICTATION_PUT_MAX_BYTES + 1 }, throwFileSizeLimit: false });
    if (!part) return reply.code(400).send({ error: 'missing_file' });
    const wav = await part.toBuffer();
    if (part.file.truncated || wav.length > DICTATION_PUT_MAX_BYTES) {
      return reply.code(413).send({ error: 'too_large', size: wav.length, ...(part.file.truncated ? { truncated: true } : {}) });
    }
    if (wav.length === 0) return reply.code(400).send({ error: 'empty_file' });
    const result = await dictation.transcribeForMember(wav, (req.query as { for?: unknown }).for === 'command');
    if ('text' in result) return result;
    return reply.code(result.error === 'failed' ? 502 : 409).send({ error: result.error });
  });
}
