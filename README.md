# local-hub

**One read-only canvas for every AI coding agent running on your machine.**

DSH, Codex, Qoder and WorkBuddy already write their conversations to disk. `local-hub` reads those files — never writes, never injects — and draws them as one board: each platform is a trunk, each session a card, each step a branch.

![canvas preview](docs/preview.svg)

## Why

When several agents work in parallel you end up tab-hopping: which one is still running, which one died mid-turn, which question never got an answer. `local-hub` answers that with one screen and one red badge.

- **Trunks and branches** — platforms on top-to-bottom lanes, sessions as cards, the execution chain (start → tool → result → message → done) as connected nodes.
- **Needs attention** — anything interrupted, blocked, stalled or unfinished gets a red/orange badge, sorted worst-first, and the page title shows the count.
- **Live, not polled** — `fs.watch` on the data roots + Server-Sent Events; a new message shows up in about a second. The header says `● live` or falls back to polling.
- **Bring your own agent** — point it at any JSONL/JSON transcript, or at another `local-hub` instance, and it becomes a new trunk.
- **Zero dependencies** — plain Node, no build step, no framework, ~1 MB of code.

## Quick start

Requires **Node.js ≥ 22.5** (uses `node:sqlite` read-only for Codex/WorkBuddy). No `npm install` needed.

```sh
node server.mjs        # http://127.0.0.1:7801
```

Windows helpers: `start.cmd` (console window) or `run-hidden.vbs` (background, logs to `hub.log`).
macOS / Linux: `./start.sh`.

Useful environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `LOCAL_HUB_PORT` | `7801` | listen port |
| `LOCAL_HUB_HOST` | `127.0.0.1` | bind address; anything else **requires** `LOCAL_HUB_TOKEN` |
| `LOCAL_HUB_TOKEN` | _(empty)_ | shared secret; `?token=` once sets a cookie |
| `CODEX_HOME` / `QODER_HOME` / `WORKBUDDY_HOME` / `DSH_HOME` | `~/.codex` … | data roots |
| `DSH_HUB_URL` | `http://127.0.0.1:52749` | DSH Agent Workbench API |
| `LOCAL_HUB_SOURCES` | `./sources.json` | custom source list |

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
| **WorkBuddy** | `~/.workbuddy/workbuddy.db` (read-only) + `~/.workbuddy/traces/**/*.jsonl` | session metadata, token usage, live traces |
| **Custom** | anything you declare | whatever the file contains |

SQLite is always opened with `readOnly: true`; JSONL is only read. Nothing on disk is modified.

## Bring your own agent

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
| `GET /api/attention` | only the sessions that need a human |
| `GET /api/stream` | SSE `event: sessions`, pushed only when content changes |
| `GET/POST/DELETE /api/sources` | manage custom sources |
| `GET /api/detect` | candidate conversation folders |
| `GET/POST /api/config`, `GET/POST /api/backup` | backup folder + snapshots of `sources.json` |

## Safety model

- Binds `127.0.0.1` only — there is **no authentication**; do not expose it to a network.
- Read-only by construction: SQLite `readOnly`, files opened for reading, remote hubs only `GET`.
- Custom sources and backups write **only** `sources.json`, `config.json`, `backups/` inside the repo.
- `sources.json`, `config.json` and `backups/` are git-ignored because they contain local paths.

## Limits

- Not token-level streaming: platforms flush content when a message completes, so expect ~0.5–2 s latency.
- WorkBuddy conversation text lives in its own database; only metadata, usage and traces are read.
- Private formats drift between releases; unknown record types degrade to their raw name instead of breaking the page.
- Full rebuild on every change (Qoder is the heaviest at ~0.75 s). Incremental per-platform rebuild is on the roadmap.

## Roadmap

See [ROADMAP.md](ROADMAP.md) (Chinese) for the decisions behind AI-assisted field mapping, config backup and hub authentication.

## License

MIT — see [LICENSE](LICENSE).

中文说明：[README.zh.md](README.zh.md)
