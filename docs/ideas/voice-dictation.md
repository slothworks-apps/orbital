---
id: voice-dictation
title: Dictate a message instead of typing it
status: active
type: idea
domain: composer
related:
  - feature-parity-with-the-claude-code-cli
  - 2026-09-20-composer-design
tags:
  - composer
  - labs
---
# Dictate a message instead of typing it

There are moments at the Mac when a hand is free for the mouse but typing is
not possible. A session waits for an answer, or is ready for the next step,
and the message has to wait until both hands are back. Speaking it would be
enough.

The CLI audit filed voice dictation under terminal ergonomics, "not worth
porting" ([[feature-parity-with-the-claude-code-cli]]). That holds for the
CLI's own `/voice`; it does not settle whether Orbital wants a mic of its own.

## What the speech looks like

Developers here speak Czech (or another language) with English words and
programming terms mixed in: "přidej do composeru useEffect, který…". That
mix is exactly what general-purpose dictation does worst.

What helps: the reader is Claude, not a person. A transcript does not have to
be perfect, only understandable; Claude repairs a misheard library name from
context. Exact identifiers — file names, function names — are the weak spot.

## Constraints already decided

- **Speech stays on the device.** Transcription runs on the Mac (or the
  phone). No cloud speech service, no API key.
- **The model is not in the DMG.** It is downloaded only when someone turns
  dictation on, so the app does not grow for everyone else.
- **The mouse is fine; typing is what is missing.** A click to start and stop
  is acceptable.

## What has to be tried before anything is specified

Each of these is decided by using it, not by argument. The spike build has
them as switches.

- **macOS's own dictation vs a local Whisper model.** System dictation
  already works in any text field (Edit → Start Dictation), costs nothing to
  build, and runs Czech on-device on Apple Silicon. Whether it copes with the
  language mix is the open question.
- **Insert vs send.** The text lands in the composer to be read first, or is
  sent as soon as it is transcribed. May end up a setting.
- **How a recording ends.** A second click, or a pause after speech.
- **Forced language vs auto-detect**, and whether a vocabulary prompt (names,
  commands, the English that is usually mixed in) improves the terms.
- **Model size**: a quantized large-v3-turbo (~570 MB) against the full one
  (~1.6 GB), for accuracy against download and memory.

## The phone

The phone turned out to be where dictation is wanted most: a session that is
waiting, opened from its notification or already open, and no keyboard worth
using — on a walk, now and then in a car.

**Recognition is not the problem there.** The dictation key on an Android
keyboard (tried on a Samsung) handled the Czech-and-English mix well enough.
What fails is the control: a small key above the system keyboard, hard to hit
and only there once the keyboard is open. iOS's system dictation is still to
be tried on the same speech.

The first thought was to call the platform's own recognizer (Android's
`SpeechRecognizer`, iOS's Speech framework); the trial below ruled that out
for iOS, and the phone sends its recording to the Mac instead. Either way,
what Orbital adds on the phone is the control:

- **A large dictation button on the session screen**, usable without opening
  the keyboard. Where it sits and how it looks is for Claude Design.
- **Record again in one touch**, when something interrupts: what was heard is
  thrown away and recording starts over.
- **Sending stays manual by default** — dictate, read, send — which is how the
  keyboard's dictation is used today. Sending on its own once speech ends
  (detected by a pause) would save a touch in a car, but sends
  whatever was misheard or interrupted; if it is ever tried, it needs a few
  seconds to cancel before the text goes, and it is an option, not the
  default.

A microphone permission is a change the over-the-air bundle cannot carry:
this is a native build through the stores. A trial build is a local APK
installed on the phone.

## What the trial showed

The same six sentences — Czech with English developer terms, file and
function names, commands and a version number — were read into three
recognizers.

- **iOS system dictation** (iPad): unusable. English terms turned into
  similar-sounding Czech words ("enhancement" → "amen v sobotu", "npm run
  typecheck" → "NM ran ti Czech"), and whole stretches dropped out.
- **Android system dictation** (Samsung keyboard): usable. Common terms
  survived; code names did not ("DetailPanel.tsx" → "detail peno.tsx"), nor
  did Czech verbs built on English stems ("rebasni" → "rybízni"), and one
  sentence was lost.
- **Whisper large-v3-turbo, quantized, on the Mac**: best by far. Nothing
  dropped, every sentence understandable. About three seconds after the
  recording ends.

**The vocabulary prompt matters.** With a list of the words that are
usually mixed in — including the Czech verb forms ("pushni, rebasni,
bumpni, mergni") and code names — Whisper got `DetailPanel.tsx`,
`useEffect`, `useState`, "bumpni" and "mergni" exactly right where it had
not before. A real feature should let the user keep such a list, and could
seed it from the project (file names, package names).

**Whisper invents text in trailing silence.** One recording ended with
"Titulky vytvořil JohnyX." ("Subtitles by …"), which nobody said — a
known artefact of subtitles in its training data. A real feature needs
voice-activity detection (whisper.cpp ships one) to cut silence before the
model sees it, and may filter the known phrases.

**Text while speaking** was expected but not missed much. Whisper can
transcribe in chunks while recording and do one exact pass at the end; the
phone's recognizers stream on their own. A possible improvement, not a
condition.

**What it means for the phone:** Android's own recognizer is good enough to
start with; iOS's is not. On iOS dictation needs Whisper — on the phone, or
the recording sent through the relay to the Mac's — or it is left out
there.

**Decided: the phone transcribes on the Mac.** The phone records and sends
the recording through the relay to the Mac's Whisper, on Android and iOS
alike. A phone does nothing without its Mac anyway — the sessions run there
— so this adds no dependency, and it gives both platforms the best quality
from the trial and one vocabulary shared with the Mac. The cost: the text
arrives after speaking ends rather than while speaking, and the recording
crosses the relay (encrypted, as every frame is). The phone still needs the
microphone permission, so the first version is a native build.

## Reading back, later

In a car, dictation alone is half of it: hearing what the session wants —
its question, a permission it asks for, a short note that it finished — would
be the other half. That is a separate idea, to be taken up after dictation;
whatever it reads must stay short, because a full answer with code and paths
is not something to listen to.

## The spike (Mac)

Waiting to be tried; the phone comes first. Built on a local branch, never pushed, as a separate app ("Orbital
Dictation", its own bundle id, port and data directory) so it runs beside
the installed Orbital:

- the server runs Homebrew's `whisper-server` (whisper.cpp, Metal) on demand —
  started on the mic press so the model loads while you speak, stopped after
  ten idle minutes — and downloads the ggml model into the data directory when
  dictation is turned on;
- the window records with Web Audio, resamples to 16 kHz mono WAV and posts
  it to the server;
- Settings → Labs → Dictation holds the variants above.

A real feature would need a whisper binary that does not come from Homebrew,
a design for the mic and its states from Claude Design, and a scope answer
(Labs is the likely tier).
