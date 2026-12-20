# dsh-bark-reminder-relay

`dsh-bark-reminder-relay` 是 [dsh-bark-reminder](https://github.com/chofuhoyu/dsh-bark-reminder) 的交互式中继后端。它让 Bark 通知携带一条属于 DSH 会话的固定链接：打开链接即可查看实时会话、处理审批与提问（包括 DSH 原生跳过），并继续向 AI 发送文字、图片和文件。

- 一个 DSH 会话对应一条固定链接：`https://bark.ryohai.fun/relay/<会话令牌>`
- 每个 DSH profile 是一个独立实例，自带 Ed25519 身份；中继只保存公钥
- 管理后台位于 `https://bark.ryohai.fun/`，可查看在线情况、管理实例、生成一次性连接密钥、管理会话链接与审计
- 聊天记录与附件不保存在中继数据库；中继持久化的只有实例、链接、管理凭据与审计元数据
- 完整的讨论定稿见 [doc/roadmap.md](doc/roadmap.md)，协议说明见 [doc/protocol.md](doc/protocol.md)

## 本地运行

需要 Node.js 24 或更高版本（使用内置 `node:sqlite`）。

```sh
npm install
npm run cli -- bootstrap   # 在 data/ 中创建首个一次性初始化码
npm start                  # http://localhost:8787
```

首次打开 `/` 输入初始化码并设置管理员密码（至少 12 个字符）。打开管理后台 →「连接密钥」，填写实例名生成一次性 `dshk_…` 密钥，再在 DSH 的「设置 → Bark 提醒 → 中继连接」中输入中继地址与该密钥。实例名称只在这里填写一次：它属于连接密钥，并在接入后成为 DSH 实例的名称；之后可在管理后台重命名并同步回插件。

环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | HTTP/WSS 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | `./data`（容器内 `/data`） | SQLite、主密钥和初始化码目录 |

管理命令：

```sh
npm run cli -- status        # 汇总管理员、实例、链接与数据库状态
npm run cli -- bootstrap     # 尚未初始化时打印一次性初始化码
npm run cli -- reset-admin   # 重置管理员与所有管理会话，打印新的初始化码
```

`reset-admin` 不改变已登记的 DSH 实例和会话链接。持久卷丢失会导致实例、链接与管理员全部需要重新建立。

## 测试

```sh
npm test
```

测试覆盖：首次初始化、密码与 TOTP、CSRF、实例配对与 Ed25519 挑战认证、稳定会话链接、浏览器 WebSocket、审批/提问回答转发、附件上传与下载、管理员重置/停用链接、实例撤销、管理员会话与审计。

## 容器与部署

```sh
docker build -t ccr.ccs.tencentyun.com/ryohai/dsh-bark-reminder-relay:<tag> .
docker push ccr.ccs.tencentyun.com/ryohai/dsh-bark-reminder-relay:<tag>
```

容器内以 `node` 用户运行，数据位于 `/data`。应把它挂载到持久卷。

生产部署在 `tencent` 的 `/home/ubuntu/server`（对应本机仓库 [chofuhoyu/server](https://github.com/chofuhoyu/server)）：

- Compose stack：`stacks/bark-relay/compose.yaml`
- Traefik 按 `Host(bark.ryohai.fun)` 转发 `/`、`/admin/`、`/relay/` 与 `/healthz`
- TLS 使用现有 `le` 解析器，HTTP 自动跳转 HTTPS
- 不发布宿主机端口，只接入 `server_default` 网络
- 保留 Traefik 访问日志与完整请求路径
- 中继容器与命名卷 `server_bark_relay_data` 承载状态

首次部署后在服务器执行：

```sh
cd /home/ubuntu/server
docker compose exec bark-relay npm run cli -- bootstrap
```

将初始化码在 `https://bark.ryohai.fun/` 输入。初始化链接只显示一次；完成前不要暴露服务器 SSH 或容器执行权限。

### 备份

需要备份的是命名卷中的 `relay.sqlite`（以及 `master.key`、`master.key` 用于加密二次验证密钥）。推荐定期在容器停止或 SQLite 在线备份后复制 `/data/relay.sqlite*` 和 `/data/master.key`。聊天正文与附件不在中继中，由 DSH 自己的存储负责。

## 管理后台与安全

- 管理员密码使用 Argon2id；Cookie 为 `HttpOnly; Secure; SameSite=Strict; Path=/admin`
- 支持 TOTP 二次验证与一次性恢复码，管理 API 带 CSRF 校验，登录限流
- 会话链接是 bearer 能力，拿到链接即可操作对应会话；请把链接和访问日志当作敏感资料
- 可在 DSH 会话面板或管理后台重置链接；旧令牌立即失效并断开现有页面
- 连接密钥只能成功使用一次；私钥由 DSH 插件本机生成，中继只收到公钥
- 中继不记录聊天正文、上传文件内容、管理员密码、Cookie 或私钥

## 浏览器兼容

会话网页以 iPhone Safari 为主要使用场景，同时支持桌面 Safari、Chrome、Edge 和 Firefox 的现代版本。页面使用系统字体、自包含 CSS 与原生 ES 模块，不加载 CDN 资源；适配 `viewport-fit=cover` 安全区、横屏刘海和 16px 表单字号（避免聚焦自动缩放），并在从后台恢复页面时主动重建 WebSocket 与重新同步。触摸设备上回车只换行，发送由按钮触发；桌面键盘保留 Enter 发送、Shift+Enter 换行。iOS 键盘弹出时，页面只在文本输入聚焦期间把文档根高度钉到 `visualViewport.height`，让整页没有可被 Safari 推走的滚动范围；若 Safari 在尺寸回调前抢先滚动了页面，钉住后会立即把滚动位置复位到原点，并在钉住期间拦截任何文档滚动。由于 WebKit 只在键盘动画结束时更新 visualViewport，且动画过程可能出现短暂尺寸抖动，键盘释放高度和移除 Safari 遗留输入辅助栏采用稳定判定：只有在视口持续约 600ms 保持全高且未发生输入框上的指针/聚焦操作时，才让仍被 Safari 保留焦点的输入框失焦；任意再次点按或重新聚焦都会取消这一操作，避免第二次弹出键盘被误收起。视口写入经过动画帧合并和值缓存，只在实际高度/键盘状态变化时触发布局，并对消息滚动区与底栏使用 CSS containment 降低键盘动画期间的重排范围。

逐项显示过程的档位会同时把相邻的系统上下文注入合并成一条默认收起的「上下文注入 · N 条」，展开后再按来源查看原文，不计入用户气泡；底部可展开查看会话 TODO、待发送队列和逐条「强制插队」，运行中也可选择「排队发送」或「强制插队」。输入区下方是一条居中的单行状态条，按「上下文占用 → 对话消息 Token → 缓存命中率 → 解码速度」的优先级按当前设备宽度测量并选取能放下的条目；放不下的条目不会硬挤或出现省略号，只留下不可滚动的折角箭头提示可点按。数值直接写成紧凑形式，不加估算用的波浪号。点按后从底部滑出一张可下滑关闭的毛玻璃详情卡，先显示当前会话标题、运行状态、已加载消息数、会话 ID 和「工作步骤展示」全局偏好，再逐项展开轮次/步数、解码明细、累计 Token 用量及上下文构成；卡片按内容自适应到可用高度，不在区块中间裁断。展开/收起统一使用不带竖线的折角箭头，只有真正的滚动操作才保留带竖线的箭头。网页端用增量 DOM 更新保留输入框焦点、已展开内容和消息节点；桌面浏览器使用全宽顶栏/底栏和居中的内容列，不再把手机列夹在两侧留白之间。上传使用 `fetch` 原始字节分块，支持 iPhone 相册、相机与文件选择器，选择后立即上传，发送只等待已有的上传任务。

点击发送后输入区会立即清空，文字与图片以本地预览气泡先出现在会话历史底部，并显示「发送中」；确认后改为「已发送」，运行中的排队消息显示「已排队」并保留「强制插队」入口。服务端视图带回同一条用户消息时，本地气泡原位替换为权威消息且不再播放入场动画；本地图片预览会一直保留到服务端图片解码完成后再切换，避免整段消息和图片延迟闪现。发送失败或确认超时会把草稿与附件恢复到输入区。

助手的思考内容也随会话一起中继：逐项显示过程的档位里，历史消息中的思考块是默认收起的「思考」区块，折叠时显示首行预览，点开查看全文；正在生成的思考保持同样的折叠形态，以「思考中」单行滚动预览随流式分块更新。provider 的签名包装不会展示。

「工作步骤展示」是保存在中继 `settings` 表的全局偏好，有简洁、标准、详细、完全展开四档，默认简洁。简洁档把同一轮人类 Prompt 之间的思考、上下文注入、工具调用与阶段回复全部合并为一张「过程 / 正在工作」卡，未点开时只显示 Prompt 和最末一条助手回复，流式期间同样如此；点开卡片后可逐层展开思考、工具参数和 bash 结果。标准档把过程逐项显示为单行，详细档把工具调用显示为两行卡片，完全展开档自动打开所有思考、上下文与工具详情。切换时通过 WebSocket 的 `settings` 消息广播到所有会话页面并立即生效。

发送、回答、强制插队等操作带客户端 `requestId` 进入待确认队列。iOS 切到后台再回来或连接被替换时，网页端不会丢弃这些待确认操作；新 WebSocket 收到 `welcome` 后会用同一请求 ID 和载荷重放，中继的操作结果缓存与 DSH 的请求幂等共同保证不重复投递。心跳在 30 秒收不到任何服务端消息时主动重建连接，请求 15 秒没有确认会触发重连重放；重试耗尽后停止转圈并提示结果未确认，而不是永久显示「发送中」。

## License

MIT
