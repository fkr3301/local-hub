# local-hub

**A local work observatory for Agent conversations, plan branches, results and follow-ups.**

`local-hub` reads local DSH, Codex, Qoder and WorkBuddy conversations and accepts reports from external Agents. It includes an Electron desktop app and a browser dashboard. The desktop app puts a horizontal branch tree at the center, where local plans connect conversations to their subsequent question-and-answer results.

Source conversations remain read-only. The hub saves its own plans, review markers, activity journal and ingested messages. Saving a plan organizes your work; it does not send instructions to an Agent.

[中文说明](README.zh.md) · [Changelog](CHANGELOG.md) · [Agent integration](docs/agent-integration.md)

## Why

When several agents work in parallel you end up tab-hopping: which one is still running, which one died mid-turn, which question never got an answer. `local-hub` answers that with one screen and one red badge.

- **Per-platform workbenches** — see running and attention counts, then open a platform's sessions, history and branches.
- **Tree-first desktop layout** — pan, zoom, fit the whole tree, navigate the minimap and switch between page and sidebar modes. Resize the activity and main conversation areas with a divider.
- **Plan → result → next plan** — create a local plan from a session, plan or result card. Set it as current to collect newly observed question-and-answer rounds from that source session. Creation order stays stable as messages change.
- **Conversation history** — search sessions and read their question-and-answer timelines. Cards show the question, latest reply, status and handwritten next step. WorkBuddy transcripts now include conversation text and distinguish working notes from replies.
- **Review queue** — baseline old history on first use; surface subsequent completed or updated results for review. Acknowledge a particular result without losing your handwritten next step.
- **Live activity and completion notices** — file watching, SSE and polling fallback, with durable cursor-based catch-up and deduplication. Desktop completion summaries also appear on the sidebar and through native notifications, subject to OS settings.
- **External Agent integration** — use the reporting API, JSONL / JSON sources or another local-hub instance. Tools must expose readable data or actively report it.

## Desktop workflow

1. Choose a workbench and a root conversation. Use history search to find older sessions.
2. Click **＋计划分支** on the card to branch from. Enter a title, changes, steps and acceptance criteria, then save with **设为当前计划** selected.
3. Continue chatting in the original Agent. Newly observed rounds from that source session become result cards under the current plan. Switching plans does not move existing results or import old history into the new plan.
4. Branch again from a result or pause automatic attribution. Deleting a local plan preserves its following records and creation order, supports undo, and never deletes source conversations.
5. Use fit-to-tree and the minimap for an overview; **展开为页面** expands the workspace and **恢复侧栏** restores the sidebar.

Local plan links are distinct from source-platform parent-child links. Missing parents and invalid relationships appear in a separate orphan group. Attribution is per source session, without semantic guesses across conversations. See the [plan branch guide](docs/plan-workspace.md) (Chinese).

## Quick start

Running from source requires **Node.js ≥ 22.5** (`node:sqlite` opens Codex/WorkBuddy databases read-only).

### Electron desktop app

From the repository directory:

```sh
npm ci
npm run desktop
```

On Windows, `npm run dist:win` builds an installer into `release/`. The desktop app starts or connects to a compatible local observation service. Its backend still requires Node.js; use `LOCAL_HUB_NODE` to select a specific executable.

### Browser dashboard / HTTP service

The standalone service needs no npm dependencies:

```sh
node server.mjs        # http://127.0.0.1:7801
```

Windows helpers: `start.cmd` (console window) or `run-hidden.vbs` (background, logs to `hub.log`).
macOS / Linux: `./start.sh`.

The browser dashboard provides session inspection, source configuration, phone access and push settings. Local plan cards, the desktop branch tree, sidebar and native completion notifications described above belong to the Electron app; the two interfaces are not identical.

Useful environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `LOCAL_HUB_PORT` | `7801` | listen port |
| `LOCAL_HUB_HOST` | `127.0.0.1` | bind address; anything else **requires** `LOCAL_HUB_TOKEN` |
| `LOCAL_HUB_TOKEN` | _(empty)_ | shared secret; `?token=` once sets a cookie |
| `CODEX_HOME` / `QODER_HOME` / `WORKBUDDY_HOME` / `DSH_HOME` | `~/.codex` … | data roots |
| `DSH_HUB_URL` | `http://127.0.0.1:52749` | DSH Agent Workbench API |
| `LOCAL_HUB_SOURCES` | `./sources.json` | custom source list |
| `LOCAL_HUB_DATA_DIR` | `~/.local-hub` (standalone) | journal and external Agent data; the bundled desktop service uses `activity/` under Electron userData |

## Use it from your phone

Same Wi-Fi, no cloud involved:

```powershell
$env:LOCAL_HUB_HOST='0.0.0.0'
$env:LOCAL_HUB_TOKEN='pick-a-long-secret'
node server.mjs
```

The server refuses to listen on a non-loopback address without a token. The startup log then prints
the exact phone URL, e.g. `http://192.168.1.23:7801/?token=<secret>`. Open that once on the phone —
the page stores a cookie, so later visits and the home-screen icon need nothing else. `manifest.webmanifest`
plus an icon are included: **Add to Home Screen** gives an app-like window.

If the phone cannot connect, allow the port (elevated PowerShell):

```powershell
New-NetFirewallRule -DisplayName "local-hub 7801" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 7801
```

On a network you do not trust, skip the open port and use a private tunnel (Tailscale, or
`cloudflared tunnel --url http://127.0.0.1:7801`) instead.

### If the phone cannot open the page

Three things must all be true; check them in this order:

1. **The server listens on the LAN, not just loopback.** `Get-NetTCPConnection -LocalPort 7801 -State Listen`
   must show `0.0.0.0`, not `127.0.0.1`. Use `start-phone.cmd` (Windows) — it binds `0.0.0.0`,
   creates a random token once in `phone-token.txt`, and prints every address the phone can use.
2. **Windows Firewall lets the port in.** On a `Public` Wi-Fi profile inbound is blocked by default and
   there is no rule for 7801. Elevated PowerShell, once:
   `New-NetFirewallRule -DisplayName "local-hub 7801" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 7801`
3. **The phone is on the same network** as that address (VPN/mesh networks with client isolation will
   still refuse).

When any of those cannot be satisfied — guest Wi-Fi, no admin rights, phone on mobile data — skip them
all and use the tunnel: `start-tunnel.cmd` (needs `cloudflared.exe` in the folder) starts the hub in
phone mode plus a Cloudflare quick tunnel and prints `https://<random>.trycloudflare.com`. Append
`?token=<phone-token.txt>` the first time; the cookie then keeps working. The URL is public, so the
token is mandatory and the URL changes every time the tunnel restarts.

## Push notifications

The hub can POST to a push channel whenever something new needs you (a session fails, a task gets
blocked, a session goes quiet) and when a running session finishes. Configure it in **＋ source →
推送** or `config.json`; `POST /api/notify/test` sends a sample, and `GET /api/notify/test` is not a thing.

| Channel | What to fill in | Notes |
|---|---|---|
| **ntfy** | `https://ntfy.sh/<your-topic>` | Install the ntfy app, subscribe to the same topic. No account. Self-hostable. |
| **Bark** | `https://api.day.app/<your-key>` | iOS only; the key comes from the Bark app. |
| **WeCom bot** | the group-bot webhook URL | Works in mainland China without a VPN; create a group bot in 企业微信. |
| **Telegram** | bot token + chat id | `@BotFather` creates the bot; send it one message, then read `getUpdates` for the chat id. |
| **Generic webhook** | any URL | Receives `{ title, body, at, source }` as JSON — wire it into anything. |

Behaviour: new or escalated attention items are pushed once per 30 minutes per session+level;
completion notices are on by default and can be turned off. Messages are batched, so ten sessions
failing at once is one notification, not ten.

**Tap to open.** Fill in *手机访问地址* (`publicUrl`) and every message carries a link back to the
session — ntfy uses the `Click` header, Bark and the generic webhook get a `url` field, WeCom renders
a markdown link, Telegram an HTML anchor. The page understands `/?open=<platform>&id=<session>` and
opens that drawer directly.

**Daily digest.** At 09:00 local (configurable `digest.hour`, toggle with `digest.enabled`) the hub
sends yesterday's summary: sessions touched, completed, failed, per-platform breakdown and the top
five items still waiting for you — each with the same deep link. `POST /api/digest/test` sends one now.

`config.json` is git-ignored — webhook URLs, bot tokens and the public URL never enter the repository.

## What it reads

| Platform | On-disk source | Granularity |
|---|---|---|
| **DSH** | `/api/workbench/snapshot` of the running DSH Agent Workbench plugin, falling back to `~/.dsh/sessions/**/session*.jsonl.zstd` | agents, turns, team tasks |
| **Codex** | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` + `~/.codex/sqlite/codex.db` (`local_thread_catalog`, `active_chat_turns`) | messages, tools, token usage |
| **Qoder** | `~/.qoder-cn/projects/*/<sessionId>.jsonl` + `~/.qoder-cn/tasks/<id>/*.json` | messages, plan items |
| **WorkBuddy** | `~/.workbuddy/workbuddy.db` (read-only) + `projects/**/*.jsonl` + `traces/**/*.jsonl` | session metadata, conversation text, working notes, usage and traces |
| **Custom** | anything you declare | whatever the file contains |
| **External Agent** | reports to `POST /api/agents/ingest` | messages, status and explicit parent-child session links |

Source SQLite databases are opened with `readOnly: true`; source JSONL files are only read. The hub writes its own local state separately.

## Bring your own agent

### Report messages and status

Click **接入 Agent** in the desktop header to copy the endpoint and dedicated reporting key. Settings are also saved to `%APPDATA%/local-hub/agent-connection.json` on Windows. Read this file before each report because the desktop service port can change.

From the repository directory:

```sh
node examples/report-agent.mjs examples/agent-payload.json
```

This writes a demonstration session. For real reports, replace the Agent, session and message IDs and increase `sequence` for every update to a session; retries reuse the same sequence. Accepted reports are persisted before the existing live channel updates workbenches, trees and history.

The reporting key grants ingestion access, not general API access. It is shared by external Agents and intended for trusted integrations, without tenant isolation. An Agent needs a plugin, hook or bridge to send data; this endpoint does not automatically connect every installed tool. See the [protocol, limits and examples](docs/agent-integration.md).

### Read files or another workbench

Click **＋ source** in the page, or copy `examples/sources.example.json` to `sources.json` and edit it:

```json
{
  "version": 1,
  "sources": [
    { "id": "my-agent", "label": "My agent", "type": "jsonl", "path": "D:\\agent\\logs\\*.jsonl" },
    { "id": "other-pc", "label": "Other PC", "type": "hub", "url": "http://192.168.1.9:7801" }
  ]
}
```

- `jsonl` — one file = one session; events need any of `time|timestamp|ts|at`, `role|type|event|kind`, `text|content|message|delta|output`. BOM tolerated.
- `json` — a single file holding an array, `{messages:[]}` or `{events:[]}`.
- `hub` — merge another `local-hub`; detail views are proxied, and the request carries `?nocustom=1` so two hubs cannot recurse.

The **auto-detect** list looks for Claude Code, Cursor, Continue, Gemini CLI and Aider folders and fills the path for you.

## API

| Route | Purpose |
|---|---|
| `GET /api/sessions[?platform=&nocustom=1]` | normalized sessions + per-platform counts + `attention` |
| `GET /api/session?platform=&id=` | one session with recent events |
| `GET /api/tree[?platform=&nocustom=1]` | normalized source session tree; desktop overlays local plans |
| `GET /api/attention` | only the sessions that need a human |
| `GET /api/stream` | SSE `sessions` snapshots and `activity` catch-up notifications |
| `GET /api/events?after=<cursor>&epoch=<journal-id>` | incremental activity, cursor and retention-gap information |
| `GET /api/agents/connection` | reporting protocol, path and key; follows normal hub authentication |
| `POST /api/agents/ingest` | ingest external sessions, messages and status using the dedicated Bearer key |
| `GET/POST/DELETE /api/sources` | manage custom sources |
| `GET /api/detect` | candidate conversation folders |
| `GET/POST /api/config`, `GET/POST /api/backup` | backup folder + snapshots of `sources.json` |

## Storage and access control

- Binds `127.0.0.1` by default. Local access can be tokenless; non-loopback binding requires `LOCAL_HUB_TOKEN`. Normal APIs accept Bearer / cookie authentication; ingestion uses a separate reporting key.
- Platform databases and transcripts are read-only. The hub does not edit Agent conversations or send execution instructions.
- Desktop IndexedDB stores plans, drafts, handwritten steps, review markers and read-message caches, migrating legacy localStorage data. Clearing application data removes these local records.
- `activity.json` persists the activity journal and cursors; `external-agents.json` stores ingested content and its key. The bundled Windows desktop service defaults to `%APPDATA%/local-hub/activity/`.
- `sources.json`, `config.json` and `backups/` hold source settings, push configuration and configuration backups and are git-ignored. Keep personal conversations, connection files and secrets out of commits.

The stack is Node.js HTTP / SSE, platform adapters, Electron, plain JavaScript / CSS / SVG and IndexedDB. Snapshot hashes and message fingerprints detect changes; activity detail is read for changed sessions, and WorkBuddy transcripts support incremental reads. See [architecture](docs/observation-architecture.md), [activity catch-up](docs/live-activity.md) and [completion notifications](docs/completion-notifications.md) (Chinese).

## Limits

- Not token-level streaming. Latency depends on source writes or reports and observation refresh; no fixed delivery latency is guaranteed.
- Not a complete backup. Adapters have reading windows and the activity journal retains 5,000 events. Deleted or never-read source messages may be unavailable; retention gaps are reported.
- Plan attribution uses observed records, not task semantics, and does not create branches in the original Agent.
- Completion is not human acceptance, and an ended session is not necessarily completed. Native completion alerts require the app to keep running; restarting does not replay completion alerts for downtime.
- Reported status is not a heartbeat. An external Agent that stops reporting retains its last status and timestamp. WorkBuddy text requires readable local transcripts; private format changes can affect parsing.
- Large trees still have limits: spacing and offscreen rendering are handled, but all node DOM elements are created rather than fully virtualized.

## Development checks

```sh
npm run check
npm test
npm run test:desktop
```

The first two run syntax and automated checks. Desktop tests require Electron dependencies and an available desktop environment.

## Roadmap

See [ROADMAP.md](ROADMAP.md) (Chinese) for the decisions behind AI-assisted field mapping, config backup and hub authentication.

## License

MIT — see [LICENSE](LICENSE).

中文说明：[README.zh.md](README.zh.md)
