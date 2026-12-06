# local-hub

**工作观察台：在分支树上查看多个 Agent 的对话、计划、结果与待办。**

`local-hub` 读取 DSH、Codex、Qoder、WorkBuddy 的本机会话，也接收外部 Agent 主动上报的消息。它提供 Electron 桌面工作观察台和浏览器看板：桌面版以横向分支树为主要界面，可以从对话卡片延伸本地计划，记录后续问答并跟进结果。

读取器不改动原平台的对话文件；观察台会保存自己的计划、处理标记、动态日志与外部上报数据。它负责观察和整理，保存计划不会自动向 Agent 下达任务。

[English](README.md) · [更新记录](CHANGELOG.md) · [通用 Agent 接入](docs/agent-integration.md)

## 它解决什么

同时开几个 agent 工作时，你会在标签页之间来回找：到底谁还在跑、谁上一轮被打断了、哪个问题问了没人回。`local-hub` 用一块屏回答这件事，外加一个红色数字。

- **各工作台独立总览**：每个平台展示运行与关注状态，点击进入其全部会话、历史与分支。
- **分支树为主界面**：保持卡片间距，支持平移、缩放、查看全树、小地图，以及页面与侧栏切换；动态区与主对话区可拖动调整高度。
- **计划 → 问答结果 → 新计划**：从会话、计划或结果卡片创建计划分支；设为当前计划后，该来源会话后续被观察到的新问答归入计划。卡片按创建顺序排列，消息更新不会重新排序。
- **历史与每轮留痕**：搜索历史会话，在详情中查看问答时间线；卡片展示问题、最近回复、状态和“我的下一步”。WorkBuddy 已支持读取本地对话正文，并区分过程记录与回复。
- **待我处理**：旧历史首次作为基线，后续新完成或更新的结果进入待处理；可手写下一步并标记当前结果已处理，新消息不会覆盖手写事项。
- **实时动态与完工提醒**：文件监听、SSE 与轮询兜底；动态按游标补齐、去重并持久保存。后台完工显示汇总、侧栏数字和系统通知（受系统通知设置影响）。
- **接入其他 Agent**：支持专用 HTTP 上报接口、JSONL / JSON 文件来源及其他 local-hub 实例；外部工具需提供可读取数据或主动上报。

## 桌面版怎么用

1. 在“运行与关注”中选择工作台，再选择当前主会话；需要找旧对话时切换“历史对话”。
2. 在想延伸的卡片上点“＋计划分支”，填写计划名称、改动内容、步骤与验收条件，勾选“设为当前计划”并保存。
3. 回原 Agent 继续对话。观察台将该来源会话后续的新问答整理成计划下的结果卡片；旧记录和已归属其他计划的结果不会因切换计划搬家。
4. 可从结果卡片继续创建新计划，也可暂停归入。删除计划只移除本地计划卡片，保留后续记录、维持创建顺序，并可撤销；不会删除原始对话。
5. 使用“查看全树”和小地图掌握全貌；“展开为页面”放大工作区，“恢复侧栏”返回侧边。

计划是本机组织关系，真实会话分支只按来源明确的父子关系连接；找不到父节点或关系异常的会话单独分区。不同来源会话不会按语义自动猜测归属。详见[计划分支说明](docs/plan-workspace.md)。

## 快速开始

从源码运行需要 **Node.js ≥ 22.5**（通过 `node:sqlite` 只读访问 Codex / WorkBuddy 数据库）。

### 桌面工作观察台

在仓库目录执行：

```sh
npm ci
npm run desktop
```

Windows 安装包可用 `npm run dist:win` 构建，输出在 `release/`。桌面版使用 Electron，会启动或连接兼容的本机观察服务。当前桌面后台仍需要可用的 Node.js，可通过 `LOCAL_HUB_NODE` 指定其可执行文件。

### 浏览器看板 / HTTP 服务

只运行服务不需要安装 npm 依赖：

```sh
node server.mjs        # 打开 http://127.0.0.1:7801
```

- Windows：双击 `start.cmd`（有窗口、能看日志）或 `run-hidden.vbs`（后台，日志进 `hub.log`）。
- macOS / Linux：`./start.sh`。

浏览器入口提供会话看板、来源配置、手机访问与推送设置；本文的本地计划卡片、桌面分支树、侧栏和原生完工提醒属于 Electron 桌面版，两个界面并不完全相同。

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `LOCAL_HUB_PORT` | `7801` | 端口 |
| `LOCAL_HUB_HOST` | `127.0.0.1` | 监听地址；改成非本机地址**必须**配 `LOCAL_HUB_TOKEN` |
| `LOCAL_HUB_TOKEN` | （空） | 访问口令；带 `?token=` 打开一次就会存成 cookie |
| `CODEX_HOME` / `QODER_HOME` / `WORKBUDDY_HOME` / `DSH_HOME` | `~/.codex` … | 数据根目录 |
| `DSH_HUB_URL` | `http://127.0.0.1:52749` | DSH Agent 工作台接口 |
| `LOCAL_HUB_SOURCES` | `./sources.json` | 自定义来源清单 |
| `LOCAL_HUB_DATA_DIR` | `~/.local-hub`（独立服务） | 动态日志与外部 Agent 数据目录；桌面自带后台使用 Electron userData 下的 `activity/` |

## 手机上看

同一个 Wi-Fi 即可，不经过云端：

```powershell
$env:LOCAL_HUB_HOST='0.0.0.0'
$env:LOCAL_HUB_TOKEN='设一个够长的口令'
node server.mjs
```

启动日志会打印手机该访问的地址，形如 `http://192.168.1.23:7801/?token=<口令>`。手机打开这一次之后会存 cookie，之后直接输地址、点主屏幕图标都能进。

页面带 `manifest.webmanifest` 和图标，**添加到主屏幕**后是全屏应用的样子，不是浏览器工具栏。

手机连不上时，用管理员 PowerShell 放行端口：

```powershell
New-NetFirewallRule -DisplayName "local-hub 7801" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 7801
```

在不可信网络里（咖啡厅、公司访客 Wi-Fi）别开端口，改用私有隧道：Tailscale，或 `cloudflared tunnel --url http://127.0.0.1:7801`。

### 手机打不开？按顺序查三件事

1. **服务是否监听在局域网地址**：`Get-NetTCPConnection -LocalPort 7801 -State Listen` 应该显示 `0.0.0.0`，如果是 `127.0.0.1` 就只有本机能访问。Windows 上直接用 `start-phone.cmd`——它会绑 `0.0.0.0`、首次生成随机口令存到 `phone-token.txt`，并打印所有可用地址。
2. **Windows 防火墙是否放行**：连的是「公用网络」时默认拦截，而且没有 7801 的规则。用管理员 PowerShell 执行一次：
   `New-NetFirewallRule -DisplayName "local-hub 7801" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 7801`
3. **手机是否和电脑在同一网络**：有些 Wi-Fi 开了“客户端隔离”，同网也互相访问不了。

上面三件做不到时（访客 Wi-Fi、没管理员权限、手机用的是流量），直接走隧道：双击 `start-tunnel.cmd`（需要目录里有 `cloudflared.exe`），它会以手机模式启动集线器并开一条 Cloudflare 临时隧道，打印出 `https://<随机>.trycloudflare.com`。第一次访问在后面加 `?token=<phone-token.txt 里的口令>`，之后靠 cookie。这个地址是公网可访问的，**口令必填**，且隧道每次重启地址都会变。

## 手机推送

有新情况时会主动发一条通知到你手机：会话失败、任务被阻塞、会话长时间没动静，默认还会在**会话跑完/停止**时提醒。配置入口在 **「＋ 来源」→ 推送**，改的是 `config.json`；保存后点「发一条测试」即可验证。

| 渠道 | 填什么 | 说明 |
|---|---|---|
| **ntfy** | `https://ntfy.sh/你的topic` | 手机装 ntfy App、订阅同名 topic，无需账号，可自建服务端 |
| **Bark** | `https://api.day.app/你的key` | 仅 iOS，key 在 Bark App 里看 |
| **企业微信机器人** | 群机器人 webhook 地址 | 国内免翻墙，企业微信群里加“机器人”即可 |
| **Telegram** | bot token + chat id | 找 `@BotFather` 建 bot，给它发条消息后用 `getUpdates` 拿 chat id |
| **自定义 webhook** | 任意地址 | 收到 `{ title, body, at, source }` 的 JSON，可接自己的系统 |

去重规则：同一条会话同一级别 30 分钟内只发一次；多条会合成一条消息（十件事一起失败也只响一次）。跑完提醒可以在表单里关掉。

**点通知直接跳到那条会话**：在表单里填上「手机访问地址」（`publicUrl`），每条推送都会带上该会话的链接——ntfy 用 `Click` 头、Bark / 自定义 webhook 收到 `url` 字段、企业微信用 markdown 链接、Telegram 用 HTML 锚点。页面认 `/?open=<平台>&id=<会话>`，打开就直接弹出这条会话的详情。

**每日汇总**：默认每天早上 9 点（可在表单里改时间或关掉）发一条昨日汇总——动过多少会话、完成 / 失败多少、按平台分布，以及还在等你的前五件事，每条都带同样的跳转链接。想立刻看效果就点「现在发汇总」（`POST /api/digest/test`）。

`config.json` 已在 `.gitignore` 里——webhook 密钥、bot token、手机地址都不会进仓库。

## 它读什么

| 平台 | 数据来源 | 粒度 |
|---|---|---|
| **DSH** | 运行中 DSH 的 `/api/workbench/snapshot`；插件不在线时退回 `~/.dsh/sessions/**/*.zstd` | agent、轮次、团队任务 |
| **Codex** | `~/.codex/sessions/年/月/日/rollout-*.jsonl` + `codex.db`（`local_thread_catalog`、`active_chat_turns`） | 消息、工具、token |
| **Qoder** | `~/.qoder-cn/projects/*/<sessionId>.jsonl` + `tasks/<id>/*.json` | 消息、计划项 |
| **WorkBuddy** | `~/.workbuddy/workbuddy.db`（只读）+ `projects/**/*.jsonl` + `traces/**/*.jsonl` | 会话元数据、问答正文、过程记录、用量与 trace |
| **自定义** | 你声明的任意文件 | 文件里有什么就显示什么 |
| **外部 Agent** | `POST /api/agents/ingest` 主动上报 | 消息、状态、明确的父子会话关系 |

SQLite 一律 `readOnly: true`，JSONL 只读，不改任何平台的文件。

## 接自己的 agent

### 主动上报（推荐用于自己的 Agent）

桌面右上角点击“接入 Agent”，复制接口地址和专用上报密钥。配置同时写入 `%APPDATA%/local-hub/agent-connection.json`（Windows 默认位置）；桌面服务端口可能变化，发送端应每次重新读取配置。

在仓库目录，用示例验证：

```sh
node examples/report-agent.mjs examples/agent-payload.json
```

示例会写入一条演示会话。实际使用时修改 payload 中的 Agent、会话和消息 ID，并为同一会话持续递增 `sequence`；重试使用相同序号。服务接收后持久保存，再通过现有动态通道更新工作台、分支树和历史。

上报密钥仅用于写入，不能代替查询用的服务口令；多个外部 Agent 共用它，适合可信工具，不提供租户隔离。只有接口并不等于已接通所有软件：其他 Agent 需要插件、hook 或日志桥接器调用它。详见[协议、限制与示例](docs/agent-integration.md)。

### 读取文件或另一个工作台

页面点 **「＋ 来源」**，或把 `examples/sources.example.json` 复制成 `sources.json` 再改：

```json
{
  "version": 1,
  "sources": [
    { "id": "my-agent", "label": "我的助手", "type": "jsonl", "path": "D:\\agent\\logs\\*.jsonl" },
    { "id": "other-pc", "label": "另一台机器", "type": "hub", "url": "http://192.168.1.9:7801" }
  ]
}
```

- `jsonl`：一个文件 = 一个会话；字段自动识别（时间 `time|timestamp|ts|at`、角色 `role|type|event|kind`、正文 `text|content|message|delta|output`），带 BOM 也能读。
- `json`：单个文件，内容为数组 / `{messages:[]}` / `{events:[]}`。
- `hub`：合并另一个 local-hub，详情走代理；请求带 `?nocustom=1`，两个集线器不会互相递归。

「自动发现」会扫 Claude Code、Cursor、Continue、Gemini CLI、Aider 的目录，点一下自动填路径。

## 接口

| 路由 | 作用 |
|---|---|
| `GET /api/sessions[?platform=&nocustom=1]` | 会话列表 + 每平台计数 + `attention` |
| `GET /api/session?platform=&id=` | 单个会话 + 最近事件 |
| `GET /api/tree[?platform=&nocustom=1]` | 标准化的真实会话分支树；本地计划由桌面端叠加 |
| `GET /api/attention` | 只看需要处理的会话 |
| `GET /api/stream` | SSE：`sessions` 更新快照，`activity` 通知增量动态 |
| `GET /api/events?after=<游标>&epoch=<日志代号>` | 动态补齐、去重与保留范围缺口信息 |
| `GET /api/agents/connection` | 获取上报协议、路径及专用密钥，遵循服务访问鉴权 |
| `POST /api/agents/ingest` | 使用专用 Bearer 密钥上报外部会话、消息与状态 |
| `GET/POST/DELETE /api/sources` | 管理自定义来源 |
| `GET /api/detect` | 本机可接入的对话目录候选 |
| `GET/POST /api/config`、`GET/POST /api/backup` | 备份目录与 `sources.json` 快照 |

## 数据保存与访问控制

- 默认只监听 `127.0.0.1`；本机服务可不设口令，监听非本机地址必须设置 `LOCAL_HUB_TOKEN`。常规 API 支持 Bearer / cookie 鉴权，上报接口另用专用密钥。
- 原平台 SQLite 与转录文件只读；观察台不修改 Agent 的源会话，也不代发执行指令。
- 桌面 IndexedDB 保存计划、草稿、手写事项、处理标记与已读问答缓存，并迁移旧 localStorage 数据。清除应用数据会清除这些本地记录。
- 后台 `activity.json` 保存动态与游标，`external-agents.json` 保存外部上报内容及密钥；Windows 桌面默认放在 `%APPDATA%/local-hub/activity/`。这些是观察台自己的可写数据。
- `sources.json`、`config.json` 与 `backups/` 用于来源、推送配置与配置备份，已被 Git 忽略。个人对话、接入配置和密钥不要提交到仓库。

技术栈为 Node.js HTTP / SSE、平台适配器、Electron、原生 JavaScript / CSS / SVG 和 IndexedDB。内容变化用快照 hash 与消息指纹检测；只有变化的会话才读取动态详情，WorkBuddy 转录支持增量读取。参见[架构说明](docs/observation-architecture.md)、[动态补齐](docs/live-activity.md)和[完工提醒](docs/completion-notifications.md)。

## 限制

- **不是逐字输出流**：更新速度取决于源平台落盘或主动上报，以及观察服务刷新；不承诺固定延迟。
- **不是完整备份**：适配器有读取窗口，动态日志保留最近 5000 条；源端已删除或未读取的消息可能无法补齐，缺口会提示。
- **计划归属按观察记录判定**，不理解任务语义，也不会自动在原平台创建 Agent 分支。
- **完工不等于验收通过**：“已结束”也不等于明确完成。系统完工通知需程序保持运行；退出期间不会监测，重启不补发停机期间的系统完工通知。
- **状态不代表在线证明**：外部 Agent 停止上报后仍显示最后状态与时间。WorkBuddy 正文需要本地转录文件可读取，私有格式变更可能影响解析。
- **大树仍有规模限制**：布局保持卡片间距并裁剪屏外绘制，但仍创建全部节点 DOM，尚非无限规模虚拟列表。

## 开发与验证

```sh
npm run check
npm test
npm run test:desktop
```

前两项为语法和自动化测试；最后一项需要已安装 Electron 及可用桌面环境。

## 路线

见 [ROADMAP.md](ROADMAP.md)：AI 自动识别字段映射、配置备份、跨机 hub 鉴权三条决策与触发条件。

## 许可

MIT，见 [LICENSE](LICENSE)。

English: [README.md](README.md)
