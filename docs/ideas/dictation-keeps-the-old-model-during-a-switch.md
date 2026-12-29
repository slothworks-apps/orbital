---
id: dictation-keeps-the-old-model-during-a-switch
title: Dictation keeps working on the old model while the new one downloads
type: idea
status: backlog
domain: composer
related:
  - 2026-12-29-voice-dictation-design
  - dictation-fetches-its-transcriber
tags:
  - dictation
  - labs
---
# Dictation keeps working on the old model while the new one downloads

## What the canvas draws

`Feature - Voice dictation` 83g, Model: choosing the other model starts its
download on this Mac, and while it comes the model already on disk keeps
transcribing. The mic stays lit; the row shows the new model's progress.

## What the app does

The model is one setting (`DICTATION_SETTING.model`), and everything reads
it: the status's `ready` is "the chosen model's files are present", so the
moment the other model is chosen, `ready` turns false, the desktop's mic
goes inert ("no speech model on this Mac") and the phone's goes grey, until
the new download finishes. A failed or cancelled download leaves dictation
off on that Mac until the user switches back.

## What it would take

- Keep two things apart on the server: the model the user chose and the
  model that transcribes. Transcribe with the chosen one when it is present,
  otherwise with the other one when that is present.
- `GET /api/dictation` says which model transcribes now, so `ready` stays
  true during the switch and the Labs row can say the old one is in use
  until the new one is down.
- The engine already switches models between calls (`DictationEngine`
  phases); the first call after the download finishes would load the new
  one.
- Deleting the model in use while the other is still downloading needs an
  answer: probably dictation is off until the download ends, as now.

## Why it waits

Switching models is rare (once, if ever), and the gap lasts one download.
It was found in the PR review of the first version and left out of it.
