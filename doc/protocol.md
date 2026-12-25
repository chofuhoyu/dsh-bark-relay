# 中继协议

协议版本：`1`。HTTP 与 WebSocket 均在同一公开源下，生产环境只使用 HTTPS/WSS。中继的访问日志会把 `/s/<token>` 路径段脱敏为 `/s/<redacted>`，也会脱敏登录跳转 `next` 查询参数中的令牌；反向代理等其他入口的访问日志需在部署侧按敏感资料处理。本版在同一个协议号下追加了工作区目录、会话创建与中继端会话缓存；不兼容旧品牌前缀、旧格式令牌与旧 `/relay/<token>` 会话链接，生产数据库从空库开始。

## 身份与配对

### 一次性连接密钥

管理员通过 `POST /admin/api/keys` 生成 `dsh_relay_…` 密钥。中继只保存其 SHA-256 摘要、名称、有效期、使用状态与绑定实例。

### 设备配对

`POST /relay/_api/enroll`（JSON）：

```json
{
  "code": "dsh_relay_…",
  "publicKey": "<Ed25519 SPKI DER, base64url>",
  "pluginVersion": "0.3.0",
  "dshVersion": ""
}
```

实例名称来自连接密钥创建时填写的名称，接入请求不携带名称；旧的 `label` 字段会被忽略。

成功返回：

```json
{
  "ok": true,
  "instanceId": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "label": "办公室主机",
  "protocol": 1,
  "baseUrl": "https://dsh.ryohai.fun"
}
```

`instanceId` 是新配对的 26 字符 ULID（48 位 Unix 毫秒时间戳 + 80 位随机数，Crockford Base32 大写、无前缀、无连字符）；数据库中已有的实例 ID 仍作为不透明字符串保留。

密钥一次性使用；过期、已用、已撤销或错误返回 `401 invalid-key`。私钥只在 DSH 本机保存。

### 插件认证握手

连接 `wss://<host>/relay/_plugin/ws` 后：

1. 中继发送 `{"type":"challenge","protocol":1,"challenge":"<random>"}`。
2. 插件签名 UTF-8 字符串 `dsh-relay:1:<challenge>`（Ed25519，原始字节而非哈希），发送：

```json
{
  "type": "auth",
  "instanceId": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "signature": "<base64url>",
  "pluginVersion": "0.3.0",
  "dshVersion": ""
}
```

3. 中继验证实例状态为 `active` 且签名匹配登记公钥，成功后发送：

```json
{"type":"ready","instanceId":"01ARZ3NDEKTSV4RRFFQ69G5FAV","label":"办公室主机","protocol":1,"serverTime":1700000000000}
```

失败或超时关闭 WebSocket。服务器只在内存中保留当前实例连接；插件使用相同私钥重连即恢复其已有会话链接。
管理员在后台重命名实例后，中继以 `{"type":"notify","method":"instance.updated","params":{"label":"…"}}` 通知在线插件，插件应更新本机显示名称；重连时以 `ready.label` 为准。

## 中继内部消息

两个方向共用三种消息：

- `request`：`{"type":"request","id":"…","method":"…","params":{…}}`
- `response`：`{"type":"response","id":"…","ok":true,"result":{…}}` 或 `{"type":"response","id":"…","ok":false,"error":{"code":"…","message":"…"}}`
- `notify`：`{"type":"notify","method":"…","params":{…}}`

### 插件 → 中继请求

| 方法 | 参数 | 结果 |
| --- | --- | --- |
| `link.ensure` | `sessionId`, `title` | `url`, `token`, `sessionId`, `instanceId`, `generation`, `title` |
| `link.rotate` | `sessionId`, `title` | 同上，加 `previousRevoked: true`；旧令牌立即删除并关闭旧页面 |
| `instance.unpairSelf` | 无 | `{ok:true}`，随后插件连接被关闭 |

在统一的「会话」目录中选择已有会话时，中继确保 `(instanceId, sessionId)` 的链接存在（复用或新建），并像其他链接变化一样用 `link.changed` 通知插件。

一个 `(instanceId, sessionId)` 只有一个链接记录；重新申请返回同一 URL，重置会生成新令牌并将 `generation` 加一。会话令牌是 128 位 CSPRNG 随机数的固定 26 字符 Crockford Base32 大写编码（`0123456789ABCDEFGHJKMNPQRSTVWXYZ`，不含 I、L、O、U）。手工输入时大小写不敏感，O 归一化为 0、I/L 归一化为 1；归一化后必须匹配 `^[0-9A-HJKMNP-TV-Z]{26}$`。旧令牌不迁移，旧格式地址不解析。

### 中继 → 插件请求

| 方法 | 参数 | 结果 |
| --- | --- | --- |
| `catalog.list` | 无 | `{workspaces, otherSessions, createOptions?}`，见下 |
| `session.create` | `workspaceId`, `permissionPreset?`, `model?` | `{sessionId, title?, agentPreset?, permissionPreset?, model?}`。调用 DSH `sessionController.create` 在指定工作区创建全新会话，不携带当前上下文；可选地应用审查模式与模型 |
| `session.attach` | `sessionId` | `{view}`。首次调用建立 DSH 事件跟随流 |
| `session.history` | `sessionId`, `beforeSeq?`, `limit?` | `{messages, hasMore, oldestSeq}` |
| `session.answer` | `sessionId`, `pendingId`, `payload` | 审批 payload：`{outcome:'allowed-once'\|'rejected'}`；提问 payload：`{answers:[{id,selected,custom?}]}`。过期请求返回 `stale` |
| `session.permission` | `sessionId`, `preset` | `{currentValue, permission}`。对当前会话调用 `permissionPresets.setPreset`，只切换这个会话；预设必须是当前权限目录中的值 |
| `session.review.note` | `sessionId`, `callId`, `note`, `forward`, `locale?` | `{ok:true}`。转交 `dsh-auto-review-feedback` 的附言校验；`note-too-long`、`note-disabled`、`approval-not-pending` 等错误原样返回 |
| `session.review.delivery` | `sessionId`, `callId` | `{state:'pending'\|'delivered'\|'failed'}`；没有记录时返回 `not_found` |
| `session.review.annotations` | `sessionId`, `callId`, `locale?` | `{view}`。调用 `dsh-auto-review-feedback` 的按需批注接口；未请求时 `view` 为 `skipped`，请求后为 `loading` 或最终批注视图 |
| `session.message` | `sessionId`, `requestId`, `text`, `attachments`, `mode?` | `{accepted:true}`。`mode` 为 `queue`（默认，等当前轮次结束后发送）或 `steer`（强制插队到当前轮次下一步）；有未处理提问/审批时返回 `pending` |
| `session.queue.steer` | `sessionId`, `itemId` | `{ok:true}`。把仍在下一条队列中的消息提升为当前轮次的 steering；仅运行中且消息仍未开始时成功 |
| `upload.begin` | `sessionId`, `uploadId`, `name`, `size`, `kind`, `mediaType` | `{ok:true}` |
| `upload.chunk` | `sessionId`, `uploadId`, `data`（base64） | `{received}` |
| `upload.finish` | `sessionId`, `uploadId` | `{receiptId, attachment, kind, name, mediaType}` |
| `upload.cancel` | `sessionId`, `uploadId` | `{ok:true}` |
| `attachment.read` | `sessionId`, `attachmentId`, `kind` | `{kind,mediaType,name,dataBase64}` |

`session.message` 把附件 receipt 交给 DSH `sessionController.prompt`，模式为 `queue`，`requestId` 用于 DSH 自身的幂等去重。

`catalog.list` 返回 DSH 的工作区与会话摘要（调用 `workspaceRegistry.list()` 与 `sessionController.list()`），并在 0.6.5 起附带 `createOptions`：

```json
{
  "workspaces": [
    {
      "id": "<workspaceId>",
      "title": "项目标题",
      "path": "/abs/path",
      "sessions": [
        { "sessionId": "…", "title": "…", "updatedAt": 1700000000000, "running": false, "blank": false, "agentAvailable": true }
      ]
    }
  ],
  "otherSessions": [],
  "createOptions": {
    "permission": {
      "options": [
        { "value": "read-only", "name": "read-only" },
        { "value": "workspace-write", "name": "workspace-write" },
        { "value": "danger-full-access", "name": "danger-full-access" },
        { "value": "auto", "name": "auto", "description": "Auto review" }
      ],
      "defaultPreset": "workspace-write"
    },
    "models": {
      "default": { "provider": "deepseek-account", "model": "deepseek-chat", "reasoningEffort": "high" },
      "groups": [
        {
          "id": "deepseek-account",
          "name": "DeepSeek Account",
          "models": [
            {
              "id": "deepseek-chat",
              "name": "DeepSeek Chat",
              "reasoning": {
                "efforts": [{ "id": "low", "name": "Low" }, { "id": "high", "name": "High" }],
                "defaultEffort": "high"
              }
            }
          ]
        }
      ],
      "failures": []
    }
  }
}
```

插件过滤已归档会话、`origin` 为 `subagent` 或 `side` 的会话；工作区即使没有会话也会返回，以便在空工作区新建会话。`otherSessions` 是不属于任何工作区的可见会话。标题优先取 `title` 投影，缺失时退回 DSH 的实时标题或空字符串。

`createOptions.permission` 来自 DSH 的 `permissionPresets.catalog()`：`options` 是当前可切换的权限预设，过滤掉仅用于显示派生状态的 `custom`；`auto` 只在 DSH 实例加载了自动审查集成时出现，`defaultPreset` 是新会话的默认预设。`createOptions.models` 来自 `modelController.catalog()`：按提供方分组的可路由模型、模型支持的推理强度与默认选择，以及暂时失败的提供方摘要；字段在插件端和中继端都按长度与数量上限归一化。插件不支持或服务暂时不可用时该字段可以为空对象或省略，中继返回的目录会把旧插件的缺失 `createOptions` 归一化为 `null`。

`session.create` 的 `permissionPreset` 是 `createOptions.permission.options[].value` 之一，`model` 是 `{provider, model, reasoningEffort?}`。省略 `permissionPreset` 时由 DSH 在创建会话时填入自己的新会话默认权限（包括「始终自动审查」插件设置的默认值）；省略 `model` 时保留 DSH 的模型排班与默认模型。中继创建页默认不发送这两个字段，只有显式选择时才发送。插件在创建任何会话之前先确认预设存在于当前权限目录、`reasoningEffort`（若提供）属于所选模型，并用 DSH 的 `llm.resolveCallConfig` 预校验模型；随后调用 `sessionController.create({workspaceId})`，再对新会话调用 `permissionPresets.setPreset({sessionId, preset})` 与 `sessionController.selectModel({sessionId, provider, model, reasoningEffort?})`。`selectModel` 沿用 DSH 原生语义：设置该会话的后续请求使用所选模型，并在后台把它保存为之后新会话的默认模型；`setPreset` 只切换该会话。任一选择无效时不会创建会话（`bad_request`）；创建后应用失败返回 `apply_failed`（HTTP 409）并在消息中说明会话已创建但设置失败。

0.6.3 之前的 dsh-relay 插件不认识这两个方法，中继会把 `unknown_method` 映射为 `plugin_outdated`（HTTP 409），并在消息里说明实例的当前插件版本与需要升级到 0.6.3。0.6.3/0.6.4 仍支持工作区目录与只带 `workspaceId` 的新建会话，但目录没有 `createOptions`；中继的会话创建页据此提示升级到 0.6.5 才能选择审查模式与模型。

### 插件 → 中继通知

| 方法 | 参数 |
| --- | --- |
| `session.view` | `sessionId`, `view`：完整最新投影 |
| `session.streaming` | `sessionId`, `streaming: {attemptId,text,reasoning} \| null` |
| `session.history_error` | `sessionId`, `message` |

中继按 `sessionId` 与实例连接找到活动链接，把视图广播给该链接的全部页面。无浏览器时不推送。中继不持久化视图。

### 视图格式

```text
view = {
  sessionId, title, revision, running, streamingText, streamingReasoningText,
  messages: [
    { id, seq, time, role: "user"|"assistant", blocks: [
      { type: "text", text },
      { type: "reasoning", text },
      { type: "image", attachment: { attachmentId, mediaType, name?, bytes?, width?, height? } },
      { type: "file", attachment: { attachmentId, name, bytes? } }
    ] },
    { id, seq, time, role: "context",
      context: { kind, role: "inject"|"recall", form: "instructions"|"catalog"|"snapshot"|"notice"|"relay"|"recall"|null, label, summary? },
      blocks: [{ type: "text", text }] },
    { id, seq, time, role: "tool", callId?, name, arguments, result?, isError?, pending? },
    { id, seq, time, role: "system", kind: "error"|"notice", blocks: [...] }
  ],
  queue: [
    { id, placement: "queued"|"steering", blocks: [...] }
  ],
  todos: [{ content, status: "pending"|"in_progress"|"completed" }],
  stats: {
    session: { turns, steps, llmMs, toolMs, ttftMs, ttftSteps, decodeMs, decodeTokens },
    usage: { uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
    pressure: { pressureTokens?, projectedTokens?, contextWindow? },
    breakdown: { systemTokens, toolsTokens, messageTokens } | null
  },
  permission: {
    current, options: [{ value, name, description? }], defaultPreset
  },
  pending: [
    { id, kind: "approval", toolName, reason, callId?, createdAt, review? },
    { id, kind: "question", callId?, createdAt, questions: [{ id, question, detail?, header?, options?, multiSelect?, intent? }] }
  ],
  hasMore, oldestSeq
}
```

网页端用 `pending.callId` 找到对应工具消息，把待审批或待回答渲染为包含它的过程卡（标准等逐项档位为工具行）后的独立摘要卡；简洁档同时把原过程卡标为「已阻塞」；没有可匹配工具时归到最近的过程卡。新到的 pending 会自动打开占满视口的详情层；关闭详情不发送 `session.answer`，不清除 pending，返回会话后仍可编辑消息草稿，发送与附件添加仍受 pending 限制。点按摘要卡会重新打开同一详情层。详情层的允许 / 拒绝与问题提交放在圆角悬浮操作栏中，长工具参数或长问题列表滚动时仍留在视口内；卡片左缘的审批标记内缩为一个圆头竖条，不伸出卡片的圆角；收起详情后输入区的「查看请求」按钮也能重新打开它。

审批 `pending.review` 是 `dsh-auto-review-feedback` 提供的结构化快照：`{protocol:1, kind:'review'|'approval', sessionId, callId, toolName, reason:{raw?, displayReason?, reviewer?}, command?, translation, annotations, config}`。其中 `translation` 在完成前为 `loading`；`annotations` 在未请求时为 `skipped`，请求后为 `loading` 或最终结果，`config` 是该插件的公共配置。中继把它原样放入视图；会话页面始终用中继自己的网页审批卡渲染，不执行实例提供的浏览器包。审查快照先显示为阻塞详情里的单层审查卡，顶栏提供「全屏检查」；点按或把卡片拉到顶部后才渲染命令检查器并请求批注；命令检查器使用与本地插件相同的 shell 布局，在连接符后换行并为选项缩进。按需批注、附言与转交状态走下列 HTTP 路由：

- `POST /s/<token>/review/note`，JSON `{callId, note, forward, locale?}`：要求已登录统一账号与同源请求，转发为 `session.review.note`；响应沿用插件错误码。
- `GET /s/<token>/review/annotations?callId=…&locale=…`：转发为 `session.review.annotations`，返回 `{view}`；网页端在打开全屏检查器时按需请求，不在审批出现时预计算。
- `GET /s/<token>/review/delivery?callId=…`：转发为 `session.review.delivery`，返回 `{state}` 或错误。

`role: "user"` 只用于真实用户输入。DSH 以 `user/message` 记录的上下文注入（工作区指令、运行时上下文、技能目录、时间上下文等）按其 `source.kind` 标为 `role: "context"`，只携带折叠行所需的短标签与模型可见正文，网页端默认收起，展开后才显示原文。未知来源仍降级为上下文注入，不会伪装成用户消息。

`reasoning` 块保留助手的思考正文（去掉 provider 的 `<signature>` 包装）。默认简洁档把同一轮人类 Prompt 之间的推理、工具、上下文与阶段回复合并进一张「过程 / 正在工作」卡；展开后按原有顺序显示各项，点击单项再展开其正文。在标准、详细、完全展开三档中，推理以默认收起、可展开的「思考」区块呈现（折叠时只显示首行预览），流式的 `reasoning` 会随 `text` 一起推送并以「思考中」单行滚动预览保持收起；相邻的上下文注入消息则合并为「上下文注入 · N 条」一行。`queue` 来自 DSH `inbox` 投影及实时 `agent/inbox/spliced` 事件，只暴露 `next-turn` 的待发送消息与 `next-step` 中的人类 steering 消息；`todos` 来自 `todos` 投影与 `todo/write` 事件，并在下一次 `turn/start` 时清空。视图中不包含系统提示或工具参数之外的服务端内部信息。过长的工具输出在归一化时截断；历史可通过 `session.history` 分页。

`stats` 是 DSH 全日志统计投影的只读副本：`sessionStats` 提供轮次、已结束步数、解码耗时与输出 Token；`tokenUsage` 提供未缓存输入、输出、缓存读取和缓存写入四个互斥桶；`contextPressure` 提供最近请求压力、下一请求预估占用与上下文容量；`contextBreakdown` 提供系统提示词、工具定义与对话消息的启发式 Token 占比。网页端用单行状态条概括上下文占用、对话消息 Token、缓存命中率与解码速度；点击后弹出的详情面板先给出当前会话标题、运行状态、已加载消息数与会话 ID，再展开轮次/步数、解码明细、累计 Token 用量及上下文构成。缺失或尚未产生的字段不显示；数值直接写成紧凑形式，不加估算波浪号。插件在开场快照读取这些投影，并通过 `session.observeProjections` / `session.projections` 的带序号更新保持实时一致。

## 中继端会话缓存

中继在 SQLite 的 `session_snapshots` 表中按 `(instance_id, session_id)` 保存会话缓存（不保存附件原始字节）：

- 最新 `view` 中除 `messages` 外的元数据（`view_json`）、按 `seq` 排序并按消息 id 去重的已缓存消息（`messages_json`）、最老消息序号、是否已经到达会话历史起点（`reached_start`）、占用字节数与更新时间。
- 插件每次推送 `session.view` 通知后，中继在 250ms 内合并写入最新快照；`session.attach` 返回的视图立即写入。
- 每个会话最多保留最近 2000 条已缓存消息；超出时丢弃最旧的消息并把 `reached_start` 置为 false（表示历史仍未到起点）。

新浏览器连接时，中继在 `welcome` 之后发送缓存视图（如果有）：`view.cached: true`，`messages` 为最近 200 条已缓存消息（也可能更少），`pending` 为空数组，`streamingText` / `streamingReasoningText` 为空。`hasMore` 在还有更早缓存消息或尚未到达起点时为 true。DSH 实例在线时，随后会收到 `presence online` 与实时 `view`，页面再切回可交互状态。实例离线时缓存视图仍可展示，但所有写操作被禁用，`loadOlder` 的页面按钮也不能用于写操作。
- 浏览器发来 `history.more` 时，中继先按 `beforeSeq` 从缓存中取最接近的 60 条更早消息返回；没有可用缓存时再向插件请求 `session.history`，并把结果回填缓存。
- 「实例存储」的存储 API 读取每个实例缓存占用并可清理。清除缓存不影响实例、会话链接或 DSH 的原始会话；在下一次在线同步时缓存会重新建立。

## 会话网页

页面地址：`GET /s/<token>`。访问前必须拥有管理员账号的登录 Cookie（`dsh_relay_session`）：页面未登录会 302 到 `/?next=<原路径>`，`/s/<token>/*` 的 API 返回 `401 unauthorized`，WebSocket 握手同样需要该 Cookie 并返回 `401`。登录后回到原链接。路由会先归一化令牌；归一化后不是 26 字符规范 Crockford Base32 的值显示失效状态（页面 `404`，子路由 `404 invalid_token`，不会崩溃）。令牌不存在、已停用或所属实例已失效时保留 `404` / `410` HTTP 状态并返回同一个应用外壳，由客户端在会话视图内显示失效状态。旧 `/relay/<token>` 页面、API 与 WebSocket 都不再解析到会话（页面回落到统一外壳的 `404`，其余返回 `404`）。

登录状态与应用首页、会话创建页与管理路径（`/instances` 等）共用同一个账号与会话 Cookie，不需要每次打开会话重新登录。Cookie 为 `HttpOnly; Secure; SameSite=Lax; Path=/`，闲置 30 天失效、绝对有效期 90 天，活动会续期。常驻侧栏（窄屏为抽屉）复用 `/admin/api/remote/catalog` 接口获取实例、工作区与会话，并把当前实例的全部可见会话跨工作区平铺、按 `updatedAt` 从新到旧排列；`/new` 会话创建页复用同一份目录的 `createOptions` 提供工作区搜索、审查模式与模型选择器。会话页输入框左侧复用 view 里的 `permission` 提供当前会话的审查模式选择器，并通过下面的 `permission` WebSocket 消息切换。`/s/<token>` 与 `/`、`/new`、`/instances`、`/keys`、`/links`、`/storage`、`/audit`、`/settings` 共用同一个前端外壳和路由。

### 浏览器 WebSocket

连接：`wss://<host>/s/<token>/ws`。支持多条连接，同一链接的所有页面接收到相同广播。握手必须携带统一账号的 `dsh_relay_session` Cookie，未登录返回 401；归一化后格式不正确的令牌返回 404，已停用或所属实例失效的链接返回 410。

服务器消息：

- `welcome {protocol, sessionId, title, online, generation, displayMode, instanceId, instanceLabel}`
- `settings {settings: {displayMode: "compact"|"standard"|"detailed"|"verbose"}}`
- `presence {online}`
- `view {view}`
- `streaming {streaming: {attemptId,text,reasoning} | null}`
- `history {requestId, messages, hasMore, oldestSeq}`
- `action_result {requestId, ok, result?, error?}`
- `error {code, message}`
- `revoked {reason}`，随后连接以 4001 关闭
- `pong {at}`

浏览器消息：

- `{type:"ping"}`
- `{type:"answer", requestId, pendingId, payload}`
- `{type:"send", requestId, text, uploadIds, mode?}`（`mode` 为 `queue` 或 `steer`，缺省 `queue`）
- `{type:"queue.steer", requestId, itemId}`
- `{type:"permission", requestId, preset}`
- `{type:"history.more", requestId, beforeSeq}`

「工作步骤展示」是服务器端全局设置（`transcript_view`，默认 `compact`）。页面用 `POST /s/<token>/preferences` 提交 `{displayMode}`；中继写入 `settings` 表后向所有会话 WebSocket 广播 `settings`。`compact` 把整轮过程合并为一张卡片，`standard` 把过程逐项显示为单行，`detailed` 用两行工具卡，`verbose` 自动展开全部思考、上下文与工具详情；切换即时生效且所有会话共用。

每个操作使用客户端生成的 `requestId` 关联结果。重复回答会被插件识别为过期请求。多个页面可同时打开，第一个有效提交生效；其他页面由 `session.view` 刷新。插件通过一个独立的取消信号把「另一端已作答」传达给 DSH 自己的网页卡片；它不会中止工具调用或当前轮次。

发送、回答、强制插队和历史分页是幂等的：中继按 `(链接令牌, 操作类型, requestId)` 缓存已开始/已完成的结果，插件对 `session.message` 继续使用确定性的 DSH `requestId`。网页端在前台恢复、连接替换或确认超时时会用**相同的 requestId 和载荷**重放未确认操作；因此响应丢失不会让界面永久停在「发送中」，已接受的消息也不会重复投递。重试上限用尽后界面停止转圈并明确提示结果未确认，草稿和附件仍可保留供核实后重试。

### 上传

先调用：

`POST /s/<token>/uploads/init`，JSON：`{name,size,kind:"image"|"file",mediaType}`，返回 `{id,chunkSize,expiresAt}`。

随后按顺序发送原始字节块（`application/octet-stream`）：

`POST /s/<token>/uploads/<id>?offset=<offset>`，返回 `{received,bytes}`。

完成：

`POST /s/<token>/uploads/<id>/finish`，返回 `{id,status:"ready",name,kind,mediaType,bytes,attachment}`。

取消：`POST /s/<token>/uploads/<id>/cancel` 或 `DELETE /s/<token>/uploads/<id>`。

上传数据通过已认证的插件连接转发，临时记录只存在于内存并有超时清理。调用 `send` 时在 `uploadIds` 中传入已完成的上传 ID；中继将对应 DSH receipt 交给插件。未完成、已过期、属于别的链接的上传会被拒绝。

### 附件下载

`GET /s/<token>/attachments/<URL 编码的 attachmentId>?kind=image|file`

从当前会话视图中核实附件引用后，经插件读取 DSH 附件存储。图片以原始图片 MIME 内联返回；文件以 `application/octet-stream` 与 `Content-Disposition: attachment` 返回。两者均带 `nosniff` 和严格的 CSP；不缓存。

## 管理 API

所有管理 API 位于 `/admin/api/`。除 `bootstrap-state` 与通行密钥注册/登录的 options/verify 接口外，都需要管理员账号的登录 Cookie `dsh_relay_session`；除只读 GET 外，还必须带 `x-csrf-token` 并校验 `Origin`。统一应用的会话目录与各管理页面通过同一 Cookie 调用这些接口来列出实例/工作区/会话、打开或新建会话，以及管理实例、链接、存储和设置。

管理员认证只使用 WebAuthn 通行密钥。中继保存 credential ID、COSE 公钥、签名计数器、transports、设备类型与显示名称，从不接收私钥。每次 options 调用生成短时（5 分钟）且只能使用一次的 `flowId` 与挑战，验证响应后立即销毁。

注册/登录的 expected origin 与 RP ID 由请求的 `Origin` 推导（`checkOrigin` 只接受与当前 Host 或公开地址一致的同源页面）；无 `Origin` 时回退到 `public_url`，因此本地通过 `http://localhost` 首次设置时也无需先修改公开地址。

系统只配置一个管理员账号，默认名称为 `chofu`，角色为 `admin`；首次初始化时可设置名称，登录后可通过 `POST /admin/api/account/rename` 修改。登录页固定显示当前管理员名称且不可编辑或选中，客户端登录时自动提交该名称并由服务端校验；所有页面（包括 `/s/<token>` 会话深链）共用这一个账号、同一张 Cookie 与同一套会话记录。修改名称不改变通行密钥与现有登录会话，旧名称立即无法用于登录。登录 Cookie 设置 `HttpOnly; Secure; SameSite=Lax; Path=/`，闲置 30 天失效、绝对有效期 90 天，页面访问与 API 调用会顺延闲置时间。

- 状态：`GET /admin/api/bootstrap-state` → `{setupRequired, authenticated, passkeyCount, username, publicUrl, version}`（`username` 为当前管理员名称，尚未初始化时为 `chofu`）
- 首次登记通行密钥：`POST /admin/api/setup/passkey/options {code, username}` → `{flowId, options}`（`username` 省略时使用当前管理员名称或 `chofu`，空值或超过 32 个字符返回 422）；浏览器 `navigator.credentials.create(options.publicKey)`；`POST /admin/api/setup/passkey/verify {flowId, response}` → 创建或改名管理员账号、建立登录会话并 `Set-Cookie`
- 通行密钥登录：`POST /admin/api/login/passkey/options {username:"当前管理员名称"}` → `{flowId, options}`（管理员名称不存在或与当前账号不一致返回 401）；`POST /admin/api/login/passkey/verify {flowId, response}` → 建立登录会话并 `Set-Cookie`
- 当前状态：`GET /admin/api/me` → `{authenticated, csrf, passkeyCount, username, role}`、`GET /admin/api/overview`
- 管理员名称：`POST /admin/api/account/rename {username}`（需要 CSRF）→ `{ok, username}`，记录 `admin.renamed` 审计事件
- 通行密钥管理：`GET /admin/api/passkeys`、`POST /admin/api/passkeys/options`、`POST /admin/api/passkeys {flowId,response,name?}`、`POST /admin/api/passkeys/rename {id,name}`（设置页的「重命名」对话框；只改显示名称并记录 `admin.passkey_renamed` 审计事件）、`POST /admin/api/passkeys/delete {id}`（至少保留一个登录通行密钥）
- 会话目录：`GET /admin/api/remote/catalog?instanceId=…` → `{instanceId,label,workspaces,otherSessions,createOptions}`；`POST /admin/api/remote/open {instanceId,sessionId,title?}` → `{url,token,…}`；`POST /admin/api/remote/create {instanceId,workspaceId,permissionPreset?,model?:{provider,model,reasoningEffort?}}` → `{sessionId,url,token,…}`。中继会校验模型对象的 `provider`/`model` 完整且 `reasoningEffort` 为字符串（否则 `400 bad_request`），把选择写入 `session.created` 审计详情，并原样转发给目标插件。实例离线时返回 `503 offline`。
- 会话存储：`GET /admin/api/storage` → `{total, database, instances:[{id,label,status,online,sessionCount,messageCount,bytes,lastUpdatedAt,sessions:[…]}]}`；`POST /admin/api/storage/clear {instanceId?, sessionId?, all?}` → `{ok,removed,bytes}`
- 实例：`GET /admin/api/instances`、`POST /admin/api/instances/rename`、`POST /admin/api/instances/delete {id}`。删除实例会断开该实例的插件连接和打开的会话页面，并删除实例记录、已使用的连接密钥、名下会话链接和会话缓存。
- 连接密钥：`GET|POST /admin/api/keys`、`POST /admin/api/keys/delete {id}`（仅未使用的邀请；已使用返回 `409 key_used`）、`POST /admin/api/keys/revoke`（兼容旧客户端）
- 会话链接：`GET /admin/api/links`、`POST /admin/api/links/reset`、`POST /admin/api/links/disable`
- 审计：`GET /admin/api/audit?search=&type=&limit=`
- 管理员会话：`GET /admin/api/sessions`、`POST /admin/api/sessions/revoke {id|others:true}`
- 设置：`GET|POST /admin/api/settings`（含 `transcript_view: "compact"|"standard"|"detailed"|"verbose"`）

旧版的 `/admin/api/setup`、`/admin/api/login`、`/admin/api/password` 与 `/admin/api/totp/*` 已移除并返回 404。启动时检测到旧 `admins` 表会删除旧密码/TOTP 数据、清空管理员会话并回到通行密钥初始化状态；实例、链接与会话缓存不受影响。

`GET /admin/api/live`（WebSocket）推送最新 `overview`；`GET /healthz` 只返回服务存活信息 `{ok: true, service: "dsh-relay-server"}`。
