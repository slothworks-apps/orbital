---
id: take-back-a-message-sent-by-houston
title: Take back a message Houston sent
type: idea
status: backlog
domain: control
related:
  - 2026-12-30-command-orbital-in-words-design
tags:
  - server
  - web
---
# Take back a message Houston sent

Houston's *Message sent* has no Undo. A message to a working session waits until its turn
ends, and until then it could still be taken back.

The Agent SDK can cancel a queued message, but only through a call it does not document,
so the first release leaves it out. Worth doing once the call is documented, or once
Orbital holds queued messages itself. Then Undo shows only while the message waits, and
only for a provider that can do it.
