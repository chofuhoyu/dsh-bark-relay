import { createServer, request as httpRequest } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
])

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function stepsHtml(steps) {
  if (!steps?.length) return ''
  return `<ol class="steps">${steps.map(step => `<li>${escapeHtml(step)}</li>`).join('')}</ol>`
}

function scenarioCard(scenario, active) {
  const isActive = active?.scenarioId === scenario.id && !active?.error
  const href = `/__preview?scenario=${encodeURIComponent(scenario.id)}`
  return `<article class="scenario${isActive ? ' active' : ''}">
    <div class="scenario-head">
      <div><h2>${escapeHtml(scenario.title)}</h2><code>${escapeHtml(scenario.id)}</code></div>
      ${isActive ? '<span class="badge">当前场景</span>' : ''}
    </div>
    ${scenario.description ? `<p>${escapeHtml(scenario.description)}</p>` : ''}
    ${scenario.expect ? `<p class="expect"><strong>预期：</strong>${escapeHtml(scenario.expect)}</p>` : ''}
    ${stepsHtml(scenario.steps)}
    <a class="button secondary" href="${href}">${isActive ? '重新打开' : '激活此场景'}</a>
  </article>`
}

function targetsHtml(targets) {
  if (!Array.isArray(targets) || targets.length === 0) return ''
  return `<div class="pill-row">${targets.map(target => (
    `<a class="button" href="${escapeHtml(target.path)}">${escapeHtml(target.label)}</a>`
  )).join('')}</div>`
}

function page({ meta, catalog, active }) {
  const scenarios = catalog.scenarios
  const activeScenario = scenarios.find(item => item.id === active?.scenarioId)
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>dsh-relay-server Preview</title>
  <style>
    :root { color-scheme: light dark; --bg: #f3f6f4; --card: #fff; --ink: #17231f; --muted: #64726c; --line: #d6e1dc; --accent: #1f7357; --soft: #e6f3ed; --danger: #a33b32; }
    @media (prefers-color-scheme: dark) { :root { --bg: #121815; --card: #1c2521; --ink: #eef5f0; --muted: #a9b9b1; --line: #33443c; --accent: #88d3b8; --soft: #20362d; --danger: #ff9b91; } }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    main { max-width: 1020px; margin: 0 auto; padding: 32px 20px 64px; }
    h1 { margin: 0 0 6px; font-size: 24px; }
    h2 { margin: 0; font-size: 17px; }
    code { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
    a { color: var(--accent); }
    .meta { color: var(--muted); font-size: 13px; display: grid; gap: 4px; margin-top: 12px; }
    .grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr); gap: 20px; align-items: start; margin-top: 24px; }
    @media (max-width: 760px) { .grid { grid-template-columns: 1fr; } }
    .panel { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 18px; }
    .active-panel { border-color: var(--accent); }
    .badge { display: inline-block; border-radius: 999px; padding: 2px 9px; background: var(--soft); color: var(--accent); font-size: 12px; white-space: nowrap; }
    .button { display: inline-flex; align-items: center; justify-content: center; min-height: 36px; padding: 7px 13px; border-radius: 9px; background: var(--accent); color: var(--card); text-decoration: none; font-weight: 600; margin-top: 12px; }
    .button.secondary { background: transparent; color: var(--accent); border: 1px solid var(--accent); }
    .pill-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
    .pill-row .button { margin-top: 0; }
    .muted { color: var(--muted); }
    .error { color: var(--danger); white-space: pre-wrap; overflow-wrap: anywhere; }
    .expect { padding: 10px 12px; background: var(--soft); border-radius: 9px; }
    .steps { margin: 10px 0 0; padding-left: 22px; }
    .scenario { border-top: 1px solid var(--line); padding: 16px 0; }
    .scenario:first-of-type { border-top: 0; padding-top: 0; }
    .scenario.active { background: var(--soft); margin: 0 -12px; padding: 16px 12px; border-radius: 10px; border-top-color: transparent; }
    .scenario-head { display: flex; justify-content: space-between; gap: 12px; align-items: start; }
    .note { font-size: 13px; color: var(--muted); margin-top: 18px; }
  </style>
</head>
<body>
<main>
  <header>
    <h1>dsh-relay-server · Preview</h1>
    <div class="muted">真实 relay server、真实页面和真实协议；只有 DSH 实例和其中的会话数据是假的。</div>
    <div class="meta">
      <div>分支：<strong>${escapeHtml(meta.branch)}</strong> · 服务端 ${escapeHtml(meta.version)}</div>
      <div>worktree：<code>${escapeHtml(meta.root)}</code></div>
      <div>场景库：<code>${escapeHtml(meta.scenarioRoot)}</code></div>
    </div>
  </header>
  <div class="grid">
    <section class="panel active-panel">
      <h2>当前预览</h2>
      ${active?.error
        ? `<p class="error">${escapeHtml(active.error)}</p>`
        : activeScenario
          ? `<p><strong>${escapeHtml(activeScenario.title)}</strong></p>
             <p class="muted">场景 <code>${escapeHtml(activeScenario.id)}</code></p>
             ${active.warning ? `<p class="error">${escapeHtml(active.warning)}</p>` : ''}
             ${targetsHtml(active.targets)}
             <div class="pill-row"><a class="button secondary" href="/__preview?scenario=${encodeURIComponent(activeScenario.id)}&restart=1">重启此场景</a></div>`
          : '<p class="muted">尚未选择场景。真实 relay server 尚未启动；选择一个场景后才会创建隔离的数据库和 fake DSH。</p>'}
    </section>
    <section class="panel">
      <h2>场景库</h2>
      <p class="muted">场景来自当前 worktree。这里只读取 manifest；未选中的场景不会加载。</p>
      ${scenarios.length === 0 ? '<p class="muted">当前分支没有场景。</p>' : scenarios.map(item => scenarioCard(item, active)).join('')}
      ${catalog.problems.length > 0 ? `<div class="error"><p>以下场景无效：</p>${catalog.problems.map(item => `<div><code>${escapeHtml(item.id)}</code>：${escapeHtml(item.message)}</div>`).join('')}</div>` : ''}
    </section>
  </div>
  <p class="note">这个控制页只监听本机回环地址，不属于生产 relay server；生产镜像只包含 src/ 与 public/。</p>
</main>
</body>
</html>`
}

function injectCookie(header, token) {
  const parts = String(header ?? '').split(';').map(part => part.trim()).filter(Boolean)
    .filter(part => !part.startsWith('dsh_relay_session='))
  parts.push(`dsh_relay_session=${encodeURIComponent(token)}`)
  return parts.join('; ')
}

function proxiedHeaders(request, token, host) {
  const headers = {}
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue
    if (HOP_BY_HOP.has(name.toLowerCase())) continue
    if (name.toLowerCase() === 'cookie') continue
    headers[name] = value
  }
  headers.host = host
  headers['x-forwarded-host'] = host
  headers.cookie = injectCookie(request.headers.cookie, token)
  return headers
}

function responseHeaders(upstreamHeaders) {
  const headers = {}
  for (const [name, value] of Object.entries(upstreamHeaders)) {
    if (value === undefined) continue
    if (HOP_BY_HOP.has(name.toLowerCase())) continue
    if (name.toLowerCase() === 'set-cookie') continue
    headers[name] = value
  }
  return headers
}

function upwardUrl(upstream, path) {
  return `${upstream.origin.replace(/^http/, 'ws')}${path}`
}

/**
 * Loopback preview gateway. It serves the control page and proxies the real
 * relay server. The browser never holds the seeded admin session cookie; the
 * gateway injects it for both HTTP and WebSocket requests.
 */
export function createPreviewGateway({ controller }) {
  let activation = Promise.resolve()

  const activate = (id, restart) => {
    const next = activation.then(() => controller.activate(id, { restart }))
    activation = next.catch(() => {})
    return next
  }

  const wss = new WebSocketServer({ noServer: true })
  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (!response.headersSent) {
        response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      }
      response.end(error instanceof Error ? error.stack ?? error.message : String(error))
    })
  })

  function rejectUpgrade(socket, status, message) {
    try {
      socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`)
    } catch {}
    socket.destroy()
  }

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/__preview') {
      rejectUpgrade(socket, 404, 'Not Found')
      return
    }
    const upstream = controller.getUpstream()
    if (!upstream) {
      rejectUpgrade(socket, 503, 'Preview is starting; open /__preview first')
      return
    }
    const host = request.headers.host ?? '127.0.0.1'
    const headers = proxiedHeaders(request, upstream.sessionToken, host)
    for (const name of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol']) {
      delete headers[name]
    }

    wss.handleUpgrade(request, socket, head, (client) => {
      const target = upwardUrl(upstream, url.pathname + url.search)
      const remote = new WebSocket(target, { headers })
      const queued = []
      let open = false
      client.on('message', (data, isBinary) => {
        if (open) remote.send(data, { binary: isBinary })
        else queued.push({ data, isBinary })
      })
      client.on('close', () => {
        if (remote.readyState === WebSocket.OPEN || remote.readyState === WebSocket.CONNECTING) remote.close()
      })
      client.on('error', () => {
        if (remote.readyState === WebSocket.OPEN || remote.readyState === WebSocket.CONNECTING) remote.close()
      })
      remote.on('open', () => {
        open = true
        for (const item of queued.splice(0)) remote.send(item.data, { binary: item.isBinary })
      })
      remote.on('message', (data, isBinary) => {
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary })
      })
      remote.on('close', (code, reason) => {
        try { client.close(code === 1000 ? 1000 : 1011, reason?.toString() || 'upstream closed') } catch {}
      })
      remote.on('error', () => {
        try { client.close(1011, 'upstream unavailable') } catch {}
      })
    })
  })

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/__preview') {
      await handleControl(request, response, url)
      return
    }
    const upstream = controller.getUpstream()
    if (!upstream) {
      if (url.pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) {
        response.writeHead(302, { location: '/__preview', 'cache-control': 'no-store' })
        response.end()
        return
      }
      response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      response.end('preview relay server is not active; open /__preview and select a scenario')
      return
    }

    const host = request.headers.host ?? '127.0.0.1'
    const headers = proxiedHeaders(request, upstream.sessionToken, host)
    const upstreamUrl = new URL(upstream.origin)
    const upstreamRequest = httpRequest({
      protocol: upstreamUrl.protocol,
      hostname: upstreamUrl.hostname,
      port: upstreamUrl.port,
      method: request.method,
      path: url.pathname + url.search,
      headers,
    }, (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers ? responseHeaders(upstreamResponse.headers) : {})
      upstreamResponse.pipe(response)
    })
    upstreamRequest.on('error', () => {
      if (!response.headersSent) {
        response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        response.end('preview relay upstream unavailable')
      } else {
        response.destroy()
      }
    })
    request.pipe(upstreamRequest)
  }

  async function handleControl(request, response, url) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
      response.end('method not allowed')
      return
    }
    const id = url.searchParams.get('scenario') || ''
    const restart = url.searchParams.get('restart') === '1'
    let active = controller.getActive()
    if (id) {
      if (!active || active.scenarioId !== id || active.error || restart) {
        try {
          await activate(id, restart)
          response.writeHead(303, { location: `/__preview?scenario=${encodeURIComponent(id)}`, 'cache-control': 'no-store' })
          response.end()
          return
        } catch (error) {
          controller.setActive({
            scenarioId: id,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
      active = controller.getActive()
    }
    const catalog = controller.scan()
    const state = controller.getActive()
    const html = page({ meta: controller.meta(), catalog, active: state })
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    if (request.method === 'HEAD') response.end()
    else response.end(html)
  }

  return {
    server,
    listen(host = '127.0.0.1', port = 0) {
      return new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen)
        server.listen(port, host, () => {
          const address = server.address()
          resolveListen({
            host,
            port: typeof address === 'object' && address ? address.port : port,
          })
        })
      })
    },
    close() {
      wss.close()
      return new Promise(resolveClose => server.close(() => resolveClose()))
    },
  }
}
