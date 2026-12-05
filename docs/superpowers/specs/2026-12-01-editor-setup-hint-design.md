---
id: 2026-12-01-editor-setup-hint-design
title: Telling a new user what the editor bridge needs
type: spec
status: done
domain: sessions
related:
  - 2026-09-23-ide-bridge-design
  - orbital-speaks-to-the-ide-itself
tags:
  - ide
  - settings
  - onboarding
---
# Telling a new user what the editor bridge needs

The IDE bridge ([[2026-09-23-ide-bridge-design]]) is on by default and has
nothing to set, so it has no surface until it already works: with no editor
connected, Orbital shows nothing at all. A new user never learns that the
composer can carry what is selected in VS Code or WebStorm, nor that it takes
the Claude Code extension in the editor (Claude Code for VS Code, or the
Claude Code plugin for JetBrains IDEs). Neither the README nor the website
mentions it either.

This spec gives the bridge one quiet place in the app that says what it does,
what it needs, and whether an editor is connected right now.

## What gets built

Canvas `Feature - Editors in Settings.dc.html`, artboards **74a** (in situ)
and **74b** (every state, and the narrowest Settings width).

A read-only **Editors** row in Settings → General, last in CLAUDE CODE —
not Labs, since the bridge itself is on by default, and too small for a tab
of its own. It reuses the 64e row (title, sentence, mono
status line with a dot) and the PAIRED BROWSERS list style. Its first sentence
says what the bridge does; then one of:

- **No editor connected** — a second sentence: what to install (Claude Code
  for VS Code, the Claude Code plugin for JetBrains, each a plain link that
  opens in the browser) and that Orbital connects to a running editor on its
  own. The status reads `no editor connected` beside a hollow dot, like an
  offline device. Information, not a missing step: no warning ink, no call to
  action.
- **Editors connected** — the install sentence goes; the status reads how
  many are connected, with a filled dot; below it a `CONNECTED · THIS MAC`
  list, one row per editor window Orbital holds a live connection to: its
  `ideName`, the number of folders, and the folders one per line in the
  status column, `~` for home. A long path is cut from the left so the last
  folders stay readable, with the full path as its tooltip.

Followed live: rows appear and go as editors open and close, in place and
without motion. The row only grows downwards; nothing else on the page moves.
Nothing on it can be clicked except the two links.

The row does not diagnose a stale lock, a folder that does not match, or an
editor taken by a terminal CLI (§ VS Code of the bridge spec). Seeing the
connected editors and their folders already answers the commonest of those;
the rest is a later idea if it turns out to be needed.

One consequence is visible and accepted: VS Code serves one client at a
time, so when a `claude` in its terminal takes the editor, Orbital's
connection closes and the row reads `no editor connected`, install links
included, until the store's retry gets the editor back. A lock rewritten
with a new token does the same for the moment between the old connection
going and the new one's handshake. The row says what Orbital holds, not what
is installed.

A server shutting down does not publish the editors going: `close` drops
every connection without telling the open Settings rows, which read the
list afresh when their socket opens again.

The canvas places the row after Claude directories, which has since moved
to Profiles; it is the last row of the group instead. Its columns are the
group's own, not the canvas's 280 px, so it lines up with the rows above it.

Out, as the canvas has it: choosing or excluding an editor, disconnecting, and
installing from Orbital.

## Server

`IdeStore` gains a listing of its ready connections — `ideName` and
`workspaceFolders` per connection, never the token or the port — served at
`GET /api/ide/editors`, and the same list republished on the `ide` WS topic
(`shared/src/ide.ts`) when a connection becomes ready or goes away. The row
reads the route whenever its socket opens, so a change missed while the
socket was down is caught up on. Lock files that never completed a
handshake are not listed, consistent with the store treating them as "no
editor".

## Scope

- **For** anyone who uses VS Code or a JetBrains IDE beside Orbital and has
  not installed the Claude Code extension — or has, and wants to see that it
  is connected.
- **Lives** on by default, as a read-only row in Settings → General, under
  CLAUDE CODE; the bridge it describes is already on by default.
- **An existing user notices** one new row in Settings. Nothing else changes.
- **Can be set:** nothing.

## The phone

Left out on purpose. Installing an editor extension happens on the Mac, and
the IDE routes already sit behind the phone's `ide` grant, off by default. The
new route is not added to `server/src/remote/allowlist.ts`, and the row is not
rendered in `web/src/mobile`.
