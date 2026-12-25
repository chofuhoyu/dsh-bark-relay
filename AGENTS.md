# AGENTS.md — dsh-relay-server

## 预览交付

用户可见的改动必须带一个可运行的 relay preview 场景，和改动一起提交。共享的网关、fake DSH、
控制页和场景扫描器在 `preview/` 永久保留；场景在 `preview/scenarios/<id>/` 也永久保留。

- `npm run preview -- --scenario <id>` 启动一个场景；没有 `--scenario` 时只启动控制页。
  `/__preview?scenario=<id>` 是另一种显式激活方式。不得自动加载、自动选择或把旧场景叠加到
  当前场景上。
- 场景存在不等于场景生效。列举场景只读 `scenario.json`；只有选中场景才 import 它的入口模块，
  并且每次激活都创建隔离的数据库和 fake DSH，不复用旧场景的运行状态。
- 预览必须运行真实 relay server 的 `src/` 与 `public/`，只伪造 DSH 一侧、会话数据和外部连接。
  预览网关只监听回环地址，使用隔离的 `.preview/` 数据和临时端口；不得读取 `data/`，不得连接
  远程 DSH，不得发真实请求或产生模型调用费用。
- 预览不属于生产：`preview/` 不进入 Docker 镜像，真实 server 不注册 `/__preview`，也不要为
  预览在生产 `src/` 中增加开关。浏览器通过预览网关注入预置管理员会话；服务端鉴权、CSRF、
  Origin 和会话校验必须保持生效。
- 场景库和 fixture 随仓库提交；旧的场景可以过期，更新或删除是一次显式维护改动。回归测试
  放在 `test/`，不得依赖 `preview/` 的场景库。新增场景只放在实际改动的行为上。
- 交付前启动并验证场景。最终回复给出命令、控制页 URL、场景 ID、目标链接、操作步骤、预期结果
  和实际验证。没有用户可见变化时说明为什么不需要场景。
