<img src="docs/images/icon.svg" width="112" alt="T3 Discode icon: a speech bubble with T3 inside">

# T3 Discode

**Use T3 Code (`t3code`) on Discord.**

A self-hosted Discord bridge and bot for using [T3 Code (`t3code`)](https://github.com/pingdotgg/t3code) from Discord on your phone or desktop. Each Discord thread maps 1:1 to a real T3 Code thread through T3 Code's Outside Agents MCP endpoint (`/mcp`).

> **Works for me.** This is a personal tool, built for one user running it on their own machine. It is shared as is, with no support, no stability promise and no commitment to answer issues or pull requests.

> ⚠️ **Anyone in `DISCORD_ALLOWED_USER_IDS` can drive an agent on your host, possibly with full access.** They can prompt agents that read and change files and run commands as the user running T3 Code, on that machine and on any machine linked to it. The bot uses T3 Code's default permission mode for new threads; if that is full access, being on the list is equivalent to having a shell. List only yourself, use a private server, and turn on two-factor authentication for your Discord account.

This is an unofficial project, not affiliated with T3 Code or Discord.

![A Discord thread where an agent finds and fixes a login bug, with its activity shown live and Done, Model and Queue buttons](docs/images/thread.png)

| Start a thread from any project channel | Send voice notes and answer questions |
| --- | --- |
| <img src="docs/images/picker.png" width="420" alt="The new thread picker with model and effort menus and a Launch Thread button"> | <img src="docs/images/question.png" width="420" alt="A transcribed voice note, and an agent question with Postgres and Redis buttons"> |

<sub>These pictures are simulations: Discord's interface, filled with made-up projects and messages.</sub>

## Compatibility

T3 Code's MCP tools change between builds, and I run nightlies. The bot has been used with:

| T3 Code build | Status |
| --- | --- |
| `0.1.18-nightly.20261222.6600` | Current; what I run now |
| `0.1.18-nightly.20261221.6587` | Worked |
| `0.1.17-nightly.20261215.6288` | The build it was first written against; newer features are untested there |

Stable releases are untested. A newer nightly may break the bot at any time.

It needs Node.js 22.12 or newer. I run it on Linux; other systems are untested.

## Features

- **Real T3 Code threads:** start threads with `/new`, `/ask` or a message in a bound channel, or attach existing ones. They stay visible in T3 Code.
- **Model and effort pickers**, with Default/Plan mode and your last choice remembered.
- **Several machines:** bind channels or whole categories to T3 Code environments linked to your server.
- **Follow-ups:** reply in the thread (native Discord replies quote the message you replied to), forward Discord messages with attachments, attach files, or `#mention` another mapped thread to give the agent its ID.
- **Voice notes:** transcribed with ElevenLabs Scribe v3 or a local Whisper, then used as the prompt.
- **Live activity:** thinking, tool calls, a Stop button (or react `🛑` on any message), `/resume` after usage limits reset, and persistent buttons for agent questions and subagents.
- **Media & long reports:** local images and HTML renders from the agent are uploaded to Discord, and long reports (>6,000 chars) arrive as a preview with the full `.md` file attached.
- **OPS dashboard:** an optional channel with machine and thread status, plus an inbox for alerts.

Permission approvals can only be granted in T3 Code, never from Discord.

## Setup

### 1. Create a Discord bot

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application.
2. Under **Bot**, reset and copy the token (`DISCORD_TOKEN`), and enable **Message Content Intent**.
3. Under **General Information**, copy the Application ID (`DISCORD_CLIENT_ID`). You can upload [`docs/images/icon.png`](docs/images/icon.png) as the app icon.
4. Under **OAuth2 → URL Generator**, select the scopes `bot` and `applications.commands`, and these permissions:
   - View Channels, Send Messages, Send Messages in Threads, Create Public Threads, Read Message History, Add Reactions, Embed Links, Attach Files
   - Manage Threads, to rename, archive and delete threads
   - Manage Channels, only for `/sync` and for creating channels with `/project`
   - Pin Messages, only to pin the OPS dashboard
5. Open the generated URL and invite the bot to your private server.
6. With Developer Mode on in Discord, copy your server ID (`DISCORD_GUILD_ID`) and your own user ID (`DISCORD_ALLOWED_USER_IDS`).

### 2. Configure

```bash
git clone https://github.com/KrisEnigma/t3-discode.git
cd t3-discode
npm ci
cp .env.example .env
chmod 600 .env
```

Fill in the four `DISCORD_*` values. [`.env.example`](.env.example) describes every setting. The ones you are most likely to change:

| Setting | Default | Purpose |
| --- | --- | --- |
| `T3_MCP_URL` | `http://127.0.0.1:3773/mcp` | T3 Code's MCP endpoint |
| `TIMEZONE` | system time zone | IANA zone for displayed times |
| `LOCAL_ENV_LABEL` | none | Name for the machine the bot connects to; `Server` is shown as `Local (Server)` |
| `REMOTE_FILE_SSH` | none | SSH routes for showing media from, and copying attachments and secrets to, linked machines, e.g. `laptop=laptop;desktop=gateway>desktop` |
| `VOICE_TRANSCRIBE_PROVIDER` | `auto` | `auto`, `scribe`, `whisper` or `off` |
| `VOICE_TRANSCRIBE_LANGUAGE` | detect | Language code such as `eng` or `deu` |
| `WHISPER_PYTHON` | none | Python for local transcription |
| `UPDATE_COMMAND` | none | Script run by `/update`; it gets `check` as its argument to only print versions |
| `USAGE_ENABLED` | `false` | Experimental `/usage` command |

### 3. Pair with T3 Code

```bash
npm run auth
```

Open the printed URL and approve it with T3 Connect, an authorized browser, or a code from `t3 auth pairing create`. Tokens are saved to `data/mcp-oauth.json` with `0600` permissions. If they expire and cannot be refreshed, run this again.

If the bot runs on a remote host, either forward the ports first:

```bash
ssh -L 38491:127.0.0.1:38491 -L 3773:127.0.0.1:3773 <user>@<host>
```

or set `T3_MCP_URL` to your T3 Connect URL, authorize from any browser, and paste the final redirect URL into the terminal.

### 4. Register commands and start

```bash
npm run build
npm run register-commands
npm start
```

Run `register-commands` again after an update or after changing `USAGE_ENABLED`.

### 5. Keep it running (optional)

With systemd, edit the two placeholder paths in [`deploy/t3-discode.service`](deploy/t3-discode.service), then:

```bash
mkdir -p ~/.config/systemd/user
cp deploy/t3-discode.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now t3-discode
loginctl enable-linger "$USER"   # keep it running after you log out
journalctl --user -u t3-discode -f
```

Any other process manager works too; run `node dist/index.js` from the repository directory.

## Commands

| Command | Description |
| --- | --- |
| `/help` | Show a short guide |
| `/envs` | List T3 Code environments and their status |
| `/projects` | List projects |
| `/project create\|clone` | Create or clone a project |
| `/bind` | Bind a channel, or its category with `category:true`, to an environment or project |
| `/sync` | Create and bind a channel for each project |
| `/threads` | List or search threads and attach one |
| `/new` | Start a thread, with a model and effort picker |
| `/ask` | Start a thread with your default model |
| `/cmd` | Run a custom slash command or skill |
| `/attach` | Attach an existing T3 Code thread |
| `/fork` | Fork the current thread |
| `/send` | Send a prompt, optionally queueing or steering |
| `/queue` | Queue a message, or manage queued ones |
| `/resume` | Schedule this thread to auto-resume after usage limits reset (auto-detected) or at a given time |
| `/status` | Show thread status |
| `/stop` | Interrupt the active turn |
| `/models` | List models, or switch this thread's model and effort |
| `/answer` | Answer an agent question |
| `/secret` | Hand a secret to the agent through a private form, saved to a private file |
| `/rename` | Rename the thread, or regenerate its title |
| `/done` | Settle the thread and archive it in Discord. Settling it in T3 Code archives it here too |
| `/delete` | Archive the T3 Code thread and delete the Discord thread |
| `/schedules` | Manage T3 Code scheduled tasks |
| `/pr` | Show linked pull requests, or ask the agent for CI logs, a re-run, or a merge after you confirm |
| `/mcps` | List configured MCP servers |
| `/ops` | Set the dashboard and inbox channels |
| `/usage` | Experimental, off by default; see below |
| `/update` | Run your own update script after you confirm, or `check:true` for versions. Only with `UPDATE_COMMAND` set |

## Secrets

When an agent asks for a password or key, the bot posts a card in the thread with **Enter secret** and **Decline** buttons. **Enter secret** opens a private form. The value is saved to a private file on the machine where the thread runs, and the agent only gets the file's path. For a linked machine, that needs a `REMOTE_FILE_SSH` route. Answering restarts the paused turn, so the agent continues the same conversation with the secret in hand. If you send a normal message instead, it closes the request and the agent gets your message right away.

<img src="docs/images/secret.png" width="420" alt="Simulated card saying the agent needs a staging deploy key, with Enter secret and Decline buttons">

<sub>Simulated, like the pictures above.</sub>

What you type is not posted in the thread, but it does pass through Discord's servers. Discord bots cannot offer a password field, so the value is visible on your screen while you type.

## Voice notes

With `VOICE_TRANSCRIBE_PROVIDER=auto`, audio goes to ElevenLabs Scribe v3 when `ELEVENLABS_API_KEY` is set, and to local Whisper if that fails or no key is set. Use `whisper` to keep audio on your machine. If nothing is configured, the audio file itself is passed to the agent.

Local Whisper needs `ffmpeg` and a Python environment:

```bash
python3 -m venv ~/whisper-venv
~/whisper-venv/bin/pip install faster-whisper numpy
```

Then set `WHISPER_PYTHON=~/whisper-venv/bin/python`. The model is downloaded on first use.

## Experimental: `/usage`

`USAGE_ENABLED=true` turns on `/usage` and the usage section of the OPS dashboard, which refreshes in the background. It is off by default because it relies on things that were not made for this:

- It reads credentials from `~/.claude/.credentials.json`, `~/.config/cursor/auth.json`, OpenCode's database, and T3 Code's settings and secrets in `~/.t3/userdata`.
- It sends each credential to that provider's own API (Anthropic, Cursor, DeepSeek). Some of those endpoints are undocumented.
- It reads T3 Code's internal cache files, and runs the `agy` and `cursor-agent` CLIs if they are installed.

Any of this can break without notice, and may not fit a provider's terms. The results are posted to Discord.

## Development

```bash
npm run check
npm test
npm run build
```

One test talks to a T3 Code server on `127.0.0.1:3773` and registers an OAuth client there. It is skipped when no server is running.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and security model.

## License

[MIT](LICENSE)
