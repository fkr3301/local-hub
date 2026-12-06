# Changelog

All notable changes to `local-hub`. Dates are local (Asia/Shanghai).

## Unreleased — 2026-12-06

- Keep the desktop sidebar above the Windows taskbar at fractional display scales,
  including initial launch and restoring from page mode.
- Add a universal Agent ingestion API with a dedicated reporting key, persistent messages,
  session status updates, parent-child branches and sequence-based duplicate protection.
- Show external Agents in workbenches, history and the live branch tree. The desktop
  “接入 Agent” button copies connection settings for trusted local integrations.
- Include integration documentation, a Node.js reporting example and API regression tests.

## v1.3.0 — 2026-11-29

Deep links and the daily digest.

- Every push now carries a link back to its session (`/?open=<platform>&id=<session>`); rendered as
  ntfy `Click`, Bark/generic `url`, WeCom markdown link, Telegram HTML anchor. The page opens that
  drawer on load.
- `config.publicUrl` decides the link host; empty means messages go out without links.
- Daily digest at 09:00 local (`config.digest.hour`, `digest.enabled`): yesterday's sessions,
  completion/failure counts, per-platform breakdown and the five oldest waiting items, each linked.
- `POST /api/digest/test`; the source dialog gains the public URL field and digest controls.

## v1.2.0 — 2026-11-29

Push notifications to the phone.

- `lib/notify.mjs` with five channels: ntfy, Bark, WeCom group bot, Telegram bot, generic webhook.
- The hub diffs every snapshot: **new** or **escalated** attention items push once per session+level
  per 30 minutes, batched into one message; a running session that stops pushes a completion notice
  (toggleable).
- `POST /api/notify/test`; `notify` block in `config.json`; settings in the source dialog.

## v1.1.0 — 2026-11-29

Phone / LAN access.

- `LOCAL_HUB_HOST` + `LOCAL_HUB_TOKEN`: the hub can bind to a LAN address, but refuses to start
  on a non-loopback address without a token; `?token=` sets a cookie, `Authorization: Bearer` and
  the cookie are both accepted, SSE keeps working through the cookie.
- Startup prints the exact phone URL for every IPv4 interface.
- Web app manifest + icon: “Add to Home Screen” runs it standalone.
- Mobile layout: the detail panel becomes a full-screen sheet with a close button instead of
  disappearing under 980 px.

## v1.0.1 — 2026-11-29

- Fix: `/api/platforms` called `probe()` on the custom-source adapter, returning 500 (CI smoke
  test caught it on a machine without any platform data).

## v1.0.0 — 2026-11-29

First shareable release.

- Bilingual documentation (`README.md`, `README.zh.md`), MIT license, CI smoke test,
  example configuration files, cross-platform start scripts, canvas preview SVG.
- `start.cmd` no longer hardcodes a Node path; `start.sh` added for macOS/Linux.

## v0.6.0 — 2026-11-29

- Config snapshots: every source add/remove writes `backups/sources-<timestamp>.json`
  (keeps the newest 20) and mirrors one copy into an optional cloud folder.
- `GET/POST /api/config`, `GET/POST /api/backup`; backup controls in the source dialog.
- `ROADMAP.md` recording three decisions: AI-assisted field mapping (deferred),
  config backup (done), hub authentication (only when productized / multi-machine).

## v0.5.0 — 2026-11-29

- Custom sources: `jsonl`, `json` and `hub` (proxy to another local-hub), each one a
  new trunk; event fields auto-detected; BOM tolerated.
- `＋ source` dialog with add/remove, plus `GET /api/detect` suggestions for
  Claude Code / Cursor / Continue / Gemini CLI / Aider folders.
- `?nocustom=1` recursion guard for hub sources.

## v0.4.0 — 2026-11-29

- `fs.watch` on every adapter's data roots, 500 ms debounce, content-hash dedupe.
- `GET /api/stream` Server-Sent Events; page shows `● live` and falls back to polling.
- Removed the fixed 4-second full broadcast that made idle pages re-render.

## v0.3.0 — 2026-11-29

- “Needs attention”: `failed / blocked / stale / unfinished` levels with per-platform
  rules, sorted worst-first, red chip, card badge, reason list, page-title counter.
- `GET /api/attention`.

## v0.2.0 — 2026-11-29

- Read-only hub for DSH, Codex, Qoder and WorkBuddy.
- Canvas view: platform trunks → session cards → execution-chain nodes.
- Filters (platform, status, search), per-platform row cap, detail drawer.
