# local-hub

一个**只读**的本地集线器：把本机上各家 AI 编程平台的执行过程汇总到一张页面。已接入 **DSH、Codex、Qoder、WorkBuddy** 四家，全部实测跑通。

> 它只读文件（SQLite 一律 `readOnly`）、只监听 `127.0.0.1`、不往任何平台的目录写东西，也不接管它们的状态。

## 实测（这台机器）

| 平台 | 会话数 | 适配器耗时 | 数据来源 |
|---|---:|---:|---|
| DSH | 3 | 93ms | `http://127.0.0.1:52749/api/workbench/snapshot`（DSH 未运行时退回磁盘日志） |
| Codex | 11 | 233ms | `~/.codex/sessions/**/rollout-*.jsonl` + `~/.codex/sqlite/codex.db` |
| Qoder | 17 | 749ms | `~/.qoder-cn/projects/*/<sessionId>.jsonl` + `~/.qoder-cn/tasks/<id>/*.json` |
| WorkBuddy | 46 | 108ms | `~/.workbuddy/workbuddy.db` + `~/.workbuddy/traces/**/*.jsonl` |

合计 **77 个会话**；冷启动首屏约 1.3s，暖缓存约 0.3s。

## 快速开始

```powershell
# 双击 start.cmd 也行：它会起服务并打开浏览器
node server.mjs        # 或 npm start
```

启动后打开 <http://127.0.0.1:7801>。

换端口：`$env:LOCAL_HUB_PORT = 7811; node server.mjs`。
换数据根目录：`CODEX_HOME` / `QODER_HOME` / `WORKBUDDY_HOME` / `DSH_HOME`；
DSH 的接口地址：`DSH_HUB_URL`（默认 `http://127.0.0.1:52749`）。

## 页面能做什么

页面是一条**分层主干 + 分支**的画布，不是表格：

- **四条平台主干**自上而下：DSH / Codex / Qoder / WorkBuddy，每条主干头上有总数与在跑数，中间一条细分隔线。
- 主干上挂着**会话卡片**（分支）：状态点、平台标签、标题、计数、状态与最后活动时间。
- 卡片右侧是**流程节点**：由虚线串起来的一条链，就是这次执行的过程。节点内容按平台给：
  - Codex：`开始 → 工具 → 结果 → 消息 → 完成`
  - Qoder：计划项（完成/进行/待办）或最近几条对话
  - DSH：agent（运行中/已收工 · 轮次）+ 团队任务
  - WorkBuddy：token 用量、实时 trace
- 顶部平台胶囊（全部 / DSH 3 / Codex 11 / Qoder 17 / WorkBuddy 46）、状态筛选、搜索、每平台条数上限（默认 8，可切「显示全部」）。
- **「⚠ 需要关注」**：一眼看到没做完或被打断的活。红色胶囊显示总数，点一下只看这些；卡片上带 `中断/失败`、`阻塞`、`停滞`、`未完成` 角标，鼠标悬停看原因，点开抽屉顶部有完整原因列表。标签标题也会变成 `(N) 本地集线器`。
- 点卡片或任意流程节点 → 右侧显示该会话的逐条执行记录。
- **实时推送**：服务端 `fs.watch` 监听四家的数据目录，变化后去抖 500ms 重建并推给页面（SSE `/api/stream`）；内容没变不推送。页头显示 `● 实时`，断线时自动降级为 15 秒轮询并显示 `○ 轮询（实时连接断开）`。
- 从平台把内容写进磁盘，到页面更新，通常 **0.5–2 秒**；拿不到模型逐字流式输出的 token（平台不会把半截内容落盘）。

### 什么会被判为「需要关注」

| 平台 | 判据 | 级别 |
|---|---|---|
| Codex | 最后一轮以 `turn_aborted` 收尾 | `failed` 中断/失败 |
| Codex | 有轮次但没有 `task_complete`，且已不在运行 | `unfinished` 未完成 |
| Codex | 标记运行中，但 20 分钟没有新写入 | `stale` 停滞 |
| Qoder | 计划项里有 `failed` | `failed` |
| Qoder | 计划项未全部 `completed`（30 分钟无写入升级为 `stale`） | `unfinished` |
| DSH | 任务被依赖阻塞（pending 且 ready=false） | `blocked` 阻塞 |
| DSH | 进行中任务的负责人没在跑 | `stale` |
| DSH | 有任务待认领 / 会话已停但任务没做完 | `unfinished` |
| WorkBuddy | 会话 `error` / `terminated` | `failed` / `unfinished` |
| WorkBuddy | `active` 但 20 分钟无更新（否则算未完成） | `stale` / `unfinished` |

排序规则：级别越高越靠前（failed > blocked > stale > unfinished），同级别按最后活动时间。

## API

| 路由 | 说明 |
|---|---|
| `GET /` | 页面 |
| `GET /api/health` | 存活与端口 |
| `GET /api/platforms` | 各适配器是否可用、数据根目录、诊断细节 |
| `GET /api/sessions[?platform=codex]` | 所有平台（或单个平台）的会话列表 + 每平台计数 + `attentionCount` / `attention` |
| `GET /api/attention` | 只返回需要关注的会话：`{ count, items: [{ platform, id, title, level, reasons, updatedAt }] }` |
| `GET /api/stream` | SSE：`event: sessions` 推送完整快照（内容变化时），`: ping` 每 20 秒保活 |
| `GET/POST/DELETE /api/sources` | 读取 / 新增 / 删除自定义来源（写入 `sources.json`） |
| `GET /api/detect` | 扫描本机常见对话目录，返回可一键接入的候选 |
| `GET /api/session?platform=<id>&id=<sessionId>` | 单个会话 + 最近事件 |

统一会话结构（节选）：

```json
{
  "platform": "codex",
  "id": "01a1f989-…",
  "title": "帮我看一下我的 multism 四人表决器有什么问题",
  "cwd": "C:\\Users\\24451\\Documents\\Codex\\2026-11-20\\new-chat",
  "status": "completed",
  "updatedAt": 1793000000000,
  "counters": { "turns": 2, "tools": 21, "messages": 4, "events": 162 },
  "usage": { "input_tokens": 1073954, "cached_input_tokens": 1013632, "output_tokens": 4065 },
  "lastActivity": { "at": 1793000000000, "kind": "turn-end", "text": "执行完成" }
}
```

## 各平台适配器读什么

### DSH（`adapters/dsh.mjs`）

优先调运行中 DSH 里 Agent 工作台插件的接口：`/api/workbench/snapshot`（roots、agents、team tasks）与 `/api/workbench/detail?id=`（最近输出）。DSH 没开或接口不可用时，退回扫描 `~/.dsh/sessions/<工作区>/<sessionId>/session.v4.jsonl.zstd` 的 mtime/size，只用文件名与时间给出一行。
状态：任一 agent 在跑 → `running`；所有任务完成 → `completed`；5 分钟内有写入 → `recent`；其余 `ended`。

### Qoder（`adapters/qoder.mjs`）

`projects/<encoded-cwd>/<sessionId>.jsonl` 是对话转录：`workspace-directories` 给目录、`runtime-config` 给模型、`last-prompt` 给标题、`user`/`assistant` 给消息与工具调用数。`tasks/<sessionId>/*.json` 是计划项（`subject/status/blockedBy`），有 `in_progress` 即判为运行中，全部 `completed` 判为已完成。

### WorkBuddy（`adapters/workbuddy.mjs`）

`workbuddy.db` 只读：`sessions`（标题、目录、状态、时间、模型）、`session_usage`（已用 tokens / 上下文大小）、`automation_runs`（自动化执行结果）。`traces/<pid>/*.jsonl` 的 `trace_start` 提供实时 trace（`status: running`、span、token），10 分钟内有更新的才算活着（避免崩溃进程的僵尸 trace）。

### Codex（`adapters/codex.mjs`）

| 数据 | 来源 | 用途 |
|---|---|---|
| 转录 | `~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl` | 轮次、工具、消息、最后动作、事件时间线 |
| 会话目录表 | `~/.codex/sqlite/codex.db` → `local_thread_catalog` | 标题、工作目录、模型、创建/更新时间 |
| 活跃轮次 | 同一数据库 → `active_chat_turns`（`observed_at_ms`） | 判定“运行中” |

数据库一律 `readOnly: true` 打开；读失败就降级为“只看转录”，不影响页面。

事件字段映射（`rollout` 每行 `{timestamp, ordinal, type, payload}`）：

| 原始 | kind | 文本 |
|---|---|---|
| `session_meta` | `session` | 会话开始 |
| `turn_context` | `turn` | 轮次 + cwd |
| `event_msg`/`task_started` | `turn-start` | 开始执行 |
| `event_msg`/`task_complete` | `turn-end` | 执行完成 |
| `event_msg`/`turn_aborted` | `abort` | 轮次中断 |
| `event_msg`/`token_count` | `usage` | 输入/缓存/输出/合计 tokens |
| `response_item`/`message` | `message` | `你：…` / `助手：…`（system/developer 记为 `instructions`） |
| `response_item`/`function_call`·`custom_tool_call` | `tool` | 工具名 + 参数 |
| `response_item`/`*_output` | `tool-result` | 结果片段 |
| `response_item`/`reasoning` | `reasoning` | 思考片段 |

状态判定顺序：

1. `active_chat_turns` 里该线程的 `observed_at_ms` 在 30 分钟内 → `running`
2. 最后一个轮次以 `turn_aborted` 结束且未完成 → `failed`
3. 已出现 `task_complete` → `completed`
4. 10 分钟内有写入 → `recent`
5. 其余 → `ended`

## 自定义来源（把你的 agent 接进来）

除了四家内置平台，任何能落成文件的对话都能接进来，每个来源就是画布上的一条新主干。点右上角 **「＋ 来源」**：

| 类型 | 用法 | 适合 |
|---|---|---|
| `jsonl` | 填一个文件、目录或通配符（`D:\agent\logs\*.jsonl`）；**一个文件 = 一个会话** | 自建 agent、脚本日志、导出的转录 |
| `json` | 一个 `.json` 文件，内容为数组 / `{messages:[]}` / `{events:[]}` | 一次性导出的对话 |
| `hub` | 填另一个 local-hub 的地址（如 `http://192.168.1.9:7801`），把它的会话合并进来 | 多台机器、多实例汇总 |

事件字段自动识别：时间取 `time / timestamp / ts / at / created_at`，角色取 `role / type / event / kind`，正文取 `text / content / message / delta / output`（content 为块数组时自动拼接文本）。文件带 BOM 也能读。

弹窗里的 **「自动发现」** 会扫描本机常见对话目录（Claude Code、Cursor、Continue、Gemini CLI、Aider），点一下就把路径填好。

保存后配置写在仓库根目录的 `sources.json`：

```json
{
  "version": 1,
  "sources": [
    { "id": "my-agent", "label": "我的助手", "type": "jsonl", "path": "D:\\agent\\logs\\*.jsonl" },
    { "id": "other-pc", "label": "另一台机器", "type": "hub", "url": "http://192.168.1.9:7801" }
  ]
}
```

- `id` 只能是小写字母/数字/连字符，且不能占用内置名（`dsh`、`codex`、`qoder`、`workbuddy`）。
- 也可以直接手改 `sources.json`，保存后 4 秒内自动生效（文件被监听）。
- **仍然只读**：本地文件只读，远程 hub 只用 GET；`hub` 类型请求会带 `?nocustom=1`，避免两个集线器互相递归。

## 配置备份（本地快照 + 云目录）

- 每次新增/删除来源，自动在 `backups/` 留一份 `sources-<时间戳>.json`，只保留最近 20 份。
- 「＋ 来源」弹窗底部可设“云目录”（例如 OneDrive 文件夹）；设好之后每次备份会同时写一份 `local-hub-sources.json` 进去。本机默认已指向 `C:\Users\24451\OneDrive\local-hub-backup`。
- 手动备份：弹窗里的「立即备份」，或 `POST /api/backup`；查看最近快照：`GET /api/backup`。
- `sources.json`、`config.json`、`backups/` 都不进 git（含本机路径，已在 `.gitignore`）。
- 设计取舍与后续计划见 [ROADMAP.md](ROADMAP.md)。

## 目录结构
```
local-hub/
  server.mjs              无依赖 HTTP 服务 + 路由 + 适配器编排
  adapters/dsh.mjs        DSH：优先调 Agent 工作台接口，退回磁盘日志
  adapters/codex.mjs      Codex：rollout 转录解析 + sqlite 只读（catalog/active turns）
  adapters/qoder.mjs      Qoder：projects 转录 + tasks 计划项
  adapters/workbuddy.mjs  WorkBuddy：sqlite 只读 + traces 实时 trace
  public/index.html       单页界面（无构建、无 CDN）
  start.cmd               双击启动并打开浏览器
  package.json            只有 scripts.start
```

## 加下一个平台

1. 新建 `adapters/<name>.mjs`，导出 `{ id, label, probe(), listSessions(), readSession(id) }`。
2. `probe()` 返回 `{ available, root, detail }`；不可用时页面不会显示它的数据。
3. `listSessions()` 返回统一结构（字段见上）；`readSession(id)` 返回 `{ session, events }`。
4. 在 `server.mjs` 里 `import` 并加进 `adapters` 数组。

**还值得补的**：WorkBuddy 的对话正文存在它自己的库里（本适配器只读元数据与用量），要正文得再逆向它的表结构；DSH 只在工作台插件在线时才有 agent/任务视图，插件不在就只能看日志。

## 已知限制（当前骨架）

- **全量重解析**：转录文件变化时整份重新解析（按文件大小 + mtime 缓存）。全平台首次约 1.3s（Qoder 749ms 最重），暖缓存约 0.33s；会话再多要改成按偏移增量读。
- **只有转录的会话不可见事件**：`local_thread_catalog` 里存在但找不到 rollout 文件的线程只显示标题与时间，计数为 0，详情里会给出说明。
- **不是流式**：内容落盘后才可见，通常有 0.5–3 秒延迟；模型正在生成的 token 拿不到。
- **格式随平台版本变**：认不出的记录类型会原样显示 kind，不会让整页报错，但可能需要跟着版本补映射。
- **单用户本地**：只绑 `127.0.0.1`，没有鉴权；不要改成对外监听，日志里有完整代码路径与命令。
