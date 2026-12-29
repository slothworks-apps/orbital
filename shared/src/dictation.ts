/**
 * Voice dictation (spec 2026-12-29-voice-dictation-design): a message spoken
 * into the composer and transcribed by Whisper on the Mac that runs the
 * session. The phone records and sends the recording there as a blob; the
 * text comes back in the blob's answer.
 *
 * What the Mac, the desktop and the phone agree on: the settings and how
 * they are read, the limits, the recording's media type and the shape of the
 * Mac's dictation status.
 */

/** The settings' keys. `enabled` is the Labs switch: off, dictation shows nowhere. */
export const DICTATION_SETTING = {
  enabled: 'dictation_enabled',
  language: 'dictation_language',
  vocabulary: 'dictation_vocabulary',
  model: 'dictation_model',
  after: 'dictation_after',
  endsWith: 'dictation_ends_with',
  pauseMs: 'dictation_pause_ms',
} as const;

/** The values each setting takes, its default first. */
const LANGUAGES = ['cs', 'auto', 'en'] as const;
const MODELS = ['large-v3-turbo-q5_0', 'large-v3-turbo'] as const;
const AFTER = ['insert', 'send'] as const;
const ENDS_WITH = ['tap', 'pause'] as const;

export type DictationLanguage = (typeof LANGUAGES)[number];
export type DictationModel = (typeof MODELS)[number];
export type DictationAfter = (typeof AFTER)[number];
export type DictationEndsWith = (typeof ENDS_WITH)[number];

/** The vocabulary until the user writes their own: developer terms and Czech verbs on English stems. */
export const DICTATION_DEFAULT_VOCABULARY =
  'commit, branch, merge, rebase, pull request, deploy, build, release, refactoring, endpoint, frontend, backend, '
  + 'TypeScript, React, Claude, Orbital, commitni, pushni, mergni, rebasni, bumpni, deployni, buildni, fixni, refaktoruj';

/** The pause that ends a recording when it ends with a pause: the range, its grid from the minimum, and the default. */
export const DICTATION_PAUSE_MS_MIN = 1000;
export const DICTATION_PAUSE_MS_MAX = 4000;
export const DICTATION_PAUSE_MS_STEP = 500;
export const DICTATION_PAUSE_MS_DEFAULT = 1500;

/** The transcriber is stopped after this long without a recording. */
export const IDLE_STOP_MS = 10 * 60_000;
/** A recording this long ends as a tap would end it. */
export const MAX_RECORDING_MS = 5 * 60_000;
/** The largest recording the Mac takes, from the web or the phone. */
export const DICTATION_PUT_MAX_BYTES = 12 * 1024 * 1024;
/** How long the phone waits for the text: a cold model load and a long recording outlast a usual request. */
export const DICTATION_REQUEST_TIMEOUT_MS = 90_000;
/** The media type of a recording sent as a blob; the Mac answers it with the text. */
export const DICTATION_MEDIA_TYPE = 'audio/x-orbital-dictation+wav';

export type DictationSettings = {
  enabled: boolean;
  language: DictationLanguage;
  vocabulary: string;
  model: DictationModel;
  after: DictationAfter;
  endsWith: DictationEndsWith;
  pauseMs: number;
};

/**
 * Why the Mac did not transcribe, as its routes and the phone's blob answer
 * name it: `unavailable` (not a Mac that can, or closing), `off` (the Labs
 * switch), `not_ready` (the model not downloaded) — refusals that sending
 * again cannot mend as things stand — and `failed`, its transcriber's own
 * failure, which can be tried again.
 */
export const DICTATION_REFUSALS = ['unavailable', 'off', 'not_ready'] as const;
export type DictationRefusal = (typeof DICTATION_REFUSALS)[number];
export type DictationError = DictationRefusal | 'failed';

/** Why this machine cannot transcribe at all: not macOS, an Intel Mac, or a macOS older than whisper-server's 13.3. */
export type DictationUnavailableReason = 'not_macos' | 'not_apple_silicon' | 'macos_too_old';

/** The Mac's answer about its dictation. */
export type DictationStatus = {
  /** Whether this machine can transcribe at all. */
  available: boolean;
  /** Why not, when `available` is false; absent from a Mac from before it was named. */
  unavailableReason?: DictationUnavailableReason;
  enabled: boolean;
  /** On, and everything the chosen model needs is downloaded. */
  ready: boolean;
  model: DictationModel;
  /** The download of what the chosen model needs, counted in bytes. */
  assets: {
    state: 'missing' | 'downloading' | 'failed' | 'present' | 'outdated';
    received: number;
    total: number;
    error?: string;
  };
  /** Whether the transcriber's process is up. */
  running: boolean;
};

/** `raw` when it is one of `values`, else the default, their first. */
function oneOf<T extends string>(values: readonly [T, ...T[]], raw: string | undefined): T {
  return values.find((value) => value === raw) ?? values[0];
}

/** The nearest step of the pause's grid inside its range; the default for anything that is not a number. */
function readPauseMs(raw: string | undefined): number {
  const ms = raw?.trim() ? Number(raw) : Number.NaN;
  if (!Number.isFinite(ms)) return DICTATION_PAUSE_MS_DEFAULT;
  const steps = Math.round((ms - DICTATION_PAUSE_MS_MIN) / DICTATION_PAUSE_MS_STEP);
  const snapped = DICTATION_PAUSE_MS_MIN + steps * DICTATION_PAUSE_MS_STEP;
  return Math.min(DICTATION_PAUSE_MS_MAX, Math.max(DICTATION_PAUSE_MS_MIN, snapped));
}

/** The dictation settings read from stored strings; anything missing or unknown is the default. */
export function parseDictationSettings(raw: Record<string, string | undefined>): DictationSettings {
  return {
    enabled: raw[DICTATION_SETTING.enabled] === 'true',
    language: oneOf(LANGUAGES, raw[DICTATION_SETTING.language]),
    vocabulary: raw[DICTATION_SETTING.vocabulary] ?? DICTATION_DEFAULT_VOCABULARY,
    model: oneOf(MODELS, raw[DICTATION_SETTING.model]),
    after: oneOf(AFTER, raw[DICTATION_SETTING.after]),
    endsWith: oneOf(ENDS_WITH, raw[DICTATION_SETTING.endsWith]),
    pauseMs: readPauseMs(raw[DICTATION_SETTING.pauseMs]),
  };
}
