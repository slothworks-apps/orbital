---
id: the-claude-design-sign-in-page-may-not-open
title: The Claude Design sign-in may not open its page
status: backlog
type: fix
domain: sessions
tags:
  - login
  - profiles
---
# The Claude Design sign-in may not open its page

Found by reading the code, not seen in a running Orbital.

## What would happen

Settings › Profiles, Sign in to Claude Design: the row says the sign-in runs, and no page
opens in the browser. The link in the row still works.

## Why

A design sign-in's page is opened by the web, not by the CLI. `startLogin`
(`web/src/store/profileLogins.ts`) looks for its address only in the answer to the
request that started it. `LoginService` (`server/src/login/service.ts`) gives that answer
as soon as the CLI is spawned, before the CLI has written the address, so `url` is still
null. The address comes later over the `login` topic, where nothing opens it.

## What to do

A provider's login has the same gap and waits for the address: `awaitedPages` in the same
file. Let a design run wait there too, and have `openAwaitedPage` look at the run it was
started for instead of always at the login's. First see it happen with a real sign-in: a
browser may refuse a page opened long after the click.
