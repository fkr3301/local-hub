# local-hub

**把本机所有 AI 编程 agent 的会话，画在一张只读的画布上。**

DSH、Codex、Qoder、WorkBuddy 本来就会把对话写到磁盘。`local-hub` 只读这些文件——不写、不注入、不改它们的状态——然后把结果画成一块看板：一个平台一条主干，一次会话一张卡片，每一步执行一个分支。

![画布预览](docs/preview.svg)

## 它解决什么

同时开几个 agent 工作时，你会在标签页之间来回找：到底谁还在跑、谁上一轮被打断了、哪个问题问了没人回。`local-hub` 用一块屏回答这件事，外加一个红色数字。

- **主干 + 分支**：平台自上而下分层，会话是卡片，执行链（开始 → 工具 → 结果 → 消息 → 完成）是连起来的节点。
- **需要关注**：中断/失败、被阻塞、停滞、未完成，都会带红/橙角标，最严重的排最前，浏览器标签标题直接显示数量。
- **真·推送**：`fs.watch` 监听数据目录 + SSE 推送，新消息通常 1 秒内出现；页头显示 `● 实时`，断线自动退回轮询。
- **接自己的 agent**：任意 JSONL / JSON 转录，或另一台 `local-hub`，都能变成一条新主干。
- **零依赖**：纯 Node，无构建、无框架。

## 快速开始

需要 **Node.js ≥ 22.5**（读写 Codex / WorkBuddy 用的 `node:sqlite`）。不需要 `npm install`。

```sh
node server.mjs        # 打开 http://127.0.0.1:7801
```

- Windows：双击 `start.cmd`（有窗口、能看日志）或 `run-hidden.vbs`（后台，日志进 `hub.log`）。
- macOS / Linux：`./start.sh`。

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `LOCAL_HUB_PORT` | `7801` | 端口 |
| `LOCAL_HUB_HOST` | `127.0.0.1` | 监听地址；改成非本机地址**必须**配 `LOCAL_HUB_TOKEN` |
| `LOCAL_HUB_TOKEN` | （空） | 访问口令；带 `?token=` 打开一次就会存成 cookie |
| `CODEX_HOME` / `QODER_HOME` / `WORKBUDDY_HOME` / `DSH_HOME` | `~/.codex` … | 数据根目录 |
| `DSH_HUB_URL` | `http://127.0.0.1:52749` | DSH Agent 工作台接口 |
| `LOCAL_HUB_SOURCES` | `./sources.json` | 自定义来源清单 |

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
| **WorkBuddy** | `~/.workbuddy/workbuddy.db`（只读）+ `traces/**/*.jsonl` | 会话元数据、用量、实时 trace |
| **自定义** | 你声明的任意文件 | 文件里有什么就显示什么 |

SQLite 一律 `readOnly: true`，JSONL 只读，不改任何平台的文件。

## 接自己的 agent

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
| `GET /api/attention` | 只看需要处理的会话 |
| `GET /api/stream` | SSE，内容变化时推送 `event: sessions` |
| `GET/POST/DELETE /api/sources` | 管理自定义来源 |
| `GET /api/detect` | 本机可接入的对话目录候选 |
| `GET/POST /api/config`、`GET/POST /api/backup` | 备份目录与 `sources.json` 快照 |

## 安全模型

- 只监听 `127.0.0.1`，**没有鉴权**——不要把它暴露到网络。
- 只读：SQLite `readOnly`、文件只读打开、远程 hub 只用 `GET`。
- 自定义来源与备份只写仓库内的 `sources.json`、`config.json`、`backups/`。
- 这三个文件含本机路径，已加入 `.gitignore`。

## 限制

- **不是逐字流**：平台在一条消息完成时才落盘，通常 0.5–2 秒延迟。
- **WorkBuddy 没有对话正文**：只读元数据、用量与 trace。
- **私有格式会变**：认不出的记录原样显示类型名，不会让整页崩。
- **每次变化全量重建**：Qoder 最重（约 0.75s），按平台增量重建在路线图里。

## 路线

见 [ROADMAP.md](ROADMAP.md)：AI 自动识别字段映射、配置备份、跨机 hub 鉴权三条决策与触发条件。

## 许可

MIT，见 [LICENSE](LICENSE)。

English: [README.md](README.md)
