---
id: regex-highlighting-in-tag-rule-patterns
title: Regex syntax highlighting in a tag rule's path pattern
status: done
type: idea
domain: tags
related:
  - tag-rule-patterns-are-regexes
tags:
  - rules
  - ui
---
# Regex syntax highlighting in a tag rule's path pattern

A `path_matches` pattern is a regex ([[tag-rule-patterns-are-regexes]]), but
the field shows it as plain text, so nothing tells the reader which characters
are syntax and which are literal: `/orbital/` was read one way by its author
and another by the matcher. Highlighting the pattern as it is typed — the
delimiting slashes, anchors, groups, classes, quantifiers and escapes apart
from literal path text — would make the reading visible before the rule is
saved.

Built with shiki, which already highlights the file viewer and the
transcript, and its regex grammar — no parser of Orbital's own. A theme of
its own maps the grammar's scopes to palette tokens, so the colours hold in
every colour theme; once the grammar has loaded, tokenizing runs
synchronously, so the field does not flicker as it is typed. `Input` takes the
tokens as `highlight` and lays a coloured copy of the value over a field with
transparent text, following its horizontal scroll (`web/src/lib/useRegexTokens.ts`).
No design pass: it is the field's text coloured, nothing else.

## Scope

- For: anyone who writes tag rules.
- Lives: on by default — it only colours the text of a field already there.
- An existing user notices: the open rule's path pattern is coloured; a
  pattern that does not compile stays plain with its red edge.
- Can be set: nothing.

## Phone

The phone has no tag rule editor, so it is left out.
