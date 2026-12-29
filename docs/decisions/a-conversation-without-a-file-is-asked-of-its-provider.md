---
id: a-conversation-without-a-file-is-asked-of-its-provider
title: A conversation without a transcript file is asked of its provider, and its row is kept from what comes live
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-a-working-session-design
  - codex-is-asked-for-its-own-history
  - operations-a-provider-lacks-are-refused-in-one-hook
  - switching-a-provider-off-hides-its-sessions
  - a-codex-home-is-a-profile-beside-claudes
  - a-terminal-session-of-another-provider-keeps-its-providers-id
tags:
  - sessions
  - server
  - providers
---
# A conversation without a transcript file is asked of its provider, and its row is kept from what comes live

Claude's conversations are files the server reads at any moment, and the indexer
fills the session's row from them. A provider whose driver has a `history` has no
such file: it is asked, a page at a time, and the answer takes a while.

## Decision

- **A page of messages** is asked of the provider (`ProviderConversations.page`).
  The provider counts its pages in its own way, so the server remembers on which of
  them a row it handed out as the oldest is. A cursor the conversation does not have
  gets an empty page, as with a file.
- **What reads the whole conversation** (media, the walkthrough, a view, the calls of
  a progress list) stays synchronous. The route loads the conversation first
  (`readFirst`), and it is held until a live row changes it or a short time passes.
- **A conversation that cannot be read** answers 503 `history_unavailable` with a
  sentence. It is never shown as empty.
- **The session's row** (last activity, number of messages, a title where it began
  without a message) is written from the rows as they come live
  (`conversation/bookkeeping.ts`), since there is nothing to index. The title is the
  first message.
- Such a session is in a profile of its provider, named by `claudeDirId`
  ([[a-codex-home-is-a-profile-beside-claudes]]). 0 is only the fallback, for one
  without a profile. Claude's indexer and transcript tail leave it alone.
- Whether a session is like that follows from its driver having a `history`, never
  from the provider's name.

## Ruled out

- **Storing the rows in Orbital's database as they come.** It would drift from what
  the agent remembers, and it is Orbital's own transcript format, which there is not
  to be.
- **Making every reader asynchronous.** Ten readers of Claude's files would change
  for one that is not a file.
- **Always loading the whole conversation, for a page too.** Opening a long session
  would wait for all of it.

## Consequence

- What a session did outside Orbital, in the provider's own app, is in its
  conversation when it is opened, and the row's last activity follows it
  ([[a-terminal-session-of-another-provider-keeps-its-providers-id]]). The row's
  number of messages does not.
- While its provider is switched off, its conversations are not read either
  ([[switching-a-provider-off-hides-its-sessions]]).
