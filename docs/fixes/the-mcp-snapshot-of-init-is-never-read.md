---
id: the-mcp-snapshot-of-init-is-never-read
title: The MCP server list of system/init is never read
status: backlog
type: fix
domain: server
related:
  - 2026-10-01-mcp-servers-in-the-session-design
tags:
  - sdk
  - mcp
---
# The MCP server list of system/init is never read

The runner keeps the servers `system/init` lists, for `mcpServers()` to answer
from when the CLI has no `mcpServerStatus`. It reads them from
`msg.mcpServers`. The SDK types the field as `mcp_servers`
(`SDKSystemMessage` in `sdk.d.ts`), so the snapshot stays empty with a real
CLI, and the fallback ends in "this session's CLI cannot list its MCP servers
yet".

Nobody sees it today: the bundled CLI has `mcpServerStatus`. The tests in
`server/test/mcpRunner.test.ts` pass because their fake sends the camel-case
name too.

Either read `mcp_servers` and correct the fake, or drop the fallback.
