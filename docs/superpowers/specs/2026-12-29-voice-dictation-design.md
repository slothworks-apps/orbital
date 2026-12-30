---
id: 2026-12-29-voice-dictation-design
title: Voice dictation — speak a message into the composer, transcribed by Whisper on the Mac
type: spec
status: done
domain: composer
related:
  - voice-dictation
  - 2026-09-20-composer-design
  - why-orbital
  - a-phone-feature-waits-for-the-mac-that-serves-it
  - 2026-12-12-windows-and-linux-desktop-design
tags:
  - composer
  - labs
  - server
  - web
  - mobile
---
# Voice dictation

## Why

There are moments when typing is not possible but a hand is free: at the Mac
with the hands busy, or on the phone on a walk or in a car, where the
keyboard is the obstacle. A session is waiting and the answer would be one
spoken sentence.

The idea and its trial are in [[voice-dictation]]. What the trial settled:

- Developers here speak Czech with English terms, code names and Czech verbs
  built on English stems ("rebasni", "bumpni"). iOS system dictation made
  that unusable; Android's was usable but lost code names; **Whisper
  large-v3-turbo on the Mac was best by far**, and a vocabulary prompt fixed
  most of what remained.
- Whisper invents text in trailing silence ("Titulky vytvořil …").
- The phone's own keyboard dictation is a small key above the keyboard; the
  control, not only the recognition, is what fails there.

## Goals

- A mic button in the composer, on the Mac and on the phone: tap to record,
  tap to stop, the text lands in the composer.
- Recording again in one touch when something interrupts.
- Transcription on the user's own Mac, by whisper.cpp; speech never leaves
  their devices except as an encrypted relay frame from phone to Mac.
- The model is downloaded only when dictation is turned on.
- One vocabulary, kept by the user, used for every recording from every
  device.

## Non-goals

- Reading answers aloud. A separate idea, after this one.
- Dictating straight from a notification (a "Dictate a reply" action). A
  later idea.
- Text appearing while speaking. The text arrives after the recording ends;
  streaming is a later improvement, not part of this.
- Voice commands ("send", "stop the session"). Speech becomes text, nothing
  else.
- Dictation on the Windows and Linux desktop in the first version (§ Platforms).
- Choosing among many models. Two are offered, as in the trial.

## Anti-goals

- **Never send what was not read**, by default. Sending on its own is an
  option a user turns on, never what an update does.
- **No cloud speech service, no API key.** If on-device transcription cannot
  be had, the feature is not there.
- **No always-listening.** The microphone is open only between the user's
  start and stop, and something on screen says so the whole time.
- **No growth of the DMG for everyone.** Neither the model nor anything
  sizeable rides in the app for users who never turn dictation on.

## Behaviour

### Turning it on

Settings → Labs → **Dictation**, off by default. Turning it on starts the
download and shows its progress in the row and, with a bar, in Settings →
Dictation: the model, the VAD model and the
transcriber as one size and one progress bar, the size stated before the
download in the row's description. The download can be cancelled, and
the model deleted again in that section; turning dictation off, on any
device of the group, cancels a download under way but does not delete the
model (it says so), deleting is its own action.

While the model is not there, the mic is shown inert, and the hint line
says there is no speech model on this Mac, with a link to Settings → Dictation (83c). A
failed download says why and offers to try again.

### Recording

1. A tap on the mic starts recording. The well shows that it listens (the
   state's look is Claude Design's) for as long as the microphone is open.
2. A second tap stops it. That is the default; **ending on a pause** after
   speech is a setting (§ Settings).
3. While the recording is transcribed, the mic shows that, and the composer
   stays usable: typing is not blocked.
4. The text is **inserted into the composer**: at the caret when the field
   has one (it was focused when the mic was pressed), otherwise at the end
   of what is already there; separated from the text around it by a space.
   Typed and dictated text can alternate as often as the user likes. Sending it is the user's own ⏎ or Send. With
   **send when done** on (§ Settings), the text is sent instead, after a short
   window in which it can be cancelled; cancelled, it stays in the composer.
5. **Record again**: while recording, one control throws away what was heard
   and starts over without closing the microphone; after the text was
   inserted, the same control removes the text that dictation inserted (only
   that text) and starts a new recording.
6. Nothing heard (no speech detected) inserts nothing and says so briefly in
   the hint line.

A recording has a maximum length (`MAX_RECORDING_MS`); reaching it ends the
recording as a tap would.

The mic is in the composer of the detail panel and of a session window, and
in the New Session dialog's First prompt (83j).

### Errors

Every failure leaves the composer as it was and says what happened in the
composer's hint line, in the existing refusal voice: the microphone refused
(with where to allow it), the model missing, the transcriber failed to start,
the Mac not reachable (phone). Nothing is retried on its own.

## Transcription on the Mac

- **The binary.** The server runs whisper.cpp's `whisper-server`, which
  Orbital provides itself: built from a pinned whisper.cpp release for macOS
  arm64 with Metal, and fetched the same way as the model, when dictation is
  turned on, into the data directory, with its checksum verified. Homebrew is
  not involved, and nothing is added to the DMG. whisper.cpp publishes no
  macOS program, so a CI job builds it from the pinned release and uploads
  it to Orbital's download bucket; the server fetches it from there and verifies its SHA-256 before it ever runs it. Whether a fetched,
  ad-hoc-signed binary can be spawned by the hardened app is verified once on
  a signed build before anything else is built on it.
- **The model.** ggml `large-v3-turbo`, quantized (`q5_0`, default) or full,
  downloaded from a fixed URL with a known checksum into
  `<dataDir>/dictation/`. A partial file never counts as downloaded.
- **Lifecycle.** The process starts on the mic press, so the model loads
  while the user speaks, and stops after `IDLE_STOP_MS` without a recording.
  One process for the whole server; it is stopped when the server stops.
  It listens on `127.0.0.1` only, on a free port.
- **Silence.** whisper.cpp's voice-activity detection (its VAD model, fetched
  with the model) cuts silence before transcription. A short list of known
  hallucinated phrases ("Titulky vytvořil …", "Děkuji za pozornost", and the
  English, German, French and Spanish subtitle credits) is dropped when it is
  the whole of a trailing segment.
- **Language.** Auto by default (the maintainer's decision: the feature is
  for anyone, not only Czech speakers); Czech and English are settings.
- **Vocabulary.** The user's list is passed as Whisper's initial prompt. It
  starts empty: which words matter differs per person, so everyone writes
  their own (the trial's Czech verb forms, say). The empty
  field shows common developer terms as an example, which are never sent.
  Growing it from the project (file and package names) is left for later.

## Settings

In their own section, Settings → Dictation, listed once dictation is on (the
Labs row holds the switch, the download's state and a link there; see
[[settings-sections-split-by-kind]]). The Labs switch is a
**shared setting** like every other Labs switch (`SHARED_SETTING_KEYS`), so
the phone and every Mac of the group follow it; so are language and
vocabulary. The model choice is **this Mac's**, as are After speaking, Ends
with and the pause length (83g). **The downloaded model is each Mac's own**: turning
dictation on downloads it on the Mac where it was turned on; another Mac of
the group shows the switch on and offers "Download the model" in that section,
and never starts a download by itself. How a recording ends, what happens
after it and the vibration are **per device**: the phone keeps its own copy,
in its own settings screen.

| setting | values | default |
|---|---|---|
| Dictation | on / off | off |
| Model | quantized / full | quantized |
| Language | Auto / Czech / English | Auto |
| After speaking | into the composer / send when done | into the composer |
| Ends with | a tap / a pause | a tap |
| Pause length | `DICTATION_PAUSE_MS_MIN`…`DICTATION_PAUSE_MS_MAX` | `DICTATION_PAUSE_MS_DEFAULT` |
| Vocabulary | free text | empty |

## Server API

- `GET /api/dictation` — whether it is available here (macOS only), on, which
  models are downloaded, a download's progress, whether the transcriber runs.
  "Ready" (on, model and VAD present) is what the phone reads. When it is not
  available, an optional `unavailableReason` says why (`not_macos`,
  `not_apple_silicon`, `macos_too_old`); an older Mac sends none, and a
  reader that finds none says only that dictation needs a Mac.
- `POST /api/dictation/models/:model` / `DELETE …` — download, cancel or
  delete.
- `POST /api/dictation/warm` — starts the transcriber for the chosen model.
- `POST /api/dictation/transcribe` — multipart 16 kHz mono WAV, at most
  `DICTATION_PUT_MAX_BYTES`; answers `{ text }`. Language and vocabulary are read
  from the settings on the server, not from the request.

All behind the API token, like every route.

## Phone

**Built for the phone too.** The phone records, sends the recording to the
Mac, and gets the text back; it never runs a model.

- Recording uses the WebView's `getUserMedia`. It needs the microphone
  permission: `RECORD_AUDIO` in the Android manifest, `NSMicrophoneUsageDescription`
  in `Info.plist`, and the WebView's permission request granted by the shell.
  That is a **native build** (a new `versionName`), and the app version with it.
- The recording travels as a `blob_put` with its own audio media type
  (`DICTATION_MEDIA_TYPE`, beside `TRANSCRIPT_MEDIA_TYPE`), to **the Mac that
  runs the session**. That Mac transcribes it and answers `blob_put_done` with
  an optional `text` field added to the schema in `shared/` (an older peer's
  zod drops it). What this changes in the code *(builder's notes from the
  check)*:
  - the audio branch is explicit in `ServingHalf` and checks the `sessions`
    grant itself, since `blob_put` does not pass the allowlist; an unknown
    type still falls through to the image store's `not_image`, which is what
    an older Mac answers;
  - audio has its own cap, `DICTATION_PUT_MAX_BYTES`, not the 5 MB
    `BLOB_PUT_MAX_BYTES` (a 16 kHz mono WAV is about 32 KB/s);
  - transcription is async, so the branch answers after `onChunk` returns and
    drops its answer if the channel was reset meanwhile; the phone waits
    `DICTATION_REQUEST_TIMEOUT_MS` for it (a cold model load plus a long clip
    can exceed the default 20 s), as `FORK_REQUEST_TIMEOUT_MS` does for a fork;
  - the phone's `putBlob` returns the text, not only a ref.
  `GET /api/dictation` and `POST /api/dictation/warm` are added to the
  allowlist in the `sessions` group; downloading and deleting the model stay
  on the Mac.
- Gated in `MAC_FEATURES` (`dictation`): against an older Mac, or with the
  Labs switch off, the mic is not shown. With the switch on but the
  session's Mac not ready (its model not downloaded, or it is not a Mac), the
  mic is shown inactive and a tap says why ("Download the model on <device>",
  "Dictation needs a Mac", or for an Intel Mac or one before macOS 13.3,
  that it needs Apple silicon and macOS 13.3 or later). The OS of the
  machine is named only when the phone's device list knows it. A model on
  another Mac of the group does not count.
- **Leaving the app while recording** (screen locked, another app): the
  recording ends as a tap would, and what was heard is transcribed and
  inserted. Nothing is lost; the WebView cannot keep the microphone in the
  background anyway.
- **A recording that cannot be sent** (the relay or the Mac unreachable):
  it stays on the phone with "Try again" and "Discard" until the user picks
  one. It is never sent on its own later. Only the last unsent recording of
  a session is kept.
- **Vibration**: a short tap of the haptic engine when recording starts and
  when it ends, so it can be used without looking. On by default, a phone
  setting can turn it off. The only vibration in Orbital; it is the user's
  own action that triggers it, never a session.
- The phone's settings screen gets a Dictation group (after speaking, ends
  with, pause length, vibration) while the Labs switch is on.
- The mic on the phone is large and reachable with a thumb without opening the
  keyboard; record again and send are equally large. Their placement and look
  are Claude Design's.

### Phone, as built

- The phone's composer runs the desktop's dictation (`panels/dictation/useDictationCore`) with
  its own transport (`putDictation` to the session's member, `?machine=` for the status and
  warm routes), its own keeper and its own settings (`mobile/dictation`).
- One unsent recording in all (`keptRecording`): while it waits, the mic rests in every
  session, and a tap elsewhere says where it waits, so a second failure never replaces it.
  New session's First prompt has no session to keep one for: its failed recording waits in
  memory, with Try again on the line above the field.
- A refusal that sending again cannot mend (no `sessions` grant, too large, a Mac that does
  not transcribe) keeps nothing and says so above the field.
- A bundle that runs ahead of its shell offers no mic: the microphone permission came in the
  same native build as the haptics plugin, so the phone asks for that plugin.
- The keyboard is taken to be up while the composer's field has focus.

## The Mac's microphone permission

The shipped app gains `com.apple.security.device.audio-input` and
`NSMicrophoneUsageDescription`, as the spike has them. *(Builder's call.)*
Nobody who leaves dictation off sees anything: macOS asks only when the mic is
first used.

## Platforms

macOS only in the first version, as decided. On Windows and Linux the Labs
row says dictation is for the Mac for now, and `GET /api/dictation` reports it
unavailable, so the phone does not offer it against such a server either. On
an Intel Mac or a macOS before 13.3 (whisper-server's deployment target) the
row says it needs Apple silicon and macOS 13.3 or later. An
`idea` records bringing whisper.cpp to Linux and WSL.

## Scope

- **Who it is for:** anyone who wants to answer a session without typing —
  busy hands at the Mac, the phone on the move — and most of all those whose
  speech mixes languages, where system dictation fails.
- **Where it lives:** Labs, off. Its reception is not known.
- **What an existing user notices after updating:** a new Dictation row in
  Labs. Nothing else, until they turn it on.
- **What can be set:** § Settings.

## Design

Drawn in `Feature - Voice dictation` (canvas artifact), artboards 83a–83j;
83h holds every duration and easing. Where the canvas and this spec differ,
the canvas wins on look and motion and these points of behaviour are taken
from it:

- The lit mic reads **Done**, not Stop (a working session already has Stop
  beside it); Esc also ends the recording, a second Esc is the panel's.
- The listening line never grows the desktop field (83b-1): it takes the
  room left under the text, and once the text fills every row it runs
  centred behind the words, dimmed (`--dictation-behind`). Only the phone's
  field grows by the line's height while dictating (83c-2, 83j).
- Sending while listening or transcribing sends what is written; the
  dictated text then arrives in the empty composer.
- After insertion the plain mic **adds** another dictation; Record again
  **replaces** the last one, and goes once the text is edited or sent.
- Model choice, After speaking, Ends with and the pause length are **this
  Mac's**; the switch, Language and Vocabulary are shared (83g). Phones keep
  their own After speaking, Ends with, pause length and vibration (83f).
- On the phone the mic takes Send's place (64 px, 52 px with the keyboard up);
  with a draft, the row is mic + a wide Send. Tap and tap, never hold (83d).
- One unsent recording is kept on the phone, through app restarts; Try again
  transcribes it into the field and never sends it, even with send when done
  on. A failed transcription keeps it the same way. An incoming call ends the
  recording like leaving the app (83e).
- A composer that moves to another session or directory while a take listens,
  is transcribed or waits for Try again lets that take go, and says so in the
  hint line for a moment ("switched away, the dictation was discarded"). Not
  drawn on the canvas; the phone's kept recording is not lost by a move and
  says nothing. Keeping the desktop's failed take per session, to offer it
  again on return, was the larger change and was left out.
- With the switch on, a phone shows a grey mic that explains itself wherever
  the session's Mac is not ready (83e).
- The mic is also in New session's First prompt field (83j), with the same
  states, on the desktop and the phone; there dictation never launches, whatever
  Send when done says.

The addendum settled what was still open: inserting at the caret (83c-2 —
the text lands where the caret was when the mic was pressed, after the word
when the caret is inside one, after a selection without replacing it, after
the draft when the field was never focused), the light themes Infrared and
Solar (83i), and the narrow panel's states.

What the brief asked Claude Design for:

- the mic in the desktop composer's hint row: idle, listening (with the
  level), transcribing, the record-again control, the cancel window of send
  when done;
- the same on the phone's session screen, sized for a thumb;
- the Labs rows: download progress, failed download, delete.

Constraints for the design: calm (`why-orbital.md` → Calm) — listening is
shown steadily, not by blinking; the microphone's being open is always
visible; nothing new outside the composer.

## Tests

- The routes: model id validation, size limit, transcribe without a model,
  token required.
- The download: a partial file never counts, a checksum mismatch is rejected,
  cancel removes the part.
- The hallucination filter and the WAV encoding (pure functions).
- The allowlist: the two new routes in, the model routes out.
- The `MAC_FEATURES` gate.

## Left to the builder

- Which whisper.cpp release is pinned: the first whose `whisper-server` has
  `--vad`. Built static (no dylibs, Metal library embedded). SHA-256 of every
  fetched file hard-coded beside its URL.
- `IDLE_STOP_MS`, `MAX_RECORDING_MS`, `DICTATION_PUT_MAX_BYTES` and the pause
  length's range.
- The exact phrases of the hallucination filter: matched after normalizing
  case and punctuation, on whisper-server's `verbose_json` segments.
- Record again after insertion removes the inserted range only while the
  composer text there is unchanged; edited, it removes nothing.
- The send-when-done cancel window: about 3 s, in the hint line.
- Recording in an AudioWorklet rather than the spike's ScriptProcessor.
- Whether the phone encodes to WAV itself or sends what `MediaRecorder`
  gives and the Mac converts it (whisper-server's `--convert` needs ffmpeg,
  which is not guaranteed on a Mac — so WAV on the phone is the safe
  default).
