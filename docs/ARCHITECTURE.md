# Architecture

```
Discord (your private server)
   ↕  Gateway + slash commands (discord.js, server + user ID allowlist)
t3-discode (Node.js)
   ├── OAuth 2.1 PKCE + dynamic client registration (data/mcp-oauth.json, 0600)
   ├── Streamable HTTP MCP client (/mcp)
   ├── Active-turn polling, or MCP Events when the server enables them
   └── State store (data/state.json: Discord thread ↔ T3 thread, channel bindings, cursors)
   ↕  Loopback HTTP, or HTTPS through T3 Connect
T3 Code (`t3 serve`, 127.0.0.1:3773 by default)
   ↕
Your providers → your projects and worktrees
```

## Why T3 Code's MCP endpoint

The bot is a client of T3 Code's Outside Agents MCP endpoint. It needs no changes to T3 Code, works with every provider T3 Code has configured, and keeps real T3 threads, projects, worktrees and permission settings.

| Alternative | Why not |
| --- | --- |
| A separate MCP bridge between the bot and T3 Code | An extra process; T3 Code already serves MCP over HTTP. |
| Talking to one provider directly (e.g. OpenCode) | Threads would not appear in T3 Code, and other providers would be lost. |
| Wrapping the `t3 thread` CLI | Local only, and it lacks interrupts, pending questions and model discovery. |

`/mcp` uses OAuth 2.1 with PKCE (S256) and dynamic client registration. Bearer tokens from `t3 auth session issue` are rejected there, which is why `npm run auth` exists.

## Environments

The bot connects to one T3 Code server, the *local* environment. Machines linked to that server are reachable through it, and channels or whole categories can be bound to them. `LOCAL_ENV_LABEL` only changes how the local environment is displayed.

## Security model

- **Allowlist:** slash commands, autocomplete, buttons and messages are rejected unless they come from `DISCORD_GUILD_ID` and a user in `DISCORD_ALLOWED_USER_IDS`. There are no roles or per-user limits: an allowed user can do everything the bot can.
- **What that means:** an allowed user can prompt agents that run commands on the T3 Code host and its linked machines. The bot does not set a permission mode, so new threads use T3 Code's default. With full access, that amounts to a shell as the user running T3 Code.
- **Approvals:** permission approvals are announced in Discord but can only be granted in T3 Code. This protects you only in modes that ask for approval.
- **Credentials:** the Discord token lives in `.env` and the OAuth tokens in `data/mcp-oauth.json` (0600). Values sent with `/secret` or an agent's secret card are written to 0600 files under `data/secrets/`, or over SSH to `~/.t3-discode/secrets/` when the thread runs on a linked machine. The agent is asked to delete them after use, but the bot does not enforce it. T3 Code only accepts direct answers to a secret request from its own app, so the bot restarts the paused turn with a message that has the file path. That closes the waiting request and keeps the conversation, but stops anything else the turn was running.
- **Data sent to Discord:** prompts, replies, tool activity and media are posted to your server and stored by Discord.
- **HTML renders:** HTML from the agent is opened in a local headless Chrome, with its sandbox off, to make a screenshot. The page can run scripts and reach the network. If Chrome is not installed, no image is made.
- **`/usage`:** off by default, because it reads credentials belonging to other tools. See the README.
