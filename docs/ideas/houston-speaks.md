---
id: houston-speaks
title: Houston answers aloud
type: idea
status: backlog
domain: control
related:
  - 2026-12-30-command-orbital-in-words-design
  - voice-dictation
  - why-orbital
tags:
  - labs
  - dictation
---
# Houston answers aloud

Houston ([[2026-12-30-command-orbital-in-words-design]]) could say its short lines:
done, a question, what failed. Most useful on the phone on the move, where the
screen is not looked at. A later phase, after Houston itself.

## Limits it would keep

- Off until turned on: Orbital is silent by default ([[why-orbital]]).
- Short lines only, never code or a whole answer.
- A confirmation stays a click or a tap, also when the question was spoken.
- The voice runs on the user's own machine and is downloaded when turned on.

## What was tried

Czech sentences with English terms ("pull request", "harness", "rebase").

- **Piper** (Czech voices jirka and kasandra, about 63 MB each) and **macOS's own
  Zuzana**: fast, but the English words come out wrong. Ruled out by ear.
- **Supertonic 3** (31 languages, 385 MB, OpenRAIL): the mix is acceptable, voice M2.

Supertonic's time to make the speech, on an M1 Max under heavy other load, 4 threads:

| steps | short line (about 3 s of speech) | longer line (about 8 s) |
|---|---|---|
| 8 (default) | 1.4 s | 2.8 s |
| 3 | 0.5 s | 1.4 s |
| 2 | 0.4 s | 0.8 s |

Fewer steps cost quality; how much is to be judged by ear.

## Open

- How few steps still sound good.
- OpenRAIL's terms of use, before anything ships with it.
- How the model runs beside the server (it was tried from Python), and how the
  speech reaches the phone.
- Fixed lines could be made ahead of time and wait for nothing.
