# 通用 Agent 接入

打开观察台，点击右上角“接入 Agent”。会复制地址与专用上报密钥，并保存接入配置。桌面后台每次启动都会更新配置文件中的地址，外部工具应每次上报前读取它：
`%APPDATA%/local-hub/agent-connection.json`

该密钥仅能写入通用上报接口，不能读取其他会话。多个外部 Agent 共用此接入密钥，适合可信的本机工具，不是多租户隔离。不要把含密钥的配置提交到仓库。服务默认只监听本机，其他电脑接入需要另行部署可访问的服务。

## 最小接入

将 examples/agent-payload.json 复制到自己的工作目录，根据实际任务修改。运行：

`node report-agent.mjs payload.json`

也可以直接调用 `POST /api/agents/ingest`，请求头为 `Authorization: Bearer <接入密钥>`，JSON 格式见示例。Node 示例使用内置 fetch，需要 Node 18+。

- agent.id/name：稳定标识和工作台显示名称。首次上报自动创建工作台分区。
- session.id/title/status：稳定会话标识、标题和状态。status 支持 running/completed/waiting/blocked/failed/interrupted/ended/idle。
- session.parentId：可选，填写同一 Agent 下父会话的原始 ID，生成真实父子会话连线。
- sequence：同一会话严格递增的正整数。重试使用原序号；较旧或相同序号不会重复写入。客户端需自己保存序号，重启不要重新从 1 开始。
- messages：本次新增或更新的消息数组，可以为空（仅更新状态）。消息包含稳定 id、role、text，可选 at（毫秒时间戳）。相同消息 ID 更新原记录；不同 ID 追加。role 支持 user/assistant/tool/system。

完成任务时递增 sequence，将 status 改成 completed 并上报最终回复。观察台仅在观察到状态变化后发送完工提醒；初次导入已完成历史不批量提醒。

限制：每次请求最多 64 KiB、100 条消息；单条文本最多 30000 字符；单会话最多保存 10000 条消息，总计最多 2000 个外部会话。详情读取最近 400 条，原始已接收消息持久保存到 external-agents.json。超出限制时明确拒绝，不静默丢弃。

数据会进入工作台分区、历史、分支树和动态列表。原平台必须主动调用接口，或通过其插件、hook、日志桥接器上报。不会自动读取所有软件或云端账号；此接口也不会替外部 Agent 执行任务。停止上报后仍展示最后记录的状态和时间，不能据此认定 Agent 仍在线。

HTTP 上报成功意味着已落盘；界面随后通过现有实时通道更新。程序关闭时接口不可用，发送端应保留未送达消息并重试。
