---
id: 2026-12-29-voice-dictation
title: Voice dictation — implementation plan
type: plan
status: active
domain: composer
related:
  - 2026-12-29-voice-dictation-design
  - voice-dictation
tags:
  - composer
  - server
  - web
  - mobile
---
# Voice dictation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A mic in the desktop and phone composers whose speech is transcribed by whisper.cpp on the user's Mac and inserted into the composer.

**Architecture:** The server fetches a pinned `whisper-server` binary (built by Orbital's CI), the ggml model and the Silero VAD model on demand, runs the binary as a child on `127.0.0.1`, and exposes `/api/dictation/*`. The web records 16 kHz mono WAV in an AudioWorklet and posts it; the phone sends the same WAV as a `blob_put` of `DICTATION_MEDIA_TYPE` over the relay to the session's Mac, which answers `blob_put_done` with `text`.

**Tech Stack:** Fastify, Node child_process, zod (shared), React + Tiptap composer, Web Audio AudioWorklet, Capacitor 8 (`@capacitor/haptics` new, `@capacitor/preferences`, `@capacitor/filesystem`), GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-29-voice-dictation-design.md`. Design: canvas artifact `Feature - Voice dictation.dc.html`, artboards 83a–83h (83h = every duration and easing). Read both.

## Global Constraints

- Work on a new branch `feature/voice-dictation` from a freshly fetched `origin/main`. The branch `spike/voice-dictation` (commit `134e3d34`) is reference only — copy ideas, not files; none of its `SPIKE` files, `electron-builder.spike.yml`, `entitlements.spike.plist`, the `dist:spike` script or the port/data-dir override in `desktop/src/main.ts` may land.
- macOS arm64 only. On Windows/Linux `GET /api/dictation` reports `available: false`; nothing tries to spawn anything there.
- No cloud speech service, no Homebrew, nothing new inside the DMG except the microphone entitlement and `NSMicrophoneUsageDescription`.
- Labs, off by default. Switch off ⇒ composer and phone exactly as today.
- Never send without the user's Send, except Send when done after its cancel window; never after a failure, Try again, or leaving the app.
- Shared settings: `dictation_enabled`, `dictation_language` (`cs`|`auto`|`en`, default `cs`), `dictation_vocabulary`. Per device (`PER_DEVICE_SETTING_KEYS`): `dictation_model` (`large-v3-turbo-q5_0`|`large-v3-turbo`, default q5_0), `dictation_after` (`insert`|`send`, default `insert`), `dictation_ends_with` (`tap`|`pause`, default `tap`), `dictation_pause_ms` (1000–4000 step 500, default 1500).
- Values from 83h: level gate −50 dBFS, cap −12 dBFS, attack 90 ms, release 320 ms, swing ≤ 46 % of the line's box; buttons unfold 260 ms, phone field 280 ms, idle→listening 180 ms, cross-fades 160 ms, all `cubic-bezier(.2,.8,.2,1)` unless 83h says `ease`; inserted tint .16 accent, hold 1.2 s, fade 900 ms; send-when-done window 3 s. Reduced motion as 83h's last column.
- Constants (in `shared/src/dictation.ts`): `IDLE_STOP_MS = 10 * 60_000`, `MAX_RECORDING_MS = 5 * 60_000`, `DICTATION_PUT_MAX_BYTES = 12 * 1024 * 1024`, `DICTATION_REQUEST_TIMEOUT_MS = 90_000`, `DICTATION_MEDIA_TYPE = 'audio/x-orbital-dictation+wav'`.
- Comments name constants, never restate their values. Colours are tokens (`web/CLAUDE.md`); no red anywhere in this feature.
- Commit messages carry no attribution of any kind. Never `--no-verify`.
- UI tasks (8–10) wait for the Claude Design addendum (caret insertion, light scheme, narrow-panel minimum). Tasks 1–7 do not.

## Review Focus

1. A Mac that fetched the binary but is then updated to a pinned release with a new SHA: the old binary must not be run — the status reports "update needed" and Download fetches the new one. (Task 3)
2. A download interrupted by quitting Orbital leaves `.part` files: on the next start they never count as downloaded and are removed. (Task 3)
3. Two recordings in quick succession while the model is still loading: both wait on the same start, one process only. (Task 4)
4. A phone answer arriving after the channel was reset (reconnect during a 30 s transcription): it is dropped, and the phone's kept recording still offers Try again. (Task 6)
5. A recording that is all silence or under the gate: nothing inserted, "Nothing heard" in the hint, no request sent. (Task 7)

---

### Task 1: Shared contract — settings, constants, the audio blob

**Files:**
- Create: `shared/src/dictation.ts`
- Modify: `shared/src/sharedSettings.ts` (add the three shared keys to `SHARED_SETTING_KEYS` with a `// Labs (spec 2026-12-29-voice-dictation-design).` comment, the four per-device keys to `PER_DEVICE_SETTING_KEYS`)
- Modify: `shared/src/remote/messages.ts` (`blob_put_done` gains `text: z.string().optional()`)
- Test: `shared/test/dictation.test.ts` (or the workspace's existing test dir)

**Interfaces:**
- Produces: `DICTATION_*` constants above; `type DictationModel = 'large-v3-turbo-q5_0' | 'large-v3-turbo'`; `DICTATION_SETTING = { enabled, language, vocabulary, model, after, endsWith, pauseMs }` (key names); `parseDictationSettings(raw: Record<string, string | undefined>): DictationSettings` returning typed values with the defaults above and clamping `pauseMs` to the 1000–4000 / 500 grid; `type DictationStatus = { available: boolean; enabled: boolean; ready: boolean; model: DictationModel; assets: { state: 'missing' | 'downloading' | 'failed' | 'present' | 'outdated'; received: number; total: number; error?: string }; running: boolean }`.

- [ ] Step 1: Tests — `parseDictationSettings({})` gives the defaults; `pauseMs: '1700'` → 1500, `'9000'` → 4000, `'abc'` → 1500; an unknown model or language falls back to default; every new key is classified exactly once (the existing shared-settings classification test must still pass).
- [ ] Step 2: Run `npm test -w shared` — FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: `npm test -w shared && npm run typecheck -w shared` — PASS.
- [ ] Step 5: Commit `Dictation: shared settings, limits and the audio blob's text answer`.

### Task 2: whisper-server built by CI, pinned in the server

**Files:**
- Create: `.github/workflows/whisper-server.yml` (manual `workflow_dispatch` with input `whisper_cpp_tag`; `macos-14` runner; cmake build with `-DBUILD_SHARED_LIBS=OFF -DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON -DWHISPER_BUILD_SERVER=ON`; `strip`; `codesign -s -` (ad hoc); upload `whisper-server-<tag>-darwin-arm64` plus its `.sha256` to a GitHub release `whisper-server-<tag>` of `slothworks-apps/orbital`)
- Create: `server/src/dictation/assets.ts`
- Create: `docs/decisions/dictation-fetches-its-transcriber.md` (ADR: fetched from Orbital's own release rather than bundled or Homebrew; why)

**Interfaces:**
- Produces: `type DictationAsset = { name: string; url: string; sha256: string; bytes: number; executable?: true }`; `TRANSCRIBER: DictationAsset`; `VAD_MODEL: DictationAsset` (`ggml-silero-v5.1.2.bin` from `ggml-org/whisper-vad`); `MODELS: Record<DictationModel, DictationAsset>` (`ggml-large-v3-turbo-q5_0.bin`, `ggml-large-v3-turbo.bin` from `ggerganov/whisper.cpp`); `assetsFor(model): DictationAsset[]`.

- [ ] Step 1: Pin the first whisper.cpp release whose `whisper-server --help` lists `--vad` and `--vad-model`. Run the workflow; record the asset's URL, SHA-256 and byte size in `assets.ts`. Compute the model and VAD hashes by downloading them once (`shasum -a 256`).
- [ ] Step 2: **Gate for the whole plan.** In a signed build of the current `main` (`npm run desktop:build:self`), have the server `spawn` the fetched binary from `<dataDir>/dictation/` and `curl /health`. If macOS refuses it (Gatekeeper, hardened runtime, library validation), stop and report to the maintainer — the fallback is bundling it in the DMG, which needs a new decision.
- [ ] Step 3: Write the ADR, `atlas validate` (`bunx @slothworks/atlas validate`).
- [ ] Step 4: Commit `Dictation: CI builds whisper-server; the server pins it`.

### Task 3: Downloads with checksums

**Files:**
- Create: `server/src/dictation/download.ts`
- Test: `server/test/dictationDownload.test.ts`

**Interfaces:**
- Consumes: `DictationAsset`, `assetsFor` (Task 2).
- Produces: `class AssetStore { constructor(dir: string, fetchImpl?: typeof fetch); state(model): DictationStatus['assets']; start(model): void; cancel(): void; remove(model): void; path(asset): string }`. Writes `<name>.part`, verifies SHA-256 while streaming, renames on match, `chmod 0o755` for `executable`. On construction deletes stray `.part` files. A present file whose hash in a sidecar `<name>.sha256` differs from the pinned one is `outdated`. `remove(model)` deletes the model only (the transcriber and VAD stay, they are shared by both models).

- [ ] Step 1: Tests with a fake `fetch` serving fixed bytes: a full good download becomes `present`; a byte flipped ⇒ `failed`, error `checksum`, no file left; cancel mid-stream ⇒ `missing`, no `.part`; a stray `.part` at construction is removed and not `present`; a sidecar with an old hash ⇒ `outdated`; progress `received/total` sums all assets of the model.
- [ ] Step 2: `npm test -w server -- dictationDownload` — FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: PASS. Commit `Dictation: download the transcriber and models, verified`.

### Task 4: The transcriber process and the silence filter

**Files:**
- Create: `server/src/dictation/engine.ts` (replaces the spike's)
- Create: `server/src/dictation/hallucinations.ts`
- Test: `server/test/dictationEngine.test.ts`, `server/test/dictationHallucinations.test.ts`

**Interfaces:**
- Consumes: `AssetStore.path` (Task 3), `IDLE_STOP_MS`.
- Produces: `class DictationEngine { constructor(store: AssetStore, spawnImpl?); warm(model): void; transcribe(model, wav: Buffer, opts: { language: string; prompt: string }): Promise<string>; running(): boolean; stop(): void }` and `dropHallucinations(segments: { text: string }[]): string`.
- Process: `whisper-server --host 127.0.0.1 --port <free> -m <model> --vad --vad-model <vad> -l <language>`; request `response_format=verbose_json`, `temperature=0`, `prompt`. One in-flight start shared by concurrent callers. Stop on `IDLE_STOP_MS`, on server close, and when the model changes.

- [ ] Step 1: Hallucination tests — `[{text:' Titulky vytvořil JohnyX.'}]` → `''`; the same phrase as the last of three segments → the first two joined; inside a sentence → kept; case and punctuation ignored ("titulky vytvoril johnyx" counts). Seed list: "Titulky vytvořil …", "Děkuji za pozornost", "Thank you for watching", "Subtitles by …".
- [ ] Step 2: Engine tests with a fake spawn + fake HTTP: two `transcribe` calls during start ⇒ one spawn; idle timer stops the process (fake timers); a different model stops and respawns; process exit during start rejects both callers.
- [ ] Step 3: FAIL → implement → `npm test -w server -- dictation` PASS.
- [ ] Step 4: Commit `Dictation: run whisper-server on demand, drop its invented endings`.

### Task 5: Routes, availability, allowlist

**Files:**
- Create: `server/src/dictation/routes.ts` (replaces the spike's)
- Modify: `server/src/index.ts` (construct `AssetStore` on `<dataDir>/dictation`, `DictationEngine`, register routes, stop on `onClose`)
- Modify: `server/src/remote/allowlist.ts` (`['GET','/api/dictation','sessions']`, `['POST','/api/dictation/warm','sessions']`, each with a spec comment)
- Test: `server/test/dictationRoutes.test.ts`, the existing allowlist test

**Interfaces:**
- Consumes: Tasks 1, 3, 4; `ctx.settings.get(key)` as `harness_enabled` is read today.
- Produces: `GET /api/dictation → DictationStatus`; `POST /api/dictation/download` (current model), `DELETE /api/dictation/download` (cancel), `DELETE /api/dictation/model` (delete current model); `POST /api/dictation/warm`; `POST /api/dictation/transcribe` (multipart WAV ≤ `DICTATION_PUT_MAX_BYTES`) `→ { text }`. Language and vocabulary from settings. `available` is `process.platform === 'darwin' && process.arch === 'arm64'`; every other route answers 409 `unavailable` when it is false, 409 `off` when the switch is off, 409 `not_ready` without assets.
- Exports for Task 6: `transcribeForMember(wav: Buffer): Promise<{ text: string } | { error: 'off' | 'not_ready' | 'unavailable' | 'failed' }>`.

- [ ] Step 1: Tests — token required on every route; 409 `off`/`not_ready`/`unavailable`; 413 over the cap; empty file 400; transcribe passes language and vocabulary from settings to a fake engine; allowlist contains the two routes and not download/model/transcribe.
- [ ] Step 2: FAIL → implement → PASS (`npm test -w server`).
- [ ] Step 3: Delete the spike's leftovers if any came over. Commit `Dictation: the server routes, Mac-only`.

### Task 6: The phone's recording over the relay

**Files:**
- Modify: `server/src/remote/servingHalf.ts` (an explicit `DICTATION_MEDIA_TYPE` branch in `blob_put` with its own cap; the `sessions` grant checked there; after the last chunk, `transcribeForMember` asynchronously, answer `blob_put_done` with `text` or `error`; drop the answer when the reconnect counter changed meanwhile)
- Modify: `shared/src/remote/channel.ts` (`putBlob` returns `text` when present; a `putDictation(wav: Uint8Array): Promise<{ text: string } | { error: string }>` that uses `DICTATION_REQUEST_TIMEOUT_MS` for the final answer, as the fork does)
- Test: `server/test/servingHalf*.test.ts` (existing file), `shared/test/channel*.test.ts`

- [ ] Step 1: Tests — without the `sessions` grant ⇒ `blob_put_done` error `forbidden`; over `DICTATION_PUT_MAX_BYTES` ⇒ `too_large`; a good put ⇒ `text`; a reset during transcription ⇒ no answer sent; an older peer's schema (no `text`) still parses; an unknown media type still ends at `not_image`.
- [ ] Step 2: FAIL → implement → PASS (`npm test -w shared && npm test -w server`).
- [ ] Step 3: Commit `Dictation: phones send their recording to the session's Mac`.

### Task 7: Recording in the window

**Files:**
- Create: `web/src/lib/dictation/recorder.ts`, `web/src/lib/dictation/level.ts`, `web/src/lib/dictation/wav.ts`
- Test: `web/src/test/dictationLevel.test.ts`, `web/src/test/dictationWav.test.ts`

**Interfaces:**
- Produces: `startRecording({ endOnPauseMs: number | null, onEnd: (reason: 'pause' | 'max') => void }): Promise<Recording>` with `Recording = { level(): number /* 0..1, smoothed */; stop(): Promise<Blob | null /* null = nothing heard */>; restart(): void /* Record again: drop audio, keep mic */; cancel(): void; elapsedMs(): number }`; `levelFromRms(rmsDb, prev, dtMs): number` implementing gate/cap/attack/release from Global Constraints; `encodeWav(samples: Float32Array, rate: 16000): Blob`. AudioWorklet loaded from an inline Blob-URL module. A pause counts only after speech has been heard.

- [ ] Step 1: Tests — `levelFromRms` below −50 dBFS → 0 and stays 0; at −12 dBFS → 1, above → 1; rising takes ~90 ms to 63 %, falling ~320 ms; `encodeWav` header fields (RIFF size, 16000 Hz, mono, 16-bit) and clipping of ±1.2.
- [ ] Step 2: FAIL → implement → PASS (`npm run test:run -w web -- dictation`).
- [ ] Step 3: Commit `Dictation: record in the window, a smoothed level, WAV`.

### Task 8: Desktop composer and Labs (waits for the design addendum)

**Files:**
- Create: `web/src/panels/dictation/DictationControl.tsx` (mic chip, Done, Record again, Cancel; states idle/listening/transcribing/inserted/send-window/refusal per 83a–83c)
- Create: `web/src/panels/dictation/LevelLine.tsx` (83b-1: the line across the field)
- Create: `web/src/panels/dictation/DictationLabs.tsx` (83g)
- Create: `web/src/lib/dictation/insert.ts` (pure: `insertDictated(doc, at: number | null, text) → { doc, range }` with the space rules; `removeDictated(doc, range) → doc | null` (null when the range's text changed))
- Create: `web/src/lib/dictation/api.ts` (thin fetchers for Task 5's routes)
- Modify: `web/src/panels/Composer.tsx` (a `dictation` slot: the level line over the well, the inserted-range tint; caret at mic press is remembered), `web/src/panels/DetailPanel.tsx` and the session window's composer mount, `web/src/panels/Settings.tsx` (Labs row; `SECTION_KEYS.labs`), `desktop/electron-builder.yml` (`com.apple.security.device.audio-input` in the mac entitlements, `NSMicrophoneUsageDescription`), `desktop/src/main.ts` only if Electron's permission handling needs it
- Test: `web/src/test/dictationInsert.test.ts`, a state-transition test for the control's reducer

- [ ] Step 1: Insert tests — caret in middle adds spaces on both sides only where missing; `at: null` appends after the draft; `removeDictated` returns null after an edit inside the range; a second dictation after the first appends (mic adds), Record again replaces only the last range.
- [ ] Step 2: Reducer tests — listening → send while listening sends typed text and the dictated text later lands in the empty composer; send-when-done window cancels into the composer; Esc ends listening, a second Esc is not consumed; nothing heard → hint, no insert.
- [ ] Step 3: FAIL → implement against 83a–83c and 83g, values from 83h → PASS (`npm run test:run -w web`, `npm run typecheck -w web`).
- [ ] Step 4: Fidelity pass in the built app against the canvas (Deep Field, Desk, light scheme from the addendum; narrow panel). Main session does this, not a subagent.
- [ ] Step 5: Commit `Dictation: the mic in the composer, Settings → Labs`.

### Task 9: Phone (waits for the design addendum)

**Files:**
- Create: `web/src/mobile/dictation/PhoneDictation.tsx` (83d/83e: mic in Send's place, 64/52 px, Record again + Send equal width, grey mic with reason, the kept-recording card)
- Create: `web/src/mobile/dictation/keptRecording.ts` (one WAV kept through restarts via `@capacitor/filesystem` + `@capacitor/preferences`; `keep(sessionId, wav)`, `take()`, `discard()`)
- Create: `web/src/mobile/dictation/haptics.ts` (`@capacitor/haptics` impact light on start and end; respects the phone setting)
- Modify: `web/src/mobile/screens/SessionComposer.tsx`, `web/src/mobile/screens/SettingsScreen.tsx` (83f group, per-phone values in Preferences), `web/src/mobile/version.ts` (`MAC_FEATURES.dictation` = the desktop release that ships Tasks 5–6), `mobile/package.json` (+`@capacitor/haptics`), `mobile/android/app/src/main/AndroidManifest.xml` (`RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`), `mobile/ios/App/App/Info.plist` (`NSMicrophoneUsageDescription`)
- Test: `web/src/test/mobileDictation*.test.ts` — the gate and the kept-recording lifecycle

- [ ] Step 1: Tests — older Mac or switch off ⇒ no mic; switch on + session's Mac `ready: false` ⇒ grey mic with "Download the model on <device>" / "Dictation needs a Mac"; leaving the app while listening ends and transcribes; a send failure keeps the recording (survives a reload of `keptRecording`); Try again inserts and never sends even with Send when done; Discard removes the file.
- [ ] Step 2: FAIL → implement → PASS; `npx cap sync`; build the debug APK and run on the device (`android-toolchain-on-this-mac`).
- [ ] Step 3: Commit `Dictation on the phone: a large mic, the recording kept when it can't be sent`.

### Task 10: Ship it

**Files:** `desktop/CHANGELOG.md`, `mobile/CHANGELOG.md`, `docs/ideas/dictation-on-windows-and-linux.md` (idea), `docs/ideas/voice-dictation.md` (status `done`, points to the spec), the spec (status `in-force` when merged)

- [ ] Step 1: Changelog lines under `## [Unreleased]` — desktop: dictation in Labs, transcribed on the Mac; mobile: dictate into a session with a large mic.
- [ ] Step 2: Write the Windows/Linux idea; `bunx @slothworks/atlas validate`.
- [ ] Step 3: Ask the maintainer about version bumps (desktop minor; phone app minor and native `versionName` minor for the new plugin and permissions), `node scripts/check-versions.mjs`.
- [ ] Step 4: Rebase on `origin/main`, push, PR with the template's sections and labels `desktop`, `mobile`, `ui`, `ci`, `enhancement`; say in the PR what was not run on Windows/Linux. Then `/orbital-code-review`.
