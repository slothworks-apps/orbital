---
id: a-stable-channel-on-windows
title: A stable update channel on Windows
status: backlog
type: idea
domain: desktop
related:
  - 2026-12-12-windows-and-linux-desktop-design
  - the-desktop-app-updates-itself
tags:
  - windows
  - updates
---
# A stable update channel on Windows

The Mac follows a channel: a release is a prerelease until it is promoted,
and the Linux packages have `experimental` and `stable` suites. The Windows
build has one feed (`win/latest.yml`), so every release reaches every
Windows install.

What it would take: a second feed that `promote.yml` copies a version into,
and the shell choosing its feed from the group's channel the way the Mac
chooses `allowPrerelease`.

Worth doing once the Windows build has users who are not testing it.
