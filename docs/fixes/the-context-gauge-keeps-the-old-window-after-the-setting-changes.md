---
id: the-context-gauge-keeps-the-old-window-after-the-setting-changes
title: The context gauge keeps the old window after the setting changes
status: backlog
type: fix
domain: server
related:
  - 2026-12-30-auto-compact-window-design
tags:
  - context
  - settings
---
# The context gauge keeps the old window after the setting changes

Found by reading, in the review of the 0.58.0 release; not seen on its own.

Changing Compact automatically at clears `compact_window` of every session
in the database (`settingsChangedEffects`), but publishes no session. Open
windows and phones keep the value they hold, and `contextWindowFor` prefers
it. Their gauges stay on the old scale until the session is published for
another reason or the page is reloaded; an idle session may wait long.

The spec says the model's window stands in at once. The sessions whose value
was cleared should be published after the update.
