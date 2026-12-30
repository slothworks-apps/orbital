---
id: a-message-is-lost-while-a-transcript-reloads
title: A message that arrives while a transcript reloads can go missing
status: backlog
type: fix
domain: web
related:
  - a-message-is-lost-while-a-session-opens
  - 2026-09-28-transcript-check-design
tags:
  - websocket
  - transcript
---
# A message that arrives while a transcript reloads can go missing

Found while fixing [[a-message-is-lost-while-a-session-opens]], not seen on
its own.

`reloadTranscript` and `resyncAfterReconnect` replace what is held with the
page they read, and keep only the user's unwritten turns from it. An agent's
message published after the server read the file and before the page arrives
is thrown away. The transcript check finds it missing 5 to 10 s later and
reloads again.

Keeping every row the page does not have, as `select()` does, is wrong here:
a reload also follows a rewind or a changed branch, where the rows missing
from the page are gone on purpose. The rows to keep are those that arrived
after the reload was asked for.
