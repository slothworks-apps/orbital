---
id: edit-codex-mcp-servers-from-orbital
title: Add, edit and remove Codex's MCP servers from Orbital
status: backlog
type: idea
domain: sessions
related:
  - 2026-12-29-codex-history-and-account-design
  - mcp-config-is-written-by-the-cli-in-private-scopes
  - why-orbital
tags:
  - mcp
  - codex
  - providers
---
# Add, edit and remove Codex's MCP servers from Orbital

A Codex session shows its MCP servers in Orbital: their state and tools, login, reload,
on and off. Adding, editing and removing one still takes a terminal or
`config.toml`. The capability `mcpConfig` is false for Codex, so the controls are not
drawn and the server refuses the routes, which write Claude's configuration.

`codex` can do this itself, so by `why-orbital` it is a gap with the CLI, to be closed
**before Codex sessions leave Experimental**.

Open:

- Who writes: `codex mcp add` and `remove`, as Claude's are written by its CLI, or
  the app-server's own call for writing the configuration. An edit must keep the
  comments and the keys Orbital does not know.
- Codex keeps servers per profile (`CODEX_HOME`), and a project can have its own
  `.codex/config.toml`. The dialog's scopes are Claude's, and have to come from the
  provider instead.
- Secrets: Codex can take a token from an environment variable by name. What is typed
  in must not end in a file others read.
- A session that runs has to be told to reload.
