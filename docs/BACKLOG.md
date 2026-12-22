# Backlog

Ideas, not promises.

## Real-time MCP Events (`io.modelcontextprotocol/events`, SEP-3415)

`src/mcp/events.ts` already implements the client side and checks for server support at startup. The T3 Code nightlies tested so far do not enable it, so the bot polls active turns instead. It switches to events by itself once a build enables them.

## Provider quota through T3 Code

`/usage` is experimental because it reads local credential files and T3 Code's internal files. If T3 Code exposes provider quota over MCP, `/usage` should use that instead.
