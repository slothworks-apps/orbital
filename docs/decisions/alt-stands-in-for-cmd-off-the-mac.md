---
id: alt-stands-in-for-cmd-off-the-mac
title: Off the Mac, Alt stands in for ⌘, with Ctrl as an option
status: in-force
type: adr
domain: web
related:
  - cmd-is-orbitals-modifier-and-digits-bind-by-position
  - 2026-12-12-windows-and-linux-desktop-design
tags:
  - shortcuts
  - windows
  - linux
---
# Off the Mac, Alt stands in for ⌘

## Context

[[cmd-is-orbitals-modifier-and-digits-bind-by-position]] made ⌘ Orbital's
modifier and ruled out ⌥+letter, because on a Mac ⌥ composes characters.
Windows and Linux keyboards have no ⌘. The keymap already treated Ctrl as
⌘ off the Mac, a rule no shipped build ever used.

On a PC keyboard Alt sits where ⌘ sits on a Mac's. Someone who moves
between the two reaches for the same key.

## Decision

- Off the Mac the modifier is **Alt** by default, and **Ctrl** by a
  per-device setting (`shortcut_modifier`).
- The keymap keeps declaring chords in the Mac's terms. One function maps an
  event's modifiers to them, by platform and setting.
- In Alt mode the "open this somewhere else" modifier (⌥ on the Mac) is
  Ctrl. In Ctrl mode it is Alt.
- AltGr never matches a chord.
- The system's editing keys (Ctrl+C and the rest) work in both modes. Alt
  mode adds the Alt forms beside them.
- On the Mac nothing changes, and the earlier ADR stays in force there.

## Why Alt does not have the Mac's ⌥ problem

Left Alt with a letter composes nothing on Windows or Linux: `e.key` is the
letter, so letters still bind by character. What types characters is AltGr,
which browsers report as its own modifier state, and it is excluded.

## Ruled out

- **Ctrl only**, the common choice. Ctrl is the terminal's modifier:
  Ctrl+C, W, T, K, R belong to the shell, so every Orbital chord would need a
  different form while a terminal has focus. With Alt the Mac's rule carries
  over unchanged: a key with the modifier is Orbital's, everything else is
  the shell's.
- **The Windows key** in ⌥'s position. The system takes most of its chords.
- **Rebinding by hand**, key by key. One switch answers the only question
  people differ on.

## Consequences

- A shell's own Alt+letter bindings (word movement in readline) do not reach
  a terminal in Alt mode. Ctrl mode keeps them.
- The menu bar must stay hidden rather than auto-hide: a bare Alt would open
  it, and Alt+letter would pick its menus.
- Alt+numpad digits type character codes on Windows, so numpad digits do not
  bind in Alt mode.
- Some Linux desktops take Alt+` and Alt-drag for themselves. Ctrl mode is
  the way out.
- In Ctrl mode a focused terminal leaves Orbital only its tab chords, on
  Ctrl+Shift.
- Shortcut labels are words (`Alt+K`) off the Mac, so no hint may be a
  hard-coded glyph string.
