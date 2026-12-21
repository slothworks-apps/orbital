---
id: regex-highlighting-in-tag-rule-patterns
title: Regex syntax highlighting in a tag rule's path pattern
status: backlog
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

Needs a design from Claude Design before it is built: the colours have to come
from the palette tokens and hold in every colour theme, and the highlighted
text has to sit exactly under the caret of an ordinary input (an overlay
behind a transparent field, or a contenteditable). The tokenizer is pure and
belongs next to `pathPatternSource` in `shared/src/tagRules.ts`, with tests.

Phone: the phone has no tag rule editor, so it is left out.
