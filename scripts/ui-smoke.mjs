/**
 * Optional browser smoke test for the relay session page.
 *
 * Serves the real unified app shell and static assets, stubs the small
 * authenticated management API surface, replaces WebSockets with deterministic
 * fixtures, and drives Chrome/Edge through the DevTools protocol. It verifies
 * session rendering inside the persistent workspace shell: incremental DOM
 * reuse, injected-context disclosure, TODO and queue docks, explicit-send
 * Enter handling, and desktop/mobile geometry.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ASSETS = join(ROOT, 'public', 'relay', 'assets')
const ADMIN_ASSETS = join(ROOT, 'public', 'admin', 'assets')
const HTML = join(ROOT, 'public', 'admin', 'index.html')
const OUT = process.env.RELAY_UI_OUT || join(tmpdir(), 'dsh-relay-ui-smoke')
const TOKEN = 'A'.repeat(26)
const MIME = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' }

const view = {
  sessionId: 'session-ui-smoke', title: '界面回归验证', revision: 1, running: true, streamingText: '',
  messages: [
    { id: 'm1', seq: 1, time: Date.now() - 60000, role: 'user', blocks: [{ type: 'text', text: '请帮我修复手机端的问题。' }] },
    {
      id: 'm2', seq: 2, time: Date.now() - 59000, role: 'context',
      context: { kind: 'runtime-context', form: 'snapshot', role: 'inject', label: 'runtime-context', summary: null },
      blocks: [{ type: 'text', text: '<system-reminder>\nThe following information describes your current session:\nCurrent working directory: D:\\demo\n</system-reminder>' }],
    },
    {
      id: 'm3', seq: 3, time: Date.now() - 58000, role: 'context',
      context: { kind: 'agent-instructions', form: 'instructions', role: 'inject', label: 'AGENTS.md', summary: null },
      blocks: [{ type: 'text', text: '<system-reminder>\nThe following workspace instructions may be relevant to your work.\n</system-reminder>' }],
    },
    { id: 'm4', seq: 4, time: Date.now() - 50000, role: 'assistant', blocks: [
      { type: 'reasoning', text: '先看键盘布局，再核对上下文折叠。' },
      { type: 'text', text: '先核对 **键盘适配** 和上下文折叠。' },
    ] },
    { id: 't5', seq: 5, time: Date.now() - 49000, role: 'tool', callId: 'c1', name: 'bash', arguments: '{"command":"node --check session.js"}', result: 'ok', pending: false },
    { id: 'm6', seq: 6, time: Date.now() - 40000, role: 'assistant', blocks: [{ type: 'text', text: [
      '正在更新界面与排队逻辑。',
      '',
      '**粗体含 `code`** 与 *斜体*。',
      '',
      '| 列 | 说明 | 状态 |',
      '| :--- | :---: | ---: |',
      '| 粗体 | **仍然可读** | 完成 |',
      '| 代码 | `a\\|b` | 待办 |',
      '',
      '| 很长的第一列内容 | 很长的第二列内容 | 很长的第三列内容 | 很长的第四列内容 |',
      '| --- | --- | --- | --- |',
      '| 表格需要横向滚动才看得完 | 表格需要横向滚动才看得完 | 表格需要横向滚动才看得完 | 表格需要横向滚动才看得完 |',
    ].join('\n') }] },
  ],
  queue: [
    { id: 'inbox-1', placement: 'queued', blocks: [{ type: 'text', text: '等这一步结束后继续检查桌面布局。' }] },
    { id: 'inbox-2', placement: 'steering', blocks: [{ type: 'text', text: '先修键盘再发版' }] },
  ],
  todos: [
    { content: '修复上下文折叠', status: 'completed' },
    { content: '修复 iOS 键盘与换行', status: 'in_progress' },
    { content: '补齐自动化测试', status: 'pending' },
  ],
  stats: {
    session: { turns: 2, steps: 247, llmMs: 180000, toolMs: 420000, ttftMs: 2400, ttftSteps: 10, decodeMs: 60000, decodeTokens: 17400 },
    usage: { uncachedInputTokens: 400000, outputTokens: 5000000, cacheReadTokens: 99600000, cacheWriteTokens: 0 },
    pressure: { pressureTokens: 40000, projectedTokens: 75520, contextWindow: 128000 },
    breakdown: { systemTokens: 8000, toolsTokens: 4000, messageTokens: 52000 },
  },
  pending: [], hasMore: false, oldestSeq: 1,
}

const reviewCommand = 'pnpm test && pnpm run build --filter dsh-relay --output /tmp/out'
const reviewNote = '不要写工作区外，改用 /tmp/build'
const reviewAnnotationView = {
  status: 'ok',
  targetLanguage: 'zh-CN',
  annotations: [
    {
      start: reviewCommand.indexOf('pnpm run build'),
      end: reviewCommand.indexOf('pnpm run build') + 'pnpm run build'.length,
      quote: 'pnpm run build',
      title: '构建中继',
      note: '会执行中继服务的构建',
    },
    {
      start: reviewCommand.indexOf('--output /tmp/out'),
      end: reviewCommand.indexOf('--output /tmp/out') + '--output /tmp/out'.length,
      quote: '--output /tmp/out',
      title: '输出目录',
      note: '将构建产物写到 `/tmp/out`',
    },
  ],
}
const reviewPending = {
  id: 'approval-review-ui',
  kind: 'approval',
  toolName: 'bash',
  reason: 'Auto review 拒绝了此调用：构建前需要确认输出目录',
  callId: 'c-review',
  createdAt: Date.now(),
  review: {
    protocol: 1,
    kind: 'review',
    sessionId: 'session-ui-smoke',
    callId: 'c-review',
    toolName: 'bash',
    reason: {
      raw: 'Auto review denied tool "bash": builds the relay and writes artifacts outside the workspace',
      reviewer: 'builds the relay and writes artifacts outside the workspace',
    },
    command: reviewCommand,
    translation: { status: 'ok', text: '构建中继并写入工作区外的产物目录', targetLanguage: 'zh-CN' },
    annotations: { status: 'skipped', targetLanguage: 'zh-CN' },
    config: {
      protocol: 1,
      enabled: true,
      noteEnabled: true,
      noteForNonReviewApprovals: false,
      noteMaxChars: 2000,
      forwardMode: 'ask',
      defaultForward: true,
      maxForwardChars: 4000,
      targetLanguage: 'zh-CN',
      resolvedTargetLanguage: 'zh-CN',
      showOriginal: true,
      translate: true,
      translateForForward: true,
      annotate: true,
      annotationTimeoutMs: 15000,
      maxAnnotations: 5,
      translationProvider: 'llm',
      translationTimeoutMs: 10000,
      reviewerReasonPattern: '^Auto review denied tool "(?<tool>[^"]+)"(?:: (?<reason>[\\s\\S]+))?$',
    },
  },
}

const fakeSocket = `(() => {
  const fixture = window.__fixture = ${JSON.stringify(view)};
  const sockets = window.__sockets = [];
  const clone = (value) => JSON.parse(JSON.stringify(value));
  class FakeWebSocket {
    constructor(url) {
      this.url = url; this.readyState = 0;
      this.isAdmin = String(url).includes('/admin/api/live');
      const cachedOnly = window.localStorage.getItem('dsh-relay-ui-cache-only') === '1';
      if (!this.isAdmin) sockets.push(this);
      window.setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1; this.onopen?.({});
        if (this.isAdmin) return;
        this.emit({ type: 'welcome', protocol: 1, sessionId: fixture.sessionId, title: fixture.title, online: true, generation: 1, displayMode: window.__displayMode || 'compact', instanceId: 'inst-ui', instanceLabel: 'UI 实例' });
        if (cachedOnly) return;
        this.emit({ type: 'view', view: clone(fixture) });
        this.emit({ type: 'streaming', streaming: null });
      }, 15);
    }
    emit(value) { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(value) }); }
    send(raw) {
      if (this.isAdmin) return;
      const message = JSON.parse(raw);
      (window.__sent ||= []).push(message);
      if (message.type === 'send' && window.__dropSendResult) {
        window.__dropSendResult = false;
        return;
      }
      if (message.type === 'send' && window.__failSendOnce) {
        window.__failSendOnce = false;
        window.setTimeout(() => this.emit({ type: 'action_result', requestId: message.requestId, ok: false,
          error: { code: 'invalid_attachment', message: '附件已失效' } }), 8);
        return;
      }
      if (message.type === 'send' || message.type === 'queue.steer') {
        window.setTimeout(() => this.emit({ type: 'action_result', requestId: message.requestId, ok: true, result: { accepted: true } }), 8);
      }
      if (message.type === 'answer') {
        window.setTimeout(() => this.emit({ type: 'action_result', requestId: message.requestId, ok: true, result: { ok: true } }), 8);
      }
    }
    close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({}); }
  }
  FakeWebSocket.CONNECTING = 0; FakeWebSocket.OPEN = 1; FakeWebSocket.CLOSING = 2; FakeWebSocket.CLOSED = 3;
  window.WebSocket = FakeWebSocket;
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, options = {}) => {
    const target = String(url);
    const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (target.includes('/admin/api/bootstrap-state')) return json({ version: '0.4.10', setupRequired: false, authenticated: true, publicUrl: 'http://127.0.0.1', username: 'chofu' });
    if (target.includes('/admin/api/me')) return json({ authenticated: true, csrf: 'smoke-csrf', passkeyCount: 1, username: 'chofu', role: 'admin' });
    if (target.includes('/admin/api/overview')) return json({
      version: '0.4.10', publicUrl: 'http://127.0.0.1',
      counts: { instances: 1, instancesOnline: 1, links: 1, linksActive: 1, adminSessions: 1 },
      instances: [{ id: 'inst-ui', label: 'UI 实例', online: true, status: 'active', plugin_version: '0.7.0', dsh_version: 'test', browserClients: 1, activeSessions: 1 }],
      links: [{ token: '${TOKEN}', title: fixture.title, instance_id: 'inst-ui', disabled_at: null, instanceOnline: true }],
    });
    if (target.includes('/admin/api/remote/catalog')) return json({
      ok: true,
      workspaces: [{ id: 'ws-ui', title: 'UI 工作区', path: '/work/ui', sessions: [{ sessionId: fixture.sessionId, title: fixture.title, updatedAt: Date.now(), running: true, blank: false, agentAvailable: true }] }],
      otherSessions: [],
    });
    const calls = (window.__uploads ||= []);
    if (target.includes('/uploads/init')) {
      calls.push('init');
      return new Response(JSON.stringify({ ok: true, id: '11111111-1111-4111-8111-111111111111', chunkSize: 1048576 }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.includes('/uploads/') && target.includes('offset=')) {
      calls.push('chunk');
      return new Response(JSON.stringify({ ok: true, received: options.body?.size ?? 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.includes('/uploads/') && target.includes('/finish')) {
      calls.push('finish');
      return new Response(JSON.stringify({ ok: true, id: '11111111-1111-4111-8111-111111111111', status: 'ready' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.includes('/uploads/') && target.includes('/cancel')) {
      calls.push('cancel');
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.includes('/preferences')) {
      const payload = JSON.parse(options.body || '{}');
      (window.__prefs ||= []).push(payload);
      window.__displayMode = payload.displayMode;
      return new Response(JSON.stringify({ ok: true, displayMode: payload.displayMode }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.includes('/review/annotations')) {
      (window.__reviewAnnotations ||= []).push(target);
      const view = ${JSON.stringify(reviewAnnotationView)};
      return new Promise((resolve) => window.setTimeout(() => resolve(json({ view })), 40));
    }
    if (target.includes('/review/note')) {
      (window.__reviewNotes ||= []).push(JSON.parse(options.body || '{}'));
      return json({ ok: true });
    }
    if (target.includes('/review/delivery')) {
      window.__reviewDeliveryPolls = (window.__reviewDeliveryPolls || 0) + 1;
      return json({ state: 'delivered' });
    }
    return realFetch(url, options);
  };
})();`

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean)
  return candidates.find(path => existsSync(path))
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const server = createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url || '/', 'http://127.0.0.1')
    if (pathname.startsWith('/relay/assets/')) {
      const name = pathname.slice('/relay/assets/'.length)
      const file = join(ASSETS, name)
      if (!file.startsWith(ASSETS) || !MIME[extname(file)]) throw new Error('not found')
      res.writeHead(200, { 'content-type': MIME[extname(file)], 'cache-control': 'no-store' })
      res.end(await readFile(file)); return
    }
    if (pathname.startsWith('/admin/assets/')) {
      const name = pathname.slice('/admin/assets/'.length)
      const file = join(ADMIN_ASSETS, name)
      if (!file.startsWith(ADMIN_ASSETS) || !MIME[extname(file)]) throw new Error('not found')
      res.writeHead(200, { 'content-type': MIME[extname(file)], 'cache-control': 'no-store' })
      res.end(await readFile(file)); return
    }
    if (pathname === `/s/${TOKEN}`) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(await readFile(HTML)); return
    }
    if (pathname === `/s/${TOKEN}/review/note`) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true })); return
    }
    if (pathname === `/s/${TOKEN}/review/delivery`) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ state: 'delivered' })); return
    }
    res.writeHead(404); res.end('not found')
  } catch { res.writeHead(404); res.end('not found') }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const browserPath = findBrowser()
assert.ok(browserPath, 'Chrome or Edge is required for the optional UI smoke test')
const profile = await mkdtemp(join(tmpdir(), 'dsh-relay-chrome-'))
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  '--no-default-browser-check', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' })
let cdp
try {
  await mkdir(OUT, { recursive: true })
  let debugPort
  for (let i = 0; i < 100; i++) {
    try { debugPort = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); if (debugPort) break } catch {}
    await sleep(100)
  }
  assert.ok(debugPort, 'browser DevTools port did not open')
  let target
  for (let i = 0; i < 50; i++) {
    const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
    target = list.find(item => item.type === 'page')
    if (target) break
    await sleep(100)
  }
  assert.ok(target?.webSocketDebuggerUrl, 'no browser page target')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
  let seq = 0
  const pending = new Map()
  const pageErrors = []
  ws.on('message', raw => {
    const msg = JSON.parse(raw.toString())
    if (msg.id) {
      const waiter = pending.get(msg.id)
      if (waiter) { pending.delete(msg.id); msg.error ? waiter.reject(new Error(msg.error.message)) : waiter.resolve(msg.result) }
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'exception')
    }
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  cdp = { ws, send }
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }
  const screenshot = async (name) => {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    const file = join(OUT, name)
    await writeFile(file, Buffer.from(shot.data, 'base64'))
    console.log('screenshot:', file)
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: fakeSocket })
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/s/${TOKEN}` })
  for (let i = 0; i < 100; i++) {
    if (await evaluate(`Boolean(document.querySelector('#messageList .process-card'))`)) break
    await sleep(50)
  }
  assert.equal(await evaluate(`document.querySelectorAll('#messageList > [data-message-id]').length`), 3, 'compact fixture did not render')

  // The default compact turn folds every thinking/tool step into one card,
  // leaving only the human prompt and the latest reply outside it.
  const compactTurn = await evaluate(`(() => {
    const app = document.querySelector('#sessionApp');
    const card = document.querySelector('#messageList .process-card');
    const items = [...document.querySelectorAll('#messageList > [data-message-id]')].map((el) => el.dataset.messageId);
    return { mode: app.dataset.displayMode, toolDisplay: app.dataset.toolDisplay,
      cards: document.querySelectorAll('#messageList .process-card').length,
      open: card?.open, running: card?.classList.contains('is-running'),
      summary: card?.querySelector('.process-summary')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      items,
      collapsed: !card?.querySelector('.think-disclosure')?.checkVisibility(),
      nestedThink: card?.querySelectorAll('.think-disclosure').length || 0,
      nestedTools: card?.querySelectorAll('.tool-card').length || 0,
      nestedContextGroups: card?.querySelectorAll('.context-group-disclosure').length || 0,
      visibleText: document.querySelector('#messageList').innerText.replace(/\\s+/g, ' ') };
  })()`)
  assert.equal(compactTurn.mode, 'compact')
  assert.equal(compactTurn.toolDisplay, 'compact')
  assert.equal(compactTurn.cards, 1)
  assert.equal(compactTurn.open, false)
  assert.equal(compactTurn.running, true)
  assert.match(compactTurn.summary, /正在工作/)
  assert.match(compactTurn.summary, /思考 1/)
  assert.match(compactTurn.summary, /工具 1/)
  assert.match(compactTurn.summary, /上下文 2/)
  assert.match(compactTurn.summary, /回复 1/)
  assert.deepEqual(compactTurn.items, ['m1', 'process:m1', 'm6'])
  assert.equal(compactTurn.collapsed, true)
  assert.equal(compactTurn.nestedThink, 1)
  assert.equal(compactTurn.nestedTools, 1)
  assert.equal(compactTurn.nestedContextGroups, 1)
  assert.match(compactTurn.visibleText, /请帮我修复手机端的问题/)
  assert.match(compactTurn.visibleText, /正在更新界面与排队逻辑/)
  assert.doesNotMatch(compactTurn.visibleText, /先核对|node --check|Current working directory/)

  // Assistant markdown keeps emphasis that wraps inline code, and GFM tables
  // use a scrollable wrapper instead of leaking their pipe text.
  const markdownView = await evaluate(`(() => {
    const bubble = [...document.querySelectorAll('#messageList .msg-row.is-assistant .bubble')]
      .find((el) => el.textContent.includes('正在更新界面与排队逻辑'));
    if (!bubble) return null;
    const strong = [...bubble.querySelectorAll('.md strong')].find((el) => el.textContent.includes('粗体含'));
    const wraps = bubble.querySelectorAll('.md .md-table-wrap');
    const first = wraps[0];
    return {
      strongText: strong?.textContent ?? '',
      strongCode: strong?.querySelector('code')?.textContent ?? '',
      rawBold: bubble.innerText.includes('**'),
      tableCount: wraps.length,
      headers: [...first.querySelectorAll('th')].map((th) => th.textContent),
      aligns: [...first.querySelectorAll('th')].map((th) => th.getAttribute('align')),
      cells: [...first.querySelectorAll('td')].map((td) => td.innerHTML),
      role: first.getAttribute('role'), tabIndex: first.tabIndex,
      overflowX: getComputedStyle(first).overflowX,
    };
  })()`)
  assert.ok(markdownView, 'markdown fixture bubble missing')
  assert.equal(markdownView.strongText, '粗体含 code')
  assert.equal(markdownView.strongCode, 'code')
  assert.equal(markdownView.rawBold, false)
  assert.equal(markdownView.tableCount, 2)
  assert.deepEqual(markdownView.headers, ['列', '说明', '状态'])
  assert.deepEqual(markdownView.aligns, ['left', 'center', 'right'])
  assert.equal(markdownView.cells[0], '粗体')
  assert.match(markdownView.cells[1], /<strong>仍然可读<\/strong>/)
  assert.equal(markdownView.cells[2], '完成')
  assert.match(markdownView.cells[4], /<code>a\|b<\/code>/)
  assert.equal(markdownView.role, 'region')
  assert.equal(markdownView.tabIndex, 0)
  assert.equal(markdownView.overflowX, 'auto')

  await screenshot('desktop-compact-closed.png')
  await evaluate(`document.querySelector('#messageList .process-card > summary').click()`)
  assert.equal(await evaluate(`document.querySelector('#messageList .process-card').open`), true)
  assert.equal(await evaluate(`document.querySelector('#messageList .process-card .think-disclosure').checkVisibility()`), true)
  assert.match(await evaluate(`document.querySelector('#messageList .process-card').innerText.replace(/\\s+/g, ' ')`), /先核对.*键盘适配/)
  await evaluate(`document.querySelector('#messageList .process-card .think-summary').click()`)
  assert.equal(await evaluate(`document.querySelector('#messageList .process-card .think-disclosure').open`), true)
  assert.match(await evaluate(`document.querySelector('#messageList .process-card .think-body').innerText`), /先看键盘布局，再核对上下文折叠/)
  await evaluate(`document.querySelector('#messageList .process-card .tool-summary').click()`)
  assert.equal(await evaluate(`document.querySelector('#messageList .process-card .tool-card').open`), true)
  assert.match(await evaluate(`document.querySelector('#messageList .process-card .tool-body').innerText`), /node --check session\.js/)
  await evaluate(`document.querySelector('#messageList .process-card .context-group-disclosure > summary').click()`)
  assert.equal(await evaluate(`document.querySelector('#messageList .process-card .context-group-disclosure').open`), true)
  assert.equal(await evaluate(`document.querySelectorAll('#messageList .process-card .context-group-body .context-disclosure').length`), 2)
  await screenshot('desktop-compact-process.png')

  // While a compact turn streams, its thinking stays inside the active process
  // card; only the streaming reply text is added as a bubble.
  await evaluate(`document.querySelector('#messageList .process-card').open = false`)
  await evaluate(`window.__sockets[0].emit({ type: 'streaming', streaming: { attemptId: 'compact-live', reasoning: '先分析一下上下文。', text: '主回复的第一段' } })`)
  await sleep(30)
  const compactStreaming = await evaluate(`(() => {
    const card = document.querySelector('#messageList .process-card');
    const think = document.querySelector('#streamingHost .think-disclosure.is-streaming');
    return { items: [...document.querySelectorAll('#messageList > [data-message-id]')].map((el) => el.dataset.messageId),
      cardOpen: card?.open,
      summary: card?.querySelector('.process-summary')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      streamText: document.querySelector('.streaming-body')?.textContent || '',
      streamThinkDisplay: think ? getComputedStyle(think).display : '',
      messageText: document.querySelector('#messageList').innerText.replace(/\\s+/g, ' ') };
  })()`)
  assert.deepEqual(compactStreaming.items, ['m1', 'process:m1'])
  assert.equal(compactStreaming.cardOpen, false)
  assert.match(compactStreaming.summary, /正在工作/)
  assert.match(compactStreaming.streamText, /主回复的第一段/)
  assert.equal(compactStreaming.streamThinkDisplay, 'none')
  assert.doesNotMatch(compactStreaming.messageText, /正在更新界面与排队逻辑|先核对/)
  await screenshot('desktop-compact-streaming.png')
  await evaluate(`window.__sockets[0].emit({ type: 'streaming', streaming: null })`)
  await sleep(30)
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#messageList > [data-message-id]')].map((el) => el.dataset.messageId)`), ['m1', 'process:m1', 'm6'])

  // A new pending approval opens as a bottom sheet: the conversation stays
  // behind a scrim, the app is inert, and the unresolved request lives as a
  // branch of its process card.
  const approvalPending = {
    id: 'approval-ui-1', kind: 'approval', toolName: 'bash',
    reason: 'Auto review 拒绝了此调用：命令会修改 GitHub 仓库描述，但未获得改写元数据的授权。',
    callId: 'c1', createdAt: Date.now(),
  }
  await evaluate(`(() => {
    window.__fixture.pending = ${JSON.stringify([approvalPending])};
    window.__sockets[0].emit({ type: 'view', view: JSON.parse(JSON.stringify(window.__fixture)) });
  })()`)
  await sleep(320)
  const blockerDetail = await evaluate(`(() => {
    const layer = document.querySelector('#blockerLayer');
    const dialog = document.querySelector('#blockerDialog');
    const body = document.querySelector('#blockerDialogBody');
    const rect = dialog.getBoundingClientRect();
    const main = document.querySelector('.main-col').getBoundingClientRect();
    const topbar = document.querySelector('.topbar')?.getBoundingClientRect() || null;
    return {
      hidden: layer.hidden,
      role: dialog.getAttribute('role'), modal: dialog.getAttribute('aria-modal'),
      top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom,
      dialogHeight: rect.height, dialogWidth: rect.width,
      maxHeight: getComputedStyle(dialog).maxHeight,
      topbarBottom: topbar?.bottom || 0,
      width: innerWidth, height: innerHeight,
      mainLeft: main.left, mainWidth: main.width,
      blur: getComputedStyle(dialog).backdropFilter || '',
      appInert: document.querySelector('#sessionApp').inert === true,
      focused: document.activeElement === dialog,
      pluginCard: Boolean(document.querySelector('.arf-root')),
      text: body.innerText.replace(/\\s+/g, ' ').trim(),
      closeLabel: document.querySelector('.blocker-close')?.getAttribute('aria-label') || '',
      closeText: document.querySelector('.blocker-close')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      pendingDock: document.querySelector('#pendingDock') !== null,
    };
  })()`)
  assert.equal(blockerDetail.hidden, false)
  assert.equal(blockerDetail.role, 'dialog')
  assert.equal(blockerDetail.modal, 'true')
  assert.ok(Math.abs(blockerDetail.bottom - blockerDetail.height) <= 1, `blocker sheet is not anchored to the bottom: ${JSON.stringify(blockerDetail)}`)
  assert.ok(blockerDetail.dialogHeight <= blockerDetail.height + 1, `blocker sheet exceeds the viewport: ${JSON.stringify(blockerDetail)}`)
  assert.ok(blockerDetail.top >= blockerDetail.topbarBottom - 1,
    `blocker sheet covers the conversation header: ${JSON.stringify(blockerDetail)}`)
  assert.ok(parseFloat(blockerDetail.maxHeight) <= blockerDetail.height - blockerDetail.topbarBottom + 1,
    `blocker sheet can still grow over the conversation header: ${JSON.stringify(blockerDetail)}`)
  assert.ok(blockerDetail.dialogWidth <= 980 + 1, `blocker sheet exceeds its desktop width: ${JSON.stringify(blockerDetail)}`)
  assert.ok(Math.abs((blockerDetail.left + blockerDetail.right) / 2 - (blockerDetail.mainLeft + blockerDetail.mainWidth / 2)) <= 1, `blocker sheet is not centered in the session column: ${JSON.stringify(blockerDetail)}`)
  assert.equal(blockerDetail.blur, 'none')
  assert.equal(blockerDetail.appInert, true)
  assert.equal(blockerDetail.focused, true)
  assert.equal(blockerDetail.pluginCard, false, 'the relay must not load the auto-review-feedback browser bundle')
  assert.match(blockerDetail.text, /待审批 · APPROVAL/)
  assert.match(blockerDetail.text, /需要你的批准/)
  assert.match(blockerDetail.text, /Auto review 拒绝了此调用/)
  assert.match(blockerDetail.text, /node --check session\.js/)
  assert.match(blockerDetail.closeLabel, /收起.*返回会话/)
  assert.match(blockerDetail.closeText, /收起/)
  assert.equal(blockerDetail.pendingDock, false)
  // The accent bar is an inset, round-ended mark: it must stop clear of the
  // card's rounded corners instead of overflowing below them.
  const blockerAccent = await evaluate(`(() => {
    const card = document.querySelector('#blockerDialogBody .pending-card');
    const cardStyle = getComputedStyle(card);
    const accent = getComputedStyle(card, '::before');
    return {
      top: parseFloat(accent.top), bottom: parseFloat(accent.bottom),
      width: accent.width, radius: accent.borderTopLeftRadius,
      cardRadius: parseFloat(cardStyle.borderTopLeftRadius),
    };
  })()`)
  assert.ok(blockerAccent.top > 0 && blockerAccent.bottom > 0, `the accent must stay inside the rounded card: ${JSON.stringify(blockerAccent)}`)
  assert.ok(blockerAccent.top < blockerAccent.cardRadius && blockerAccent.bottom < blockerAccent.cardRadius, JSON.stringify(blockerAccent))
  assert.equal(blockerAccent.width, '5px')
  assert.equal(blockerAccent.radius, '999px')
  // The decision dock is a floating rounded tray rather than a full-bleed
  // band with square corners, and both decisions are pill shaped.
  const blockerDock = await evaluate(`(() => {
    const card = document.querySelector('#blockerDialogBody .pending-card');
    const dock = card.querySelector('.pending-dock');
    const allow = card.querySelector('.approval-allow');
    const reject = card.querySelector('.approval-reject');
    const style = getComputedStyle(dock);
    const cardRect = card.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();
    return {
      position: style.position,
      radii: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius],
      leftGap: dockRect.left - cardRect.left, rightGap: cardRect.right - dockRect.right,
      allowRadius: getComputedStyle(allow).borderTopLeftRadius,
      rejectRadius: getComputedStyle(reject).borderTopLeftRadius,
      allowHeight: allow.getBoundingClientRect().height,
      rejectHeight: reject.getBoundingClientRect().height,
    };
  })()`)
  assert.equal(blockerDock.position, 'sticky')
  assert.deepEqual(blockerDock.radii, ['24px', '24px', '24px', '24px'])
  assert.ok(blockerDock.leftGap > 0 && blockerDock.rightGap > 0, `the dock must leave the rounded card edges visible: ${JSON.stringify(blockerDock)}`)
  for (const [label, radius, height] of [
    ['allow', blockerDock.allowRadius, blockerDock.allowHeight],
    ['reject', blockerDock.rejectRadius, blockerDock.rejectHeight],
  ]) {
    assert.equal(radius, '999px', `${label} must be pill shaped`)
    assert.ok(parseFloat(radius) >= height / 2, `${label} radius must clear the button height`)
  }
  await screenshot('desktop-blocker-detail.png')
  const blockedProcess = await evaluate(`(() => {
    const card = document.querySelector('#messageList .process-card');
    return { className: card?.className || '', summary: card?.querySelector('.process-summary')?.textContent.replace(/\\s+/g, ' ').trim() || '' };
  })()`)
  assert.match(blockedProcess.className, /is-blocked/)
  assert.doesNotMatch(blockedProcess.className, /is-running/)
  assert.match(blockedProcess.summary, /已阻塞/)
  assert.doesNotMatch(blockedProcess.summary, /正在工作/)

  const blockerSummary = await evaluate(`(() => {
    const row = document.querySelector('#messageList .msg-row.is-blocker[data-pending-id="approval-ui-1"]');
    const summary = row?.querySelector('.blocker-summary');
    return {
      exists: Boolean(row), previous: row?.previousElementSibling?.dataset.messageId || '',
      anchor: row?.dataset.anchorId || '', anchorKind: row?.dataset.anchorKind || '',
      connector: Boolean(row?.querySelector('.blocker-branch-line')),
      text: summary?.innerText.replace(/\\s+/g, ' ').trim() || '',
      modal: summary?.getAttribute('aria-haspopup') || '', controls: summary?.getAttribute('aria-controls') || '',
      items: [...document.querySelectorAll('#messageList > [data-message-id]')].map((el) => el.dataset.messageId),
    };
  })()`)
  assert.equal(blockerSummary.exists, true)
  assert.equal(blockerSummary.previous, 'process:m1')
  assert.equal(blockerSummary.anchor, 'process:m1')
  assert.equal(blockerSummary.anchorKind, 'process')
  assert.equal(blockerSummary.connector, true)
  assert.match(blockerSummary.text, /过程延伸.*待审批.*需要你的批准.*Auto review.*bash.*查看详情/)
  assert.equal(blockerSummary.modal, 'dialog')
  assert.equal(blockerSummary.controls, 'blockerDialog')
  assert.deepEqual(blockerSummary.items, ['m1', 'process:m1', 'blocker:approval-ui-1', 'm6'])
  await screenshot('desktop-blocker-summary.png')

  // Closing only leaves the detail; the request still blocks sending, while
  // the conversation composer accepts a draft again.
  await evaluate(`document.querySelector('.blocker-close').click()`)
  await sleep(30)
  const blockerClosed = await evaluate(`(() => {
    const input = document.querySelector('#messageInput');
    const notice = document.querySelector('#composerNotice');
    return {
      hidden: document.querySelector('#blockerLayer').hidden,
      appInert: document.querySelector('#sessionApp').inert === true,
      summaryExists: Boolean(document.querySelector('#messageList .msg-row.is-blocker[data-pending-id="approval-ui-1"]')),
      focusedSummary: document.activeElement === document.querySelector('#messageList .blocker-summary'),
      inputDisabled: input.disabled, placeholder: input.placeholder,
      notice: notice.textContent.replace(/\\s+/g, ' ').trim(), noticeHidden: notice.hidden,
    };
  })()`)
  assert.equal(blockerClosed.hidden, true)
  assert.equal(blockerClosed.appInert, false)
  assert.equal(blockerClosed.summaryExists, true)
  assert.equal(blockerClosed.focusedSummary, true)
  assert.equal(blockerClosed.inputDisabled, false)
  assert.match(blockerClosed.placeholder, /会话被阻塞.*草稿/)
  assert.equal(blockerClosed.noticeHidden, false)
  assert.match(blockerClosed.notice, /会话已被阻塞.*仍可先写下草稿/)
  await screenshot('desktop-blocker-conversation.png')

  // The composer notice is always in view and reopens the blocked detail
  // without scrolling the thread back to the process summary.
  const blockerNoticeAction = await evaluate(`(() => {
    const button = document.querySelector('#composerNotice .notice-action');
    const rect = button?.getBoundingClientRect();
    return {
      exists: Boolean(button), label: button?.textContent.replace(/\\s+/g, ' ').trim() || '',
      action: button?.dataset.action || '', pendingId: button?.dataset.pendingId || '',
      visible: Boolean(rect && rect.width > 0 && rect.top >= 0 && rect.bottom <= innerHeight),
    };
  })()`)
  assert.equal(blockerNoticeAction.exists, true)
  assert.equal(blockerNoticeAction.action, 'open-blocker')
  assert.equal(blockerNoticeAction.pendingId, 'approval-ui-1')
  assert.equal(blockerNoticeAction.label, '查看请求')
  assert.equal(blockerNoticeAction.visible, true)
  await evaluate(`document.querySelector('#composerNotice .notice-action').click()`)
  await sleep(60)
  assert.equal(await evaluate(`document.querySelector('#blockerLayer').hidden`), false)
  await evaluate(`document.querySelector('.blocker-close').click()`)
  await sleep(60)
  assert.equal(await evaluate(`document.querySelector('#blockerLayer').hidden`), true)

  await evaluate(`(() => { const input = document.querySelector('#messageInput'); input.value = '关闭后仍可继续输入文字'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`)
  const blockedDraft = await evaluate(`(() => {
    const input = document.querySelector('#messageInput');
    return { value: input.value, disabled: input.disabled, sendDisabled: document.querySelector('#sendBtn').disabled };
  })()`)
  assert.equal(blockedDraft.value, '关闭后仍可继续输入文字')
  assert.equal(blockedDraft.disabled, false)
  assert.equal(blockedDraft.sendDisabled, true)
  await evaluate(`(() => { const input = document.querySelector('#messageInput'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); input.blur(); })()`)

  // Switching the process display level keeps the blocker attached to the
  // step that raised it: the matching tool row in standard, the process card
  // in compact again.
  await evaluate(`(() => { window.__displayMode = 'standard'; window.__sockets[0].emit({ type: 'settings', settings: { displayMode: 'standard' } }) })()`)
  await sleep(30)
  const standardBlocker = await evaluate(`(() => {
    const row = document.querySelector('#messageList .msg-row.is-blocker');
    return { previous: row?.previousElementSibling?.dataset.messageId || '', anchor: row?.dataset.anchorId || '', anchorKind: row?.dataset.anchorKind || '',
      items: [...document.querySelectorAll('#messageList > *')].map((item) => item.dataset.messageId || item.className).slice(-10) };
  })()`)
  assert.equal(standardBlocker.previous, 't5', JSON.stringify(standardBlocker))
  assert.equal(standardBlocker.anchor, 't5')
  assert.equal(standardBlocker.anchorKind, 'message')
  await evaluate(`(() => { window.__displayMode = 'compact'; window.__sockets[0].emit({ type: 'settings', settings: { displayMode: 'compact' } }) })()`)
  await sleep(30)
  const compactBlockerAgain = await evaluate(`(() => {
    const row = document.querySelector('#messageList .msg-row.is-blocker');
    return { previous: row?.previousElementSibling?.dataset.messageId || '', anchor: row?.dataset.anchorId || '', anchorKind: row?.dataset.anchorKind || '' };
  })()`)
  assert.equal(compactBlockerAgain.previous, 'process:m1')
  assert.equal(compactBlockerAgain.anchor, 'process:m1')
  assert.equal(compactBlockerAgain.anchorKind, 'process')

  // The phone layout gets the same full-viewport detail, with the summary
  // still reachable after closing and no horizontal overflow inside the dialog.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
  await sleep(80)
  await evaluate(`document.querySelector('#messageList .blocker-summary').click()`)
  await sleep(350)
  const mobileBlocker = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const rect = dialog.getBoundingClientRect();
    const body = document.querySelector('#blockerDialogBody');
    const close = document.querySelector('.blocker-close');
    const grab = document.querySelector('.blocker-grab');
    const topbar = document.querySelector('.topbar')?.getBoundingClientRect() || null;
    return {
      hidden: document.querySelector('#blockerLayer').hidden,
      left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
      dialogHeight: rect.height,
      maxHeight: getComputedStyle(dialog).maxHeight,
      topbarBottom: topbar?.bottom || 0,
      width: innerWidth, height: innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      bodyClientWidth: body.clientWidth, bodyScrollWidth: body.scrollWidth,
      closeDisplay: close ? getComputedStyle(close).display : '',
      grabDisplay: grab ? getComputedStyle(grab).display : '',
      bodyScrollable: body.scrollHeight > body.clientHeight,
    };
  })()`)
  assert.equal(mobileBlocker.hidden, false)
  assert.ok(Math.abs(mobileBlocker.left) <= 1 && Math.abs(mobileBlocker.right - mobileBlocker.width) <= 1)
  assert.ok(Math.abs(mobileBlocker.bottom - mobileBlocker.height) <= 1)
  assert.ok(mobileBlocker.dialogHeight <= mobileBlocker.height + 1)
  assert.ok(mobileBlocker.top >= mobileBlocker.topbarBottom - 1,
    `the phone sheet covers the conversation header: ${JSON.stringify(mobileBlocker)}`)
  assert.ok(parseFloat(mobileBlocker.maxHeight) <= mobileBlocker.height - mobileBlocker.topbarBottom + 1,
    `the phone sheet can still grow over the conversation header: ${JSON.stringify(mobileBlocker)}`)
  assert.ok(mobileBlocker.documentWidth <= mobileBlocker.width)
  assert.ok(mobileBlocker.bodyScrollWidth <= mobileBlocker.bodyClientWidth + 1)
  assert.equal(mobileBlocker.closeDisplay, 'none')
  assert.equal(mobileBlocker.grabDisplay, 'block')
  await screenshot('mobile-blocker-detail.png')

  // The sheet starts at its content height: dragging the grabber up resizes it,
  // and dragging to the top of the viewport enters full-screen mode. The exit
  // control returns to the content-sized sheet without closing the request.
  const expandedBlocker = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const grab = document.querySelector('.blocker-grab');
    const rect = dialog.getBoundingClientRect();
    const baseHeight = rect.height;
    const start = rect.top + 8;
    const maxHeight = parseFloat(getComputedStyle(dialog).maxHeight);
    const room = Math.max(0, maxHeight * 0.94 - baseHeight - 12);
    const drag = Math.round(Math.max(20, Math.min(120, room / 2)));
    const fire = (target, type, y) => target.dispatchEvent(new PointerEvent(type, {
      pointerId: 8, pointerType: 'touch', isPrimary: true,
      clientX: rect.left + rect.width / 2, clientY: y, bubbles: true, cancelable: true,
    }));
    fire(grab, 'pointerdown', start);
    fire(dialog, 'pointermove', start - drag);
    const midway = dialog.getBoundingClientRect().height;
    fire(dialog, 'pointerup', start - drag);
    const expandedAfterDrag = dialog.classList.contains('is-expanded');
    const dialogRect = dialog.getBoundingClientRect();
    const secondStart = dialogRect.top + 8;
    fire(grab, 'pointerdown', secondStart);
    fire(dialog, 'pointermove', 0);
    fire(dialog, 'pointerup', 0);
    const layerHeight = document.querySelector('#blockerLayer').clientHeight;
    const close = dialog.querySelector('.blocker-close');
    return {
      baseHeight, midway, drag, expanded: expandedAfterDrag,
      dialogHeight: dialogRect.height,
      hidden: document.querySelector('#blockerLayer').hidden,
      fullscreen: {
        active: dialog.classList.contains('is-fullscreen'),
        height: dialog.getBoundingClientRect().height,
        layerHeight,
        closeDisplay: close ? getComputedStyle(close).display : '',
        closeLabel: close?.querySelector('.blocker-close-label')?.textContent.trim() || '',
        closeAria: close?.getAttribute('aria-label') || '',
      },
    };
  })()`)
  assert.ok(expandedBlocker.midway > expandedBlocker.baseHeight + expandedBlocker.drag / 2,
    `the grabber should resize the sheet upward: ${JSON.stringify(expandedBlocker)}`)
  assert.equal(expandedBlocker.expanded, true)
  assert.ok(expandedBlocker.dialogHeight > expandedBlocker.baseHeight + expandedBlocker.drag / 2)
  assert.equal(expandedBlocker.fullscreen.active, true, 'dragging to the top should enter full-screen mode')
  assert.ok(expandedBlocker.fullscreen.height >= expandedBlocker.fullscreen.layerHeight - 1,
    `full-screen mode should fill the viewport: ${JSON.stringify(expandedBlocker.fullscreen)}`)
  assert.notEqual(expandedBlocker.fullscreen.closeDisplay, 'none', 'full-screen mode must expose an exit control')
  assert.match(expandedBlocker.fullscreen.closeLabel, /退出全屏/)
  assert.match(expandedBlocker.fullscreen.closeAria, /退出全屏/)
  assert.equal(expandedBlocker.hidden, false, 'moving between sheet sizes keeps the request open')
  await screenshot('mobile-blocker-fullscreen.png')
  const blockerExitedFullscreen = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const close = dialog.querySelector('.blocker-close');
    close?.click();
    return {
      layerHidden: document.querySelector('#blockerLayer').hidden,
      fullscreen: dialog.classList.contains('is-fullscreen'),
      height: dialog.getBoundingClientRect().height,
      label: close?.querySelector('.blocker-close-label')?.textContent.trim() || '',
      display: close ? getComputedStyle(close).display : '',
    };
  })()`)
  assert.equal(blockerExitedFullscreen.layerHidden, false, 'exiting full-screen keeps the request open')
  assert.equal(blockerExitedFullscreen.fullscreen, false)
  assert.ok(blockerExitedFullscreen.height <= expandedBlocker.baseHeight + 1)
  assert.match(blockerExitedFullscreen.label, /收起/)
  assert.equal(blockerExitedFullscreen.display, 'none')
  await sleep(60)
  await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const grab = document.querySelector('.blocker-grab');
    const rect = dialog.getBoundingClientRect();
    const start = rect.top + 24;
    const event = (type, y) => new PointerEvent(type, {
      pointerId: 7, pointerType: 'touch', isPrimary: true,
      clientX: rect.left + 20, clientY: y, bubbles: true, cancelable: true,
    });
    grab.dispatchEvent(event('pointerdown', start));
    dialog.dispatchEvent(event('pointermove', start + 160));
    dialog.dispatchEvent(event('pointerup', start + 160));
  })()`)
  await sleep(80)
  const mobileBlockerAfterClose = await evaluate(`(() => {
    const summary = document.querySelector('#messageList .blocker-summary')?.getBoundingClientRect();
    return {
      hidden: document.querySelector('#blockerLayer').hidden,
      summaryVisible: Boolean(summary && summary.width > 0 && summary.height > 0),
      documentWidth: document.documentElement.scrollWidth, width: innerWidth,
    };
  })()`)
  assert.equal(mobileBlockerAfterClose.hidden, true)
  assert.equal(mobileBlockerAfterClose.summaryVisible, true)
  assert.ok(mobileBlockerAfterClose.documentWidth <= mobileBlockerAfterClose.width)
  await screenshot('mobile-blocker-summary.png')

  // A long bash invocation must not push the approval decision below the
  // fold: the pending dock stays pinned while the tool context scrolls.
  const longBashCommand = Array.from({ length: 60 }, (_, index) => `--flag-${index}=${'x'.repeat(24)}`).join(' ')
  await evaluate(`(() => {
    const tool = window.__fixture.messages.find((message) => message.id === 't5');
    window.__savedToolArguments = tool.arguments;
    window.__savedPending = JSON.parse(JSON.stringify(window.__fixture.pending));
    tool.arguments = JSON.stringify({ command: ${JSON.stringify(longBashCommand)} });
    window.__fixture.pending = [{ ...window.__fixture.pending[0], id: 'approval-ui-long' }];
    window.__sockets[0].emit({ type: 'view', view: JSON.parse(JSON.stringify(window.__fixture)) });
  })()`)
  await sleep(350)
  const mobileLongApproval = await evaluate(`(() => {
    const body = document.querySelector('#blockerDialogBody');
    const dock = body.querySelector('.pending-dock');
    const measure = () => {
      const allow = body.querySelector('.approval-allow').getBoundingClientRect();
      const reject = body.querySelector('.approval-reject').getBoundingClientRect();
      const dockRect = dock.getBoundingClientRect();
      return { scrollTop: body.scrollTop, allowTop: allow.top, allowBottom: allow.bottom,
        rejectTop: reject.top, rejectBottom: reject.bottom, dockTop: dockRect.top, dockBottom: dockRect.bottom };
    };
    const phases = [measure()];
    body.scrollTop = Math.floor((body.scrollHeight - body.clientHeight) / 2);
    phases.push(measure());
    body.scrollTop = body.scrollHeight;
    phases.push(measure());
    body.scrollTop = 0;
    phases.push(measure());
    return { position: getComputedStyle(dock).position, viewport: innerHeight,
      clientHeight: body.clientHeight, scrollHeight: body.scrollHeight,
      scrollWidth: body.scrollWidth, clientWidth: body.clientWidth, phases };
  })()`)
  assert.equal(mobileLongApproval.position, 'sticky')
  assert.ok(mobileLongApproval.scrollHeight > mobileLongApproval.clientHeight + 1, 'the long bash context should scroll')
  assert.ok(mobileLongApproval.scrollWidth <= mobileLongApproval.clientWidth + 1)
  for (const phase of mobileLongApproval.phases) {
    assert.ok(phase.allowTop >= 0 && phase.allowBottom <= mobileLongApproval.viewport, JSON.stringify(phase))
    assert.ok(phase.rejectTop >= 0 && phase.rejectBottom <= mobileLongApproval.viewport, JSON.stringify(phase))
    assert.ok(phase.dockTop >= 0 && phase.dockBottom <= mobileLongApproval.viewport, JSON.stringify(phase))
  }
  await screenshot('mobile-blocker-long-approval.png')

  // The same dock keeps the question progress and submit control in reach
  // when several long questions overflow the detail.
  const longQuestions = Array.from({ length: 4 }, (_, index) => ({
    id: `long-q${index}`,
    header: `范围 ${index + 1}`,
    question: `第 ${index + 1} 个问题：请选择这次要处理的范围。`,
    detail: '较长的说明文字。'.repeat(6),
    options: [
      { label: `选项 A：${'很长的选项说明'.repeat(2)}`, description: '选项解释。'.repeat(4) },
      { label: '选项 B' },
    ],
  }))
  await evaluate(`(() => {
    window.__fixture.pending = [{ id: 'question-ui-long', kind: 'question', callId: 'c1', createdAt: Date.now(), questions: ${JSON.stringify(longQuestions)} }];
    window.__sockets[0].emit({ type: 'view', view: JSON.parse(JSON.stringify(window.__fixture)) });
  })()`)
  await sleep(250)
  const mobileLongQuestion = await evaluate(`(() => {
    const body = document.querySelector('#blockerDialogBody');
    const dock = body.querySelector('.pending-dock');
    const measure = () => {
      const submit = body.querySelector('[data-action="submit-question"]').getBoundingClientRect();
      const progress = body.querySelector('[data-question-progress]').getBoundingClientRect();
      return { scrollTop: body.scrollTop, submitTop: submit.top, submitBottom: submit.bottom,
        progressTop: progress.top, progressBottom: progress.bottom };
    };
    body.scrollTop = 0;
    const top = measure();
    body.scrollTop = body.scrollHeight;
    const bottom = measure();
    return { position: getComputedStyle(dock).position, viewport: innerHeight,
      clientHeight: body.clientHeight, scrollHeight: body.scrollHeight, top, bottom };
  })()`)
  assert.equal(mobileLongQuestion.position, 'sticky')
  assert.ok(mobileLongQuestion.scrollHeight > mobileLongQuestion.clientHeight + 1, 'the long question list should scroll')
  for (const phase of [mobileLongQuestion.top, mobileLongQuestion.bottom]) {
    assert.ok(phase.submitTop >= 0 && phase.submitBottom <= mobileLongQuestion.viewport, JSON.stringify(phase))
    assert.ok(phase.progressTop >= 0 && phase.progressBottom <= mobileLongQuestion.viewport, JSON.stringify(phase))
  }
  await screenshot('mobile-blocker-long-question.png')
  await evaluate(`(() => {
    const tool = window.__fixture.messages.find((message) => message.id === 't5');
    tool.arguments = window.__savedToolArguments;
    window.__fixture.pending = window.__savedPending;
    window.__sockets[0].emit({ type: 'view', view: JSON.parse(JSON.stringify(window.__fixture)) });
  })()`)
  await sleep(80)
  await evaluate(`document.querySelector('.blocker-close').click()`)
  await sleep(80)
  assert.equal(await evaluate(`document.querySelector('#blockerLayer').hidden`), true)
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await sleep(100)

  // A refresh with the same pending request must not reopen a detail the user
  // just closed; the summary card is the explicit way back in.
  await evaluate(`window.__sockets[0].emit({ type: 'view', view: JSON.parse(JSON.stringify(window.__fixture)) })`)
  await sleep(40)
  assert.equal(await evaluate(`document.querySelector('#blockerLayer').hidden`), true, 'a closed blocker detail must not reopen on a view refresh')
  await evaluate(`(() => { const summary = document.querySelector('#messageList .blocker-summary'); summary.focus(); summary.click(); })()`)
  await sleep(50)
  const blockerReopened = await evaluate(`({
    hidden: document.querySelector('#blockerLayer').hidden,
    appInert: document.querySelector('#sessionApp').inert === true,
    focused: document.activeElement?.id === 'blockerDialog',
  })`)
  assert.equal(blockerReopened.hidden, false)
  assert.equal(blockerReopened.appInert, true)
  assert.equal(blockerReopened.focused, true)

  // Focus stays inside the modal, Escape returns to the summary card, and
  // the same summary opens the detail again.
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))`)
  assert.equal(await evaluate(`document.activeElement?.classList.contains('blocker-close') === true`), true)
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
  await sleep(20)
  const blockerEscaped = await evaluate(`({
    hidden: document.querySelector('#blockerLayer').hidden,
    focusedSummary: document.activeElement === document.querySelector('#messageList .blocker-summary'),
  })`)
  assert.equal(blockerEscaped.hidden, true)
  assert.equal(blockerEscaped.focusedSummary, true)
  await evaluate(`document.querySelector('#messageList .blocker-summary').click()`)
  await sleep(50)
  assert.equal(await evaluate(`document.querySelector('#blockerLayer').hidden`), false)

  // An approval submits the DSH outcome and stays in sync until the server
  // view removes the pending request.
  await evaluate(`document.querySelector('#blockerDialogBody .approval-allow').click()`)
  await sleep(30)
  const approvalSent = await evaluate(`(() => {
    const body = document.querySelector('#blockerDialogBody');
    return {
      sent: (window.__sent || []).filter((item) => item.type === 'answer').at(-1) || null,
      submitted: body?.querySelector('.pending-submitted')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      summaryAction: document.querySelector('#messageList .blocker-summary-action')?.textContent.replace(/\\s+/g, ' ').trim() || '',
    };
  })()`)
  assert.equal(approvalSent.sent?.pendingId, 'approval-ui-1')
  assert.equal(approvalSent.sent?.payload?.outcome, 'allowed-once')
  assert.match(approvalSent.submitted, /已提交，等待会话同步/)
  assert.match(approvalSent.summaryAction, /已提交，等待会话同步/)
  await evaluate(`(() => { window.__fixture.pending = []; window.__sockets[0].emit({ type: 'view', view: JSON.parse(JSON.stringify(window.__fixture)) }); })()`)
  await sleep(40)
  assert.equal(await evaluate(`document.querySelector('#blockerLayer').hidden`), true)
  assert.equal(await evaluate(`Boolean(document.querySelector('#messageList .msg-row.is-blocker'))`), false)
  assert.equal(await evaluate(`document.querySelector('#sessionApp').inert === true`), false)
  assert.match(await evaluate(`document.querySelector('#messageList .process-summary')?.textContent.replace(/\\s+/g, ' ').trim() || ''`), /正在工作/)

  // Questions use the same process branch and focus surface, including
  // option selection and the DSH-shaped answer payload.
  const questionPending = {
    id: 'question-ui-1', kind: 'question', callId: 'c1', createdAt: Date.now(),
    questions: [{ id: 'scope', question: '这次要处理哪一项？', header: '范围', options: [{ label: '只处理界面' }, { label: '同时处理文案' }] }],
  }
  await evaluate(`(() => {
    window.__fixture.pending = ${JSON.stringify([questionPending])};
    window.__sockets[0].emit({ type: 'view', view: JSON.parse(JSON.stringify(window.__fixture)) });
  })()`)
  await sleep(60)
  const questionDetail = await evaluate(`(() => {
    const body = document.querySelector('#blockerDialogBody');
    const summary = document.querySelector('#messageList .msg-row.is-blocker.kind-question .blocker-summary');
    return {
      hidden: document.querySelector('#blockerLayer').hidden,
      cards: body?.querySelectorAll('.pending-card.kind-question').length || 0,
      options: body?.querySelectorAll('[data-question-option]').length || 0,
      text: body?.innerText.replace(/\\s+/g, ' ').trim() || '',
      summary: summary?.innerText.replace(/\\s+/g, ' ').trim() || '',
    };
  })()`)
  assert.equal(questionDetail.hidden, false)
  assert.equal(questionDetail.cards, 1)
  assert.equal(questionDetail.options, 2)
  assert.match(questionDetail.text, /待回答 · QUESTION.*这次要处理哪一项？/)
  assert.match(questionDetail.summary, /过程延伸.*待回答.*需要你的回答.*这次要处理哪一项？/)
  await evaluate(`document.querySelector('#blockerDialogBody [data-question-option]').click()`)
  await sleep(20)
  assert.equal(await evaluate(`document.querySelector('#blockerDialogBody [data-action="submit-question"]').disabled`), false)
  await evaluate(`document.querySelector('#blockerDialogBody [data-action="submit-question"]').click()`)
  await sleep(30)
  const questionSent = await evaluate(`(window.__sent || []).filter((item) => item.type === 'answer').at(-1) || null`)
  assert.deepEqual(questionSent?.payload, { answers: [{ id: 'scope', selected: ['只处理界面'] }] })
  await evaluate(`(() => { window.__fixture.pending = []; window.__sockets[0].emit({ type: 'view', view: JSON.parse(JSON.stringify(window.__fixture)) }); })()`)
  await sleep(40)
  assert.equal(await evaluate(`document.querySelector('#blockerLayer').hidden`), true)
  assert.equal(await evaluate(`Boolean(document.querySelector('#messageList .msg-row.is-blocker'))`), false)

  // Switch to standard for the finer-grained regression checks below.
  await evaluate(`(() => { window.__displayMode = 'standard'; window.__sockets[0].emit({ type: 'settings', settings: { displayMode: 'standard' } }) })()`)
  await sleep(30)
  assert.equal(await evaluate(`document.querySelector('#sessionApp').dataset.displayMode`), 'standard')
  assert.equal(await evaluate(`document.querySelectorAll('#messageList > [data-message-id]').length`), 5)

  // Context rows are weak, collapsed disclosures; legacy raw user messages get the same treatment.
  const contextState = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('.msg-row.is-context')];
    return rows.map(row => {
      const details = row.querySelector(':scope > details.context-disclosure');
      const rect = row.getBoundingClientRect();
      const bubbleUser = row.classList.contains('is-user');
      return { open: details.open, text: details.querySelector('summary').textContent.replace(/\\s+/g, ' ').trim(), height: rect.height, bubbleUser,
        nested: row.querySelectorAll('.context-group-body details.context-disclosure').length,
        rawVisible: row.innerText.includes('Current working directory') || row.innerText.includes('The following workspace') };
    });
  })()`)
  assert.equal(contextState.length, 1)
  for (const row of contextState) {
    assert.equal(row.open, false)
    assert.equal(row.bubbleUser, false)
    assert.equal(row.rawVisible, false)
    assert.ok(row.height < 40, `collapsed context row consumed ${row.height}px`)
  }
  assert.match(contextState[0].text, /上下文注入.*2 条/)
  assert.equal(contextState[0].nested, 2)
  await evaluate(`document.querySelector('.msg-row.is-context > details > summary').click()`)
  assert.equal(await evaluate(`document.querySelector('.msg-row.is-context > details').open`), true)
  const groupedContexts = await evaluate(`[...document.querySelectorAll('.context-group-body .context-summary')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim())`)
  assert.match(groupedContexts[0], /运行时上下文/)
  assert.match(groupedContexts[1], /工作区指令.*AGENTS\.md/)
  await screenshot('desktop-expanded.png')
  await evaluate(`document.querySelector('.msg-row.is-context > details > summary').click()`)

  // Assistant reasoning is relayed as a collapsed disclosure with a preview.
  const thinkClosed = await evaluate(`(() => {
    const details = document.querySelector('[data-message-id="m4"] .think-disclosure');
    return { exists: Boolean(details), open: details?.open,
      summary: details?.querySelector('.think-summary')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      bodyVisible: Boolean(details?.querySelector('.think-body')?.checkVisibility()) };
  })()`)
  assert.equal(thinkClosed.exists, true)
  assert.equal(thinkClosed.open, false)
  assert.match(thinkClosed.summary, /思考/)
  assert.match(thinkClosed.summary, /先看键盘布局/)
  assert.equal(thinkClosed.bodyVisible, false)
  await evaluate(`document.querySelector('[data-message-id="m4"] .think-summary').click()`)
  assert.equal(await evaluate(`document.querySelector('[data-message-id="m4"] .think-disclosure').open`), true)
  assert.match(await evaluate(`document.querySelector('[data-message-id="m4"] .think-body').innerText`), /先看键盘布局，再核对上下文折叠/)
  await screenshot('desktop-think.png')
  await evaluate(`document.querySelector('[data-message-id="m4"] .think-summary').click()`)

  // TODO and queue docks render real session state and can expand.
  assert.equal(await evaluate(`document.querySelector('#todoDock').hidden`), false)
  assert.match(await evaluate(`document.querySelector('#todoDock').textContent.replace(/\\s+/g, ' ')`), /TODO.*1 已完成.*1 进行中.*1 待处理/)
  assert.equal(await evaluate(`document.querySelectorAll('.todo-item').length`), 0)
  await evaluate(`document.querySelector('.todo-toggle').click()`)
  assert.equal(await evaluate(`document.querySelectorAll('.todo-item').length`), 3)
  assert.equal(await evaluate(`document.querySelector('.todo-item.is-in_progress .todo-content').textContent`), '修复 iOS 键盘与换行')
  assert.match(await evaluate(`document.querySelector('#queueDock').textContent.replace(/\\s+/g, ' ')`), /待发送队列.*排队中.*强制插队.*已插队/)
  assert.equal(await evaluate(`document.querySelectorAll('.queue-item').length`), 2)
  assert.match(await evaluate(`document.querySelector('#composerMode').textContent.replace(/\\s+/g, ' ')`), /回复进行中.*排队发送.*强制插队/)
  assert.equal(await evaluate(`document.querySelector('[data-action="set-send-mode"][data-mode="queue"]').getAttribute('aria-pressed')`), 'true')
  const summaryProbe = await evaluate(`(() => {
    const bar = document.querySelector('#sessionStats');
    const text = bar.textContent.replace(/\\s+/g, ' ').trim();
    const box = bar.getBoundingClientRect();
    const summary = bar.querySelector('.stat-summary').getBoundingClientRect();
    const arrow = bar.querySelector('.stat-arrow').getBoundingClientRect();
    return { tag: bar.tagName, hidden: bar.hidden, text, height: box.height,
      whiteSpace: getComputedStyle(bar).whiteSpace,
      justify: getComputedStyle(bar).justifyContent,
      textOverflow: getComputedStyle(bar.querySelector('.stat-reading')).textOverflow,
      centerDelta: Math.abs((summary.left + arrow.right) / 2 - (box.left + box.right) / 2),
      summaryWrap: getComputedStyle(bar.querySelector('.stat-summary')).flexWrap };
  })()`)
  assert.equal(summaryProbe.tag, 'BUTTON')
  assert.equal(summaryProbe.hidden, false)
  assert.match(summaryProbe.text, /上下文 59%/)
  assert.match(summaryProbe.text, /对话消息 52K/)
  assert.match(summaryProbe.text, /缓存命中 99\.6%/)
  assert.match(summaryProbe.text, /290 tok\/s/)
  assert.equal(await evaluate(`Boolean(document.querySelector('#sessionStats .stat-arrow svg'))`), true)
  assert.doesNotMatch(summaryProbe.text, /105M tok|2 轮|247 步|~/)
  assert.equal(summaryProbe.whiteSpace, 'nowrap')
  assert.equal(summaryProbe.summaryWrap, 'nowrap')
  assert.equal(summaryProbe.justify, 'center')
  assert.ok(summaryProbe.centerDelta <= 2, `summary bar is not centered: ${summaryProbe.centerDelta}`)
  assert.notEqual(summaryProbe.textOverflow, 'ellipsis')
  assert.ok(summaryProbe.height <= 30, `summary bar was not one line: ${summaryProbe.height}px`)

  // Narrow bars keep the highest-priority metrics and replace the overflow
  // with the clickable arrow instead of an ellipsis.
  await evaluate(`document.querySelector('#sessionStats').style.width = '180px'`)
  await evaluate(`window.dispatchEvent(new Event('resize'))`)
  await sleep(60)
  const narrowed = await evaluate(`(() => {
    const bar = document.querySelector('#sessionStats');
    return { count: bar.querySelectorAll('.stat-group').length,
      first: bar.querySelector('.stat-group .stat-reading')?.textContent || '',
      more: bar.querySelector('.stat-arrow').classList.contains('has-more'),
      overflow: getComputedStyle(bar.querySelector('.stat-reading')).textOverflow };
  })()`)
  assert.ok(narrowed.count < 4, `adaptive summary did not drop items: ${JSON.stringify(narrowed)}`)
  assert.match(narrowed.first, /^上下文/)
  assert.equal(narrowed.more, true)
  assert.notEqual(narrowed.overflow, 'ellipsis')
  await evaluate(`document.querySelector('#sessionStats').style.width = ''`)
  await evaluate(`window.dispatchEvent(new Event('resize'))`)
  await sleep(60)
  assert.equal(await evaluate(`document.querySelectorAll('#sessionStats .stat-group').length`), 4)

  await evaluate(`document.querySelector('#sessionStats').click()`)
  await sleep(350)
  assert.equal(await evaluate(`document.querySelector('#statsLayer').hidden`), false)
  assert.equal(await evaluate(`document.querySelector('#sessionStats').getAttribute('aria-expanded')`), 'true')
  const sheet = await evaluate(`(() => {
    const layer = document.querySelector('#statsLayer');
    const panel = document.querySelector('#statsPanel');
    const rect = panel.getBoundingClientRect();
    const styles = getComputedStyle(panel);
    return { alignItems: getComputedStyle(layer).alignItems,
      top: rect.top, bottom: rect.bottom, height: rect.height, innerHeight,
      radiusBottom: styles.borderBottomLeftRadius, backdrop: styles.backdropFilter || '',
      grab: Boolean(panel.querySelector('.stats-sheet-grab')) };
  })()`)
  assert.match(sheet.alignItems, /end$/)
  assert.ok(sheet.height > 300 && sheet.height <= sheet.innerHeight, `detail sheet height is wrong: ${sheet.height}/${sheet.innerHeight}`)
  assert.ok(Math.abs(sheet.bottom - sheet.innerHeight) <= 1, `detail sheet is not pinned to the bottom edge: ${JSON.stringify(sheet)}`)
  assert.equal(sheet.radiusBottom, '0px')
  assert.match(sheet.backdrop, /blur/)
  assert.equal(sheet.grab, true)
  const sheetContent = await evaluate(`(() => {
    const body = document.querySelector('#statsPanelBody');
    return { scrollHeight: body.scrollHeight, clientHeight: body.clientHeight };
  })()`)
  assert.ok(sheetContent.scrollHeight <= sheetContent.clientHeight + 1,
    `detail sheet clips its content: ${sheetContent.scrollHeight}/${sheetContent.clientHeight}`)

  // Global display preference: four transcript-view levels are available; the
  // server stores the choice and a settings broadcast updates every page.
  assert.match(await evaluate(`document.querySelector('.stats-pref').innerText.replace(/\\s+/g, ' ')`), /工作步骤展示/)
  assert.match(await evaluate(`document.querySelector('.stats-pref').innerText.replace(/\\s+/g, ' ')`), /所有会话共用/)
  assert.equal(await evaluate(`document.querySelectorAll('[data-action="set-display-mode"]').length`), 4)
  assert.equal(await evaluate(`document.querySelector('[data-action="set-display-mode"].is-active')?.dataset.mode`), 'standard')
  await evaluate(`document.querySelector('[data-action="set-display-mode"][data-mode="detailed"]').click()`)
  await sleep(60)
  const detailedPref = await evaluate(`(() => ({
    displayMode: document.querySelector('#sessionApp').dataset.displayMode,
    toolDisplay: document.querySelector('#sessionApp').dataset.toolDisplay,
    direction: getComputedStyle(document.querySelector('[data-message-id="t5"] .tool-summary-main')).flexDirection,
    body: (window.__prefs || []).at(-1) || null,
    active: document.querySelector('[data-action="set-display-mode"][data-mode="detailed"]').classList.contains('is-active'),
  }))()`)
  assert.equal(detailedPref.displayMode, 'detailed')
  assert.equal(detailedPref.toolDisplay, 'detailed')
  assert.equal(detailedPref.direction, 'column')
  assert.deepEqual(detailedPref.body, { displayMode: 'detailed' })
  assert.equal(detailedPref.active, true)

  await evaluate(`document.querySelector('[data-action="set-display-mode"][data-mode="standard"]').click()`)
  await sleep(60)
  assert.equal(await evaluate(`document.querySelector('#sessionApp').dataset.displayMode`), 'standard')
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-message-id="t5"] .tool-summary-main')).flexDirection`), 'row')

  await evaluate(`(() => { window.__displayMode = 'verbose'; window.__sockets[0].emit({ type: 'settings', settings: { displayMode: 'verbose' } }) })()`)
  await sleep(30)
  const verboseState = await evaluate(`(() => ({
    mode: document.querySelector('#sessionApp').dataset.displayMode,
    thinkOpen: document.querySelector('[data-message-id="m4"] .think-disclosure')?.open === true,
    toolOpen: document.querySelector('[data-message-id="t5"] .tool-card')?.open === true,
    contextOpen: document.querySelector('.context-group-disclosure')?.open === true,
    innerContextOpen: document.querySelector('.context-group-body .context-disclosure')?.open === true,
    closedDetails: document.querySelectorAll('#messageList details:not([open])').length,
  }))()`)
  assert.equal(verboseState.mode, 'verbose')
  assert.equal(verboseState.thinkOpen, true)
  assert.equal(verboseState.toolOpen, true)
  assert.equal(verboseState.contextOpen, true)
  assert.equal(verboseState.innerContextOpen, true)
  assert.equal(verboseState.closedDetails, 0)

  await evaluate(`(() => { window.__displayMode = 'standard'; window.__sockets[0].emit({ type: 'settings', settings: { displayMode: 'standard' } }) })()`)
  await sleep(30)
  assert.equal(await evaluate(`document.querySelector('#sessionApp').dataset.displayMode`), 'standard')
  assert.equal(await evaluate(`document.querySelector('[data-message-id="m4"] .think-disclosure')?.open === true`), false)

  // The compact option in the sheet is a real live preference too.
  await evaluate(`document.querySelector('[data-action="set-display-mode"][data-mode="compact"]').click()`)
  await sleep(60)
  assert.equal(await evaluate(`document.querySelector('#sessionApp').dataset.displayMode`), 'compact')
  assert.deepEqual(await evaluate(`(window.__prefs || []).at(-1) || null`), { displayMode: 'compact' })
  assert.match(await evaluate(`document.querySelector('.stats-pref').innerText.replace(/\\s+/g, ' ')`), /过程合并为一张卡片/)
  assert.equal(await evaluate(`document.querySelectorAll('#messageList > [data-message-id]').length`), 3)
  await screenshot('desktop-stats-compact-mode.png')
  await evaluate(`document.querySelector('[data-action="set-display-mode"][data-mode="standard"]').click()`)
  await sleep(60)
  assert.equal(await evaluate(`document.querySelector('#sessionApp').dataset.displayMode`), 'standard')

  const detailText = await evaluate(`document.querySelector('#statsPanel').textContent.replace(/\\s+/g, ' ')`)
  assert.match(detailText, /会话详情/)
  assert.match(detailText, /当前会话.*界面回归验证.*已加载 6 条消息.*session-ui-smoke/)
  assert.match(detailText, /会话进度.*轮次.*2.*步数.*247.*解码速度.*290 tok\/s/)
  assert.match(detailText, /累计 Token 用量.*105M tok.*缓存命中率.*99\.6%/)
  assert.match(detailText, /上下文占用.*59%.*75\.5K \/ 128K/)
  assert.match(detailText, /对话消息（估算）.*52K/)
  assert.ok(!detailText.includes('~'), 'statistics still show a tilde estimate prefix')
  await screenshot('desktop-stats.png')
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await sleep(20)
  assert.equal(await evaluate(`document.querySelector('#statsLayer').hidden`), true)
  assert.equal(await evaluate(`document.activeElement === document.querySelector('#sessionStats')`), true)
  assert.equal(await evaluate(`document.body.innerText.includes('实时加密传输')`), false, 'old promotional footer still rendered')

  // Desktop layout uses the browser width with a centered readable column.
  const desktop = await evaluate(`(() => {
    const app = document.querySelector('#sessionApp').getBoundingClientRect();
    const thread = document.querySelector('.thread-inner').getBoundingClientRect();
    const composer = document.querySelector('#composerCard').getBoundingClientRect();
    const dock = document.querySelector('.bottom-dock').getBoundingClientRect();
    const sidebar = document.querySelector('#sidebar').getBoundingClientRect();
    const topbar = document.querySelector('.topbar').getBoundingClientRect();
    return { appLeft: app.left, appRight: app.right, viewport: innerWidth, appHeight: app.height, innerHeight,
      sidebarRight: sidebar.right, topbarBottom: topbar.bottom,
      threadLeft: thread.left, threadWidth: thread.width, composerLeft: composer.left, composerWidth: composer.width,
      composerRight: composer.right, dockLeft: dock.left, dockRight: dock.right };
  })()`)
  assert.ok(Math.abs(desktop.appLeft - desktop.sidebarRight) <= 1, 'session view starts after the persistent sidebar')
  assert.equal(desktop.appRight, desktop.viewport)
  assert.ok(Math.abs(desktop.appHeight - (desktop.innerHeight - desktop.topbarBottom)) <= 1, 'session view fills the area below the shared topbar')
  assert.ok(desktop.threadWidth <= 960 && desktop.threadWidth >= 900)
  assert.ok(Math.abs(desktop.composerWidth - 960) <= 2)
  assert.ok(Math.abs((desktop.composerLeft + desktop.composerRight) / 2 - (desktop.sidebarRight + desktop.viewport) / 2) <= 2)
  assert.ok(Math.abs(desktop.dockLeft - desktop.sidebarRight) <= 1)
  assert.equal(desktop.dockRight, desktop.viewport)
  await screenshot('desktop.png')

  // The lightbox close control is an SVG centered geometrically inside its
  // circular button, not a font glyph whose baseline drifts.
  await evaluate(`(() => {
    const probe = document.createElement('button');
    probe.className = 'image-button';
    probe.dataset.action = 'open-lightbox';
    probe.dataset.src = location.pathname + '/attachments/demo?kind=image';
    probe.dataset.alt = '关闭按钮居中验证';
    probe.hidden = true;
    document.body.append(probe);
    probe.click();
    probe.remove();
  })()`)
  await sleep(30)
  const closeGeometry = await evaluate(`(() => {
    const button = document.querySelector('.lightbox-close');
    const icon = button.querySelector('svg');
    const b = button.getBoundingClientRect();
    const i = icon.getBoundingClientRect();
    return { visible: !document.querySelector('#lightbox').hidden,
      dx: Math.abs((b.left + b.width / 2) - (i.left + i.width / 2)),
      dy: Math.abs((b.top + b.height / 2) - (i.top + i.height / 2)),
      buttonWidth: b.width, iconWidth: i.width, iconHeight: i.height };
  })()`)
  assert.equal(closeGeometry.visible, true)
  assert.ok(closeGeometry.dx <= 0.6 && closeGeometry.dy <= 0.6, `close icon off center: ${JSON.stringify(closeGeometry)}`)
  assert.equal(Math.round(closeGeometry.buttonWidth), 39)
  assert.equal(Math.round(closeGeometry.iconWidth), 18)
  assert.equal(Math.round(closeGeometry.iconHeight), 18)
  await screenshot('desktop-lightbox.png')
  await evaluate(`document.querySelector('.lightbox-close').click()`)
  assert.equal(await evaluate(`document.querySelector('#lightbox').hidden`), true)

  // A queued row can be forced ahead; the busy state clears when the view
  // moves it from next-turn to steering.
  await evaluate(`document.querySelector('.queue-steer-btn').click()`)
  await sleep(25)
  assert.equal(await evaluate(`window.__sent.find(item => item.type === 'queue.steer')?.itemId`), 'inbox-1')
  const afterSteer = JSON.parse(JSON.stringify(view))
  afterSteer.revision = 2
  afterSteer.queue = afterSteer.queue.filter(item => item.id !== 'inbox-1')
  afterSteer.queue[0].blocks[0].text = '更新后的排队内容'
  await evaluate(`(() => { window.__fixture = ${JSON.stringify(afterSteer)}; window.__sockets[0].emit({ type: 'view', view: window.__fixture }); })()`)
  await sleep(30)
  assert.equal(await evaluate(`document.querySelectorAll('.queue-item').length`), 1)
  assert.match(await evaluate(`document.querySelector('#queueDock').textContent.replace(/\\s+/g, ' ')`), /已插队.*等待下一步/)

  // Changing the delivery mode is reflected in the next send payload.
  await evaluate(`document.querySelector('[data-action="set-send-mode"][data-mode="steer"]').click()`)
  assert.equal(await evaluate(`document.querySelector('[data-action="set-send-mode"][data-mode="steer"]').getAttribute('aria-pressed')`), 'true')
  await evaluate(`(() => { const input = document.querySelector('#messageInput'); input.value = '这条要强制插队'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#composerForm').requestSubmit(); })()`)
  // The local echo is visible before the server confirms, and the composer is
  // already clear: the click has an immediate, in-thread confirmation.
  const echoImmediate = await evaluate(`(() => {
    const echo = [...document.querySelectorAll('.msg-row.is-local')].at(-1);
    return { text: echo?.textContent.replace(/\\s+/g, ' ').trim() || '',
      localCount: document.querySelectorAll('.msg-row.is-local').length,
      input: document.querySelector('#messageInput').value,
      sending: document.querySelector('#sendBtn').textContent.replace(/\\s+/g, ' ').trim() };
  })()`)
  assert.equal(echoImmediate.localCount, 1)
  assert.match(echoImmediate.text, /发送中.*这条要强制插队/)
  assert.equal(echoImmediate.input, '')
  assert.match(echoImmediate.sending, /发送中/)
  await screenshot('desktop-echo.png')
  await sleep(50)
  const sent = await evaluate(`window.__sent.find(item => item.type === 'send')`)
  assert.equal(sent.mode, 'steer')
  assert.equal(sent.text, '这条要强制插队')
  assert.match(await evaluate(`document.querySelector('.msg-row.is-local .msg-delivery').textContent.replace(/\\s+/g, ' ').trim()`), /已发送/)

  // A queue snapshot echoing the just-sent message must not show it twice: the
  // optimistic row owns the presentation until the durable user message lands.
  const queuedWithEcho = JSON.parse(JSON.stringify(afterSteer))
  queuedWithEcho.revision = 3
  queuedWithEcho.queue.push({ id: 'inbox-echo', placement: 'queued', blocks: [{ type: 'text', text: '这条要强制插队' }] })
  await evaluate(`(() => { window.__fixture = ${JSON.stringify(queuedWithEcho)}; window.__sockets[0].emit({ type: 'view', view: window.__fixture }); })()`)
  await sleep(30)
  assert.equal(await evaluate(`document.querySelectorAll('.queue-item').length`), 1)
  assert.doesNotMatch(await evaluate(`document.querySelector('#queueDock').textContent.replace(/\\s+/g, ' ')`), /这条要强制插队/)
  const queuedEcho = await evaluate(`(() => {
    const delivery = document.querySelector('.msg-row.is-local .msg-delivery');
    const button = delivery?.querySelector('.msg-queue-steer');
    return { text: delivery?.textContent.replace(/\\s+/g, ' ').trim() || '',
      itemId: button?.dataset.itemId || '', disabled: button?.disabled };
  })()`)
  assert.match(queuedEcho.text, /已排队/)
  assert.equal(queuedEcho.itemId, 'inbox-echo')
  assert.equal(queuedEcho.disabled, false, 'the queued echo lost its force-insert action')
  await evaluate(`document.querySelector('.msg-queue-steer').click()`)
  await sleep(25)
  assert.equal(await evaluate(`window.__sent.filter(item => item.type === 'queue.steer').at(-1).itemId`), 'inbox-echo')
  assert.match(await evaluate(`document.querySelector('.msg-queue-steer')?.textContent.replace(/\\s+/g, ' ').trim() || ''`), /插队中/)

  // View refreshes must keep existing nodes, typed text and focus intact.
  await evaluate(`(() => { const input = document.querySelector('#messageInput'); input.focus(); input.value = '我正在输入，不能被刷新打断'; input.setSelectionRange(5, 5); input.dispatchEvent(new Event('input', { bubbles: true })); window.__keepNode = document.querySelector('[data-message-id="m4"]'); window.__keepContext = document.querySelector('[data-message-id="m2"] details'); window.__keepTodo = document.querySelector('#todoDock').firstElementChild; window.__keepComposer = document.querySelector('#composerCard'); window.__keepMode = document.querySelector('.todo-toggle'); window.__keepStats = document.querySelector('#sessionStats'); })()`)
  const updated = JSON.parse(JSON.stringify(afterSteer))
  updated.revision = 4
  updated.messages.push({ id: 'm7', seq: 7, time: Date.now(), role: 'assistant', blocks: [{ type: 'text', text: '新的回复已经到达。' }] })
  updated.messages.push({ id: 'm8', seq: 8, time: Date.now(), role: 'user', blocks: [{ type: 'text', text: '这条要强制插队' }] })
  updated.stats.session.steps = 248
  updated.stats.session.decodeTokens = 18000
  updated.stats.pressure.projectedTokens = 76800
  await evaluate(`(() => { window.__fixture = ${JSON.stringify(updated)}; window.__sockets[0].emit({ type: 'view', view: window.__fixture }); })()`)
  await sleep(30)
  const kept = await evaluate(`(() => {
    const input = document.querySelector('#messageInput');
    return { sameMessage: window.__keepNode === document.querySelector('[data-message-id="m4"]'),
      newExists: Boolean(document.querySelector('[data-message-id="m7"]')),
      sameContext: window.__keepTodo === document.querySelector('#todoDock').firstElementChild,
      sameComposer: window.__keepComposer === document.querySelector('#composerCard'),
      sameToggle: window.__keepMode === document.querySelector('.todo-toggle'),
      sameStats: window.__keepStats === document.querySelector('#sessionStats'),
      focus: document.activeElement === input, value: input.value, caret: input.selectionStart,
      animation: window.__keepNode.getAnimations().length,
      queue: document.querySelector('#queueDock').textContent.replace(/\\s+/g, ' '),
      stats: document.querySelector('#sessionStats').textContent.replace(/\\s+/g, ' ').trim() };
  })()`)
  assert.equal(kept.sameMessage, true)
  assert.equal(kept.newExists, true)
  assert.equal(kept.sameContext, true, 'TODO node was rebuilt on a view refresh')
  assert.equal(kept.sameComposer, true)
  assert.equal(kept.sameToggle, true, 'collapsed TODO row lost node identity')
  assert.equal(kept.sameStats, true, 'statistics footer was rebuilt')
  assert.equal(kept.focus, true)
  assert.equal(kept.value, '我正在输入，不能被刷新打断')
  assert.equal(kept.caret, 5)
  assert.equal(kept.animation, 0, 'reused message replayed its entrance animation')
  const echoSwap = await evaluate(`(() => {
    const row = document.querySelector('[data-message-id="m8"]');
    return { localCount: document.querySelectorAll('.msg-row.is-local').length, exists: Boolean(row),
      noEnter: row?.classList.contains('no-enter'),
      text: row?.textContent.replace(/\\s+/g, ' ').trim() || '',
      occurrences: document.querySelector('#messageList').innerText.split('这条要强制插队').length - 1 };
  })()`)
  assert.equal(echoSwap.exists, true)
  assert.equal(echoSwap.noEnter, true, 'the authoritative message replayed its entrance animation after the echo')
  assert.equal(echoSwap.localCount, 0, 'the local echo stayed after its authoritative message arrived')
  assert.equal(echoSwap.occurrences, 1)
  assert.match(echoSwap.text, /这条要强制插队/)
  assert.match(kept.queue, /更新后的排队内容/)
  assert.match(kept.stats, /上下文 60%/)
  assert.match(kept.stats, /300 tok\/s/)
  assert.match(kept.stats, /缓存命中 99\.6%/)
  assert.doesNotMatch(kept.stats, /2 轮|248 步|105M tok|~/)
  // The popover reads the same live projection and follows later views.
  await evaluate(`document.querySelector('#sessionStats').click()`)
  await sleep(20)
  assert.match(await evaluate(`document.querySelector('#statsPanel').textContent.replace(/\\s+/g, ' ')`), /300 tok\/s.*上下文占用.*60%.*76\.8K \/ 128K/)
  await evaluate(`document.querySelector('.stats-close').click()`)
  assert.equal(await evaluate(`document.querySelector('#statsLayer').hidden`), true)

  // A second human prompt starts a second compact turn: every call is folded
  // into that turn's single process card, including the live turn.
  await evaluate(`(() => { window.__displayMode = 'compact'; window.__sockets[0].emit({ type: 'settings', settings: { displayMode: 'compact' } }) })()`)
  await sleep(30)
  const multiTurnCompact = await evaluate(`(() => ({
    cards: [...document.querySelectorAll('#messageList .process-card')].map((card) => card.querySelector('.process-summary')?.textContent.replace(/\\s+/g, ' ').trim() || ''),
    items: [...document.querySelectorAll('#messageList > [data-message-id]')].map((el) => el.dataset.messageId),
  }))()`)
  assert.equal(multiTurnCompact.cards.length, 2)
  assert.match(multiTurnCompact.cards[0], /过程/)
  assert.match(multiTurnCompact.cards[0], /工具 1/)
  assert.match(multiTurnCompact.cards[1], /正在工作/)
  assert.equal(multiTurnCompact.items.filter((id) => id.startsWith('process:')).length, 2)
  await evaluate(`(() => { window.__displayMode = 'standard'; window.__sockets[0].emit({ type: 'settings', settings: { displayMode: 'standard' } }) })()`)
  await sleep(30)
  assert.equal(await evaluate(`document.querySelector('#sessionApp').dataset.displayMode`), 'standard')

  // Streaming chunks update one persistent bubble body instead of rebuilding the row.
  await evaluate(`(() => { window.__streamSocket = window.__sockets[0]; window.__streamSocket.emit({ type: 'streaming', streaming: { attemptId: 'live', reasoning: '先想一想下一步。', text: '第一段' } }); })()`)
  await sleep(30)
  const streamBefore = await evaluate(`(() => {
    window.__streamRow = document.querySelector('.msg-row.is-streaming');
    window.__streamThink = document.querySelector('.think-disclosure.is-streaming');
    return { text: document.querySelector('.streaming-body').textContent,
      hasRow: Boolean(window.__streamRow),
      reasoning: document.querySelector('.streaming-reasoning')?.textContent || '',
      thinkOpen: window.__streamThink?.open === true,
      thinkVisible: !(window.__streamThink?.hidden ?? true),
      trackAnim: getComputedStyle(document.querySelector('.think-disclosure.is-streaming .think-preview-track')).animationName,
      preview: document.querySelector('.think-disclosure.is-streaming .think-preview').textContent };
  })()`)
  assert.equal(streamBefore.hasRow, true)
  assert.match(streamBefore.text, /第一段/)
  assert.match(streamBefore.reasoning, /先想一想下一步/)
  assert.equal(streamBefore.thinkOpen, false, 'streaming reasoning should stay collapsed by default')
  assert.equal(streamBefore.thinkVisible, true)
  assert.match(streamBefore.trackAnim, /think-preview-scroll/)
  assert.match(streamBefore.preview, /先想一想下一步/)
  await evaluate(`window.__sockets[0].emit({ type: 'streaming', streaming: { attemptId: 'live', reasoning: '先想一想下一步。再检查一下。', text: '第一段，第二段' } })`)
  await sleep(30)
  assert.equal(await evaluate(`window.__streamRow === document.querySelector('.msg-row.is-streaming')`), true)
  assert.equal(await evaluate(`window.__streamThink === document.querySelector('.think-disclosure.is-streaming')`), true)
  assert.match(await evaluate(`document.querySelector('.streaming-body').textContent`), /第二段/)
  assert.match(await evaluate(`document.querySelector('.streaming-reasoning').textContent`), /再检查一下/)
  assert.match(await evaluate(`document.querySelector('.think-disclosure.is-streaming .think-preview').textContent`), /再检查一下/)
  assert.equal(await evaluate(`document.querySelector('.think-disclosure.is-streaming').open`), false)
  await evaluate(`document.querySelector('.think-disclosure.is-streaming .think-summary').click()`)
  assert.equal(await evaluate(`document.querySelector('.think-disclosure.is-streaming').open`), true)
  await evaluate(`document.querySelector('.think-disclosure.is-streaming .think-summary').click()`)
  await screenshot('desktop-streaming.png')

  // A response can be lost when iOS swaps the browser socket on foreground.
  // The pending send must be replayed on the new socket with the same request
  // id, then clear the composer from the cached/idempotent result.
  await evaluate(`(() => {
    window.__dropSendResult = true;
    window.__socketCountBeforeDrop = window.__sockets.length;
    const input = document.querySelector('#messageInput');
    input.value = '断线后自动确认'; input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#composerForm').requestSubmit();
  })()`)
  await sleep(40)
  assert.equal(await evaluate(`document.querySelector('#sendBtn').disabled`), true, 'send spinner did not start')
  assert.match(await evaluate(`document.querySelector('#sendBtn').textContent.replace(/\\s+/g, ' ').trim()`), /发送中/)
  const firstDroppedSend = await evaluate(`window.__sent.filter(item => item.type === 'send' && item.text === '断线后自动确认').at(-1)`)
  assert.ok(firstDroppedSend.requestId)
  await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`)
  await sleep(100)
  const replay = await evaluate(`({
    sockets: window.__sockets.length,
    sends: window.__sent.filter(item => item.type === 'send' && item.text === '断线后自动确认'),
    input: document.querySelector('#messageInput').value,
    inputDisabled: document.querySelector('#messageInput').disabled,
    label: document.querySelector('#sendBtn').textContent.replace(/\\s+/g, ' ').trim()
  })`)
  assert.equal(replay.sockets, await evaluate(`window.__socketCountBeforeDrop + 1`), 'foreground did not replace the socket')
  assert.equal(replay.sends.length, 2, 'pending send was not replayed exactly once')
  assert.equal(replay.sends[1].requestId, firstDroppedSend.requestId, 'replay changed the idempotency id')
  assert.equal(replay.input, '')
  assert.equal(replay.inputDisabled, false, 'composer stayed locked after replay result')
  assert.doesNotMatch(replay.label, /发送中/)

  // Attachments upload as soon as they are picked; sending waits for that
  // upload and never initializes a second one.
  await evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['png'], 'picked.png', { type: 'image/png' }));
    const input = document.querySelector('#imageInput');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await sleep(80)
  const uploadReady = await evaluate(`({ calls: window.__uploads.slice(), chip: document.querySelector('.attachment-chip')?.className,
    label: document.querySelector('.attachment-chip')?.textContent.replace(/\\s+/g, ' ') || '' })`)
  assert.deepEqual(uploadReady.calls, ['init', 'chunk', 'finish'], 'picked attachment was not uploaded immediately')
  assert.match(uploadReady.chip, /is-ready/)
  assert.match(uploadReady.label, /picked\.png.*已就绪，等待发送/)
  await evaluate(`(() => { const input = document.querySelector('#messageInput'); input.value = '带图发送'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#composerForm').requestSubmit(); })()`)
  const imageEcho = await evaluate(`(() => {
    const row = [...document.querySelectorAll('.msg-row.is-local')].at(-1);
    const img = row?.querySelector('.msg-image img');
    return { text: row?.textContent.replace(/\\s+/g, ' ').trim() || '', src: img?.getAttribute('src') || '' };
  })()`)
  assert.match(imageEcho.text, /带图发送/)
  assert.match(imageEcho.src, /^blob:/, 'the sent image did not appear from its local preview immediately')
  await sleep(50)
  const uploadSend = await evaluate(`window.__sent.filter(item => item.type === 'send').at(-1)`)
  assert.equal(uploadSend.text, '带图发送')
  assert.deepEqual(uploadSend.uploadIds, ['11111111-1111-4111-8111-111111111111'])
  assert.deepEqual(await evaluate(`window.__uploads.slice()`), ['init', 'chunk', 'finish'], 'send started a duplicate upload')
  assert.equal(await evaluate(`document.querySelectorAll('.attachment-chip').length`), 0)

  // Once the authoritative message lands, the local echo swaps to it without
  // replaying the entrance animation and keeps the blob preview on screen
  // until the server image has loaded.
  const localBeforeImageSwap = await evaluate(`document.querySelectorAll('.msg-row.is-local').length`)
  const withImage = JSON.parse(JSON.stringify(updated))
  withImage.revision = 5
  withImage.messages.push({
    id: 'm9', seq: 9, time: Date.now(), role: 'user',
    blocks: [{ type: 'text', text: '带图发送' }, { type: 'image', attachment: { attachmentId: 'att-local-preview', name: 'picked.png', mediaType: 'image/png', bytes: 3, width: 10, height: 10 } }],
  })
  await evaluate(`(() => { window.__fixture = ${JSON.stringify(withImage)}; window.__sockets.at(-1).emit({ type: 'view', view: window.__fixture }); })()`)
  await sleep(30)
  const imageSwap = await evaluate(`(() => {
    const row = document.querySelector('[data-message-id="m9"]');
    const img = row?.querySelector('.msg-image img');
    return { exists: Boolean(row), noEnter: row?.classList.contains('no-enter'),
      text: row?.textContent.replace(/\\s+/g, ' ').trim() || '',
      src: img?.getAttribute('src') || '', remote: img?.dataset.remoteSrc || '',
      buttonSrc: row?.querySelector('.image-button')?.dataset.src || '' };
  })()`)
  assert.equal(imageSwap.exists, true)
  assert.equal(imageSwap.noEnter, true)
  assert.equal(await evaluate(`document.querySelectorAll('.msg-row.is-local').length`), localBeforeImageSwap - 1)
  assert.match(imageSwap.text, /带图发送/)
  assert.match(imageSwap.src, /^blob:/, 'the local image preview was replaced before the server image was ready')
  assert.match(imageSwap.remote, /att-local-preview/)
  assert.match(imageSwap.buttonSrc, /att-local-preview/)
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-message-id="m9"] .msg-image img')).objectFit`), 'contain')

  // A tall screenshot is scaled down in full instead of being cropped to a
  // fixed-height cover; clicking it still opens the uncropped lightbox.
  const imageFit = await evaluate(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 100; canvas.height = 400;
    const context = canvas.getContext('2d');
    context.fillStyle = '#3a7'; context.fillRect(0, 0, 100, 400);
    const wrap = document.createElement('div');
    wrap.className = 'msg-images';
    wrap.style.cssText = 'position:fixed;left:0;top:0;width:600px;visibility:hidden';
    wrap.innerHTML = '<figure class="msg-image"><button type="button" class="image-button"><img src="' + canvas.toDataURL('image/png') + '" width="100" height="400"></button></figure>';
    document.body.append(wrap);
    const img = wrap.querySelector('img');
    await img.decode();
    const imageRect = img.getBoundingClientRect();
    const buttonRect = wrap.querySelector('.image-button').getBoundingClientRect();
    const result = { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight,
      width: imageRect.width, height: imageRect.height, buttonWidth: buttonRect.width,
      objectFit: getComputedStyle(img).objectFit };
    wrap.remove();
    return result;
  })()`)
  assert.equal(imageFit.naturalWidth, 100)
  assert.equal(imageFit.naturalHeight, 400)
  assert.ok(imageFit.height <= 310.5, `tall image was cropped: height ${imageFit.height}`)
  assert.ok(imageFit.buttonWidth < 200, `tall image still filled the dialog: ${imageFit.buttonWidth}px`)
  assert.ok(Math.abs(imageFit.width / imageFit.height - 0.25) < 0.03, `image aspect ratio was distorted: ${imageFit.width}x${imageFit.height}`)
  assert.equal(imageFit.objectFit, 'contain')

  // A rejected send removes the optimistic row and restores the draft with
  // attachments marked for re-upload rather than reusing a stale upload.
  await evaluate(`(() => {
    window.__failSendOnce = true;
    const transfer = new DataTransfer();
    transfer.items.add(new File(['x'], 'retry.png', { type: 'image/png' }));
    const input = document.querySelector('#imageInput');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await sleep(80)
  await evaluate(`(() => { const input = document.querySelector('#messageInput'); input.value = '发送失败也要保留草稿'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#composerForm').requestSubmit(); })()`)
  assert.match(await evaluate(`[...document.querySelectorAll('.msg-row.is-local')].at(-1)?.textContent || ''`), /发送失败也要保留草稿/)
  await sleep(50)
  const failedSend = await evaluate(`(() => ({
    input: document.querySelector('#messageInput').value,
    inputDisabled: document.querySelector('#messageInput').disabled,
    chip: document.querySelector('.attachment-chip')?.className || '',
    chipText: document.querySelector('.attachment-chip')?.textContent.replace(/\\s+/g, ' ').trim() || '',
    notice: document.querySelector('#composerNotice').textContent.replace(/\\s+/g, ' ').trim(),
    localText: [...document.querySelectorAll('.msg-row.is-local')].map(row => row.textContent).join(' '),
  }))()`)
  assert.equal(failedSend.input, '发送失败也要保留草稿')
  assert.equal(failedSend.inputDisabled, false)
  assert.match(failedSend.chip, /is-pending/)
  assert.match(failedSend.chipText, /retry\.png.*待上传/)
  assert.match(failedSend.notice, /消息发送失败/)
  assert.doesNotMatch(failedSend.localText, /发送失败也要保留草稿/)
  await evaluate(`document.querySelector('.attachment-chip .chip-remove')?.click()`)
  await evaluate(`(() => { const input = document.querySelector('#messageInput'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); })()`)
  await sleep(20)

  // Desktop Enter sends; a touch-primary device lets Enter insert a newline
  // and only the explicit Send path may dispatch a send request.
  const desktopEnter = await evaluate(`(() => {
    const input = document.querySelector('#messageInput'); input.focus(); input.value = '桌面回车发送';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true });
    const dispatchResult = input.dispatchEvent(event);
    return { prevented: event.defaultPrevented, dispatchResult };
  })()`)
  assert.equal(desktopEnter.prevented, true)
  await sleep(50)
  assert.equal(await evaluate(`window.__sent.filter(item => item.type === 'send').at(-1).text`), '桌面回车发送')

  // iPhone-sized layout: pinning the document root to the keyboard-free visual
  // height leaves no scroll range for Safari to push the composer out of view.
  // The geometry function itself is tested separately in test/viewport.test.js.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
  await evaluate(`(() => { document.documentElement.style.setProperty('--app-height', '500px'); document.documentElement.classList.add('keyboard-open'); window.scrollTo(0, 0); })()`)
  await sleep(60)
  const mobile = await evaluate(`(() => {
    const app = document.querySelector('#sessionApp').getBoundingClientRect();
    const dock = document.querySelector('.bottom-dock').getBoundingClientRect();
    const composer = document.querySelector('#composerCard').getBoundingClientRect();
    window.scrollTo(0, 300);
    const scrollAfterAttempt = window.scrollY;
    window.scrollTo(0, 0);
    return { top: app.top, height: app.height, width: app.width, dockTop: dock.top, dockBottom: dock.bottom,
      composerTop: composer.top, composerBottom: composer.bottom, innerWidth, scrollWidth: document.documentElement.scrollWidth,
      viewportHeight: window.visualViewport.height,
      rootHeight: document.documentElement.getBoundingClientRect().height,
      rootScrollHeight: document.documentElement.scrollHeight,
      bodyHeight: document.body.getBoundingClientRect().height, scrollY: window.scrollY, scrollAfterAttempt };
  })()`)
  assert.equal(Math.round(mobile.top), 0)
  assert.equal(Math.round(mobile.height), 500)
  assert.equal(Math.round(mobile.width), 390)
  assert.equal(Math.round(mobile.rootHeight), 500)
  assert.equal(Math.round(mobile.bodyHeight), 500)
  assert.equal(mobile.scrollY, 0)
  assert.equal(mobile.scrollAfterAttempt, 0, 'document still has a scroll range Safari can consume')
  assert.ok(mobile.dockBottom <= 500.5 && mobile.dockBottom >= 499, `dock bottom ${mobile.dockBottom}`)
  assert.ok(mobile.composerBottom <= 500.5)
  assert.ok(mobile.composerTop >= 200, 'composer was pushed above the visible app')
  assert.ok(mobile.scrollWidth <= mobile.innerWidth)
  const mobileTable = await evaluate(`(() => {
    const bubble = [...document.querySelectorAll('#messageList .msg-row.is-assistant .bubble')]
      .find((el) => el.textContent.includes('正在更新界面与排队逻辑'));
    const wraps = bubble ? [...bubble.querySelectorAll('.md-table-wrap')] : [];
    const wide = wraps.at(-1);
    return {
      count: wraps.length,
      viewport: innerWidth,
      pageWidth: document.documentElement.scrollWidth,
      wrapperWidth: wide?.clientWidth ?? 0,
      contentWidth: wide?.scrollWidth ?? 0,
      firstWidth: wraps[0]?.clientWidth ?? 0,
    };
  })()`)
  assert.equal(mobileTable.count, 2)
  assert.ok(mobileTable.firstWidth <= mobileTable.viewport)
  assert.ok(mobileTable.wrapperWidth <= mobileTable.viewport)
  assert.ok(mobileTable.contentWidth > mobileTable.wrapperWidth, 'wide table should scroll inside its wrapper on a phone')
  assert.ok(mobileTable.pageWidth <= mobileTable.viewport, 'table must not widen the phone page')
  // There is real conversation space above the bottom dock when the keyboard is open.
  assert.ok(mobile.dockTop - mobile.top >= 90, `dock consumed too much of the keyboard-open viewport: ${mobile.dockTop - mobile.top}`)
  await screenshot('mobile-keyboard.png')

  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  assert.equal(await evaluate(`matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && matchMedia('(hover: none)').matches)`), true)
  const mobileEnter = await evaluate(`(() => {
    const input = document.querySelector('#messageInput'); input.focus(); input.value = '手机只换行';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    window.__sendCountBeforeEnter = window.__sent.filter(item => item.type === 'send').length;
    const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true });
    const dispatchResult = input.dispatchEvent(event);
    return { prevented: event.defaultPrevented, dispatchResult };
  })()`)
  assert.equal(mobileEnter.prevented, false)
  await sleep(40)
  assert.equal(await evaluate(`window.__sent.filter(item => item.type === 'send').length === window.__sendCountBeforeEnter`), true)
  assert.equal(await evaluate(`document.querySelector('#messageInput').value`), '手机只换行')

  // Drive the real viewport handler through two focus cycles with a fake
  // visualViewport: first keyboard open pins, dismissal releases and blurs
  // the retained Safari focus (removing its accessory bar), second open pins
  // again instead of reusing stale state.
  const viewportCycle = await evaluate(`(async () => {
    const input = document.querySelector('#messageInput');
    input.blur();
    document.documentElement.style.removeProperty('--app-height');
    document.documentElement.classList.remove('keyboard-open');
    const native = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const fake = { height: 844, offsetTop: 0, scale: 1 };
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fake });
    const raf = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const state = () => ({ rootHeight: document.documentElement.getBoundingClientRect().height,
      variable: document.documentElement.style.getPropertyValue('--app-height'),
      keyboard: document.documentElement.classList.contains('keyboard-open'),
      focused: document.activeElement === input });
    fake.height = 416; input.focus(); window.dispatchEvent(new Event('resize')); await raf();
    const firstOpen = state();
    // Safari keeps focus after hiding the keyboard via its accessory bar.
    fake.height = 844; window.dispatchEvent(new Event('resize')); await raf(); await new Promise(resolve => setTimeout(resolve, 40));
    const dismissedImmediate = state();
    // A quick second tap cancels the pending focus release even before the
    // visual viewport reports the keyboard again.
    input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    fake.height = 416; input.focus(); window.dispatchEvent(new Event('resize')); await raf();
    const secondOpen = state();
    await new Promise(resolve => setTimeout(resolve, 700));
    const secondStillOpen = state();
    // A genuine stable dismissal releases Safari's retained text focus.
    fake.height = 844; window.dispatchEvent(new Event('resize')); await raf();
    await new Promise(resolve => setTimeout(resolve, 700));
    const dismissedAfterDelay = state();
    input.blur(); fake.height = 844; window.dispatchEvent(new Event('resize')); await raf();
    if (native) Object.defineProperty(window, 'visualViewport', native);
    document.documentElement.style.removeProperty('--app-height');
    document.documentElement.classList.remove('keyboard-open');
    return { firstOpen, dismissedImmediate, secondOpen, secondStillOpen, dismissedAfterDelay };
  })()`)
  assert.deepEqual(viewportCycle.firstOpen, { rootHeight: 416, variable: '416px', keyboard: true, focused: true })
  assert.deepEqual(viewportCycle.dismissedImmediate, { rootHeight: 844, variable: '', keyboard: false, focused: true })
  assert.deepEqual(viewportCycle.secondOpen, { rootHeight: 416, variable: '416px', keyboard: true, focused: true })
  assert.deepEqual(viewportCycle.secondStillOpen, { rootHeight: 416, variable: '416px', keyboard: true, focused: true })
  assert.deepEqual(viewportCycle.dismissedAfterDelay, { rootHeight: 844, variable: '', keyboard: false, focused: false })

  // The summary bar stays a single line on a phone too, and its detail panel
  // fits inside the narrow viewport when opened.
  await sleep(30)
  const mobileStats = await evaluate(`(() => {
    const bar = document.querySelector('#sessionStats');
    const rect = bar.getBoundingClientRect();
    return { hidden: bar.hidden, height: rect.height, width: rect.width, viewport: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      count: bar.querySelectorAll('.stat-group').length,
      text: bar.textContent.replace(/\\s+/g, ' ').trim() };
  })()`)
  assert.equal(mobileStats.hidden, false)
  assert.ok(mobileStats.height <= 30, `mobile summary bar wrapped: ${mobileStats.height}px`)
  assert.ok(mobileStats.width <= mobileStats.viewport)
  assert.ok(mobileStats.scrollWidth <= mobileStats.viewport)
  assert.match(mobileStats.text, /上下文 \d+%/)
  assert.ok(mobileStats.count >= 1)
  await evaluate(`document.querySelector('#sessionStats').click()`)
  await sleep(350)
  const mobileStatsPanel = await evaluate(`(() => {
    const rect = document.querySelector('#statsPanel').getBoundingClientRect();
    const body = document.querySelector('#statsPanelBody');
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      viewport: innerWidth, innerHeight, visible: !document.querySelector('#statsLayer').hidden,
      scrollHeight: body.scrollHeight, clientHeight: body.clientHeight };
  })()`)
  assert.equal(mobileStatsPanel.visible, true)
  assert.ok(mobileStatsPanel.left >= 0 && mobileStatsPanel.right <= mobileStatsPanel.viewport + 0.5)
  assert.ok(mobileStatsPanel.top >= 0 && mobileStatsPanel.bottom <= mobileStatsPanel.innerHeight + 0.5)
  assert.ok(mobileStatsPanel.scrollHeight <= mobileStatsPanel.clientHeight + 1,
    `mobile sheet clips its content: ${mobileStatsPanel.scrollHeight}/${mobileStatsPanel.clientHeight}`)
  await screenshot('mobile-stats.png')

  // Swipe the grabber down to dismiss the bottom sheet.
  const dragResult = await evaluate(`(() => {
    const panel = document.querySelector('#statsPanel');
    const grab = panel.querySelector('.stats-sheet-grab');
    const rect = grab.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const fire = (type, clientY) => grab.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 42, pointerType: 'touch', isPrimary: true,
      clientX: x, clientY, button: 0,
    }));
    fire('pointerdown', y);
    fire('pointermove', y + 40);
    const midway = panel.style.transform;
    fire('pointermove', y + 140);
    const beforeUp = panel.style.transform;
    fire('pointerup', y + 140);
    return { midway, beforeUp };
  })()`)
  assert.match(dragResult.midway, /translateY/)
  assert.match(dragResult.beforeUp, /translateY/)
  assert.equal(await evaluate(`document.querySelector('#statsLayer').hidden`), true)

  await evaluate(`document.querySelectorAll('.toast-close').forEach((button) => button.click())`)
  await sleep(260)

  // The relay renders review approvals in one bottom sheet: the topbar owns
  // the fullscreen entry, the body scrolls, and the action footer stays pinned.
  await evaluate(`(() => {
    window.__fixture.pending = ${JSON.stringify([reviewPending])};
    window.__sockets.at(-1).emit({ type: 'view', view: JSON.parse(JSON.stringify(window.__fixture)) });
  })()`)
  await sleep(320)
  await evaluate(`(() => {
    if (!window.__reviewTransitionWrapped && typeof document.startViewTransition === 'function') {
      window.__reviewTransitionWrapped = true;
      window.__reviewTransitions = 0;
      const native = document.startViewTransition.bind(document);
      document.startViewTransition = (callback) => {
        window.__reviewTransitions += 1;
        return native(callback);
      };
    }
    return window.__reviewTransitions ?? null;
  })()`)
  assert.equal(await evaluate("typeof document.startViewTransition"), 'function',
    'view transitions are available in the smoke browser')
  const reviewCompact = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const body = document.querySelector('#blockerDialogBody');
    const card = body.querySelector('.review-card');
    const topbar = dialog.querySelector('.blocker-topbar');
    const expand = dialog.querySelector('.blocker-review-expand');
    const exit = dialog.querySelector('.blocker-review-exit');
    const footer = card?.querySelector('.arf-action-row');
    const shellTopbar = document.querySelector('.topbar')?.getBoundingClientRect() || null;
    const sheetRect = dialog.getBoundingClientRect();
    const geometry = (() => {
      const rect = card?.getBoundingClientRect();
      const bodyRect = body.getBoundingClientRect();
      const stack = body.querySelector('.blocker-detail-stack');
      const native = body.querySelector('#blockerNativeCards');
      const command = card?.querySelector('.arf-compact-command');
      const verdict = card?.querySelector('.arf-verdict');
      return {
        viewport: innerWidth,
        cardLeft: rect?.left || 0, cardRight: rect?.right || 0,
        cardClientWidth: card?.clientWidth || 0, cardScrollWidth: card?.scrollWidth || 0,
        bodyLeft: bodyRect.left, bodyRight: bodyRect.right,
        bodyClientWidth: body.clientWidth, bodyScrollWidth: body.scrollWidth,
        stackWidth: stack?.getBoundingClientRect().width || 0,
        nativeWidth: native?.getBoundingClientRect().width || 0,
        commandRight: command?.getBoundingClientRect().right || 0,
        verdictRight: verdict?.getBoundingClientRect().right || 0,
        documentWidth: document.documentElement.scrollWidth,
        nativeGridColumns: native ? getComputedStyle(native).gridTemplateColumns : '',
      };
    })();
    const forward = (() => {
      const input = card?.querySelector('[data-review-forward]');
      const style = input ? getComputedStyle(input) : null;
      const rect = input?.getBoundingClientRect();
      return {
        exists: Boolean(input),
        checked: input?.checked,
        disabled: input?.disabled,
        appearance: style?.appearance || '',
        width: rect?.width || 0,
        height: rect?.height || 0,
        display: style?.display || '',
        visibility: style?.visibility || '',
        label: input?.closest('.arf-check')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      };
    })();
    const layout = (() => {
      const frame = card?.querySelector('.arf-card');
      const frameStyle = frame ? getComputedStyle(frame) : null;
      const verdict = card?.querySelector('.arf-verdict');
      const title = dialog.querySelector('#blockerDialogTitle');
      const kicker = dialog.querySelector('.blocker-topbar-kicker');
      const footnote = document.querySelector('.blocker-footnote');
      const verdictText = card?.querySelector('.arf-verdict-text');
      const verdictReason = card?.querySelector('.arf-verdict-reason');
      const verdictLabel = card?.querySelector('.arf-verdict-label');
      const textarea = card?.querySelector('.arf-textarea');
      const button = card?.querySelector('.arf-btn');
      const bodyRect = body.getBoundingClientRect();
      const footerRect = footer?.getBoundingClientRect();
      const footnoteLines = footnote ? (() => {
        const range = document.createRange();
        range.selectNodeContents(footnote);
        return range.getClientRects().length;
      })() : 0;
      return {
        frameBorder: frameStyle?.borderTopWidth || '',
        frameRadius: frameStyle?.borderTopLeftRadius || '',
        frameBackground: frameStyle?.backgroundColor || '',
        frameShadow: frameStyle?.boxShadow || '',
        expandInTopbar: Boolean(expand && topbar?.contains(expand)),
        expandTop: expand?.getBoundingClientRect().top || 0,
        expandHeight: expand?.getBoundingClientRect().height || 0,
        verdictTop: verdict?.getBoundingClientRect().top || 0,
        noStrip: !card?.querySelector('.arf-strip'),
        topbarTitle: title?.textContent.trim() || '',
        topbarKicker: kicker?.textContent.trim() || '',
        titleFont: title ? parseFloat(getComputedStyle(title).fontSize) : 0,
        verdictFont: verdictText ? parseFloat(getComputedStyle(verdictText).fontSize) : 0,
        verdictLabelFont: verdictLabel ? parseFloat(getComputedStyle(verdictLabel).fontSize) : 0,
        verdictTextBottom: verdictText?.getBoundingClientRect().bottom || 0,
        verdictReasonBottom: verdictReason?.getBoundingClientRect().bottom || 0,
        textareaFont: textarea ? parseFloat(getComputedStyle(textarea).fontSize) : 0,
        buttonFont: button ? parseFloat(getComputedStyle(button).fontSize) : 0,
        footerTop: footerRect?.top || 0,
        footerBottom: footerRect?.bottom || 0,
        bodyBottom: bodyRect.bottom,
        footerBackground: footer ? getComputedStyle(footer).backgroundColor : '',
        footnoteText: footnote?.textContent.trim() || '',
        footnoteWhiteSpace: footnote ? getComputedStyle(footnote).whiteSpace : '',
        footnoteLines,
        footnoteScrollWidth: footnote?.scrollWidth || 0,
        footnoteClientWidth: footnote?.clientWidth || 0,
      };
    })();
    return {
      hidden: document.querySelector('#blockerLayer').hidden,
      card: Boolean(card),
      pluginCard: Boolean(body.querySelector('.arf-root')),
      text: card?.innerText.replace(/\\s+/g, ' ').trim() || '',
      expand: expand?.textContent.replace(/\\s+/g, ' ').trim() || '',
      expandVisible: Boolean(expand && !expand.hidden && getComputedStyle(expand).display !== 'none'),
      expandInCard: Boolean(card?.querySelector('[data-action="review-expand"]')),
      exitVisible: Boolean(exit && !exit.hidden && getComputedStyle(exit).display !== 'none'),
      reason: card?.querySelector('[data-review-reason-text]')?.textContent || '',
      commandTitle: card?.querySelector('.arf-compact-command-code')?.getAttribute('title') || '',
      rail: Boolean(card?.querySelector('.arf-rail')),
      annotations: (window.__reviewAnnotations || []).slice(),
      geometry,
      forward,
      layout,
      sheet: {
        top: sheetRect.top,
        height: sheetRect.height,
        bottom: sheetRect.bottom,
        maxHeight: getComputedStyle(dialog).maxHeight,
        topbarBottom: shellTopbar?.bottom || 0,
        viewportHeight: innerHeight,
      },
    };
  })()`)
  assert.equal(reviewCompact.hidden, false)
  assert.equal(reviewCompact.card, true)
  assert.equal(reviewCompact.pluginCard, false, 'the relay review card must not execute the plugin bundle')
  assert.equal(reviewCompact.layout.noStrip, true, 'the duplicated yellow banner must be gone')
  assert.equal(reviewCompact.expandInCard, false, 'the review card must not carry its own fullscreen button')
  assert.equal(reviewCompact.expandVisible, true, 'the fullscreen entry must be visible in the top bar')
  assert.equal(reviewCompact.exitVisible, false)
  assert.ok(reviewCompact.sheet.height > reviewCompact.sheet.viewportHeight * 0.5,
    `the review sheet is still capped at half the viewport: ${JSON.stringify(reviewCompact.sheet)}`)
  assert.ok(reviewCompact.sheet.top >= reviewCompact.sheet.topbarBottom - 1,
    `the review sheet covers the conversation header: ${JSON.stringify(reviewCompact.sheet)}`)
  assert.ok(parseFloat(reviewCompact.sheet.maxHeight) <= reviewCompact.sheet.viewportHeight - reviewCompact.sheet.topbarBottom + 1,
    `the review sheet can still grow over the conversation header: ${JSON.stringify(reviewCompact.sheet)}`)
  assert.equal(reviewCompact.layout.topbarTitle, '会话正在等待你的决定')
  assert.equal(reviewCompact.layout.topbarKicker, '会话被阻塞')
  assert.doesNotMatch(reviewCompact.text, /等待你的决定/)
  assert.match(reviewCompact.expand, /全屏检查/)
  assert.match(reviewCompact.reason, /构建中继并写入工作区外的产物目录/)
  assert.equal(reviewCompact.commandTitle, reviewCommand)
  assert.equal(reviewCompact.rail, false, 'the compact card must not mount the command inspector')
  assert.equal(reviewCompact.annotations.length, 0, 'annotations must wait for the fullscreen inspector')
  assert.ok(reviewCompact.geometry.cardRight <= reviewCompact.geometry.bodyRight + 1,
    `the review card exceeds the sheet body on a phone: ${JSON.stringify(reviewCompact.geometry)}`)
  assert.ok(reviewCompact.geometry.cardScrollWidth <= reviewCompact.geometry.cardClientWidth + 1,
    `the review card contains horizontal overflow: ${JSON.stringify(reviewCompact.geometry)}`)
  assert.ok(reviewCompact.geometry.bodyScrollWidth <= reviewCompact.geometry.bodyClientWidth + 1,
    `the blocker sheet scrolls horizontally: ${JSON.stringify(reviewCompact.geometry)}`)
  assert.ok(reviewCompact.geometry.documentWidth <= reviewCompact.geometry.viewport,
    `the review card widens the phone page: ${JSON.stringify(reviewCompact.geometry)}`)
  assert.ok(reviewCompact.geometry.verdictRight <= reviewCompact.geometry.cardRight + 1,
    `the review opinion exceeds the card: ${JSON.stringify(reviewCompact.geometry)}`)
  assert.ok(reviewCompact.geometry.commandRight <= reviewCompact.geometry.cardRight + 1,
    `the compact command exceeds the card: ${JSON.stringify(reviewCompact.geometry)}`)
  assert.ok(reviewCompact.geometry.nativeWidth <= reviewCompact.geometry.stackWidth + 1,
    `the native card column exceeds the detail stack: ${JSON.stringify(reviewCompact.geometry)}`)
  assert.ok(reviewCompact.geometry.cardClientWidth >= reviewCompact.geometry.bodyClientWidth - 1,
    `the review card should use the sheet's full width: ${JSON.stringify(reviewCompact.geometry)}`)
  assert.equal(reviewCompact.forward.exists, true, 'the review card must expose its forward checkbox')
  assert.equal(reviewCompact.forward.checked, true, 'forward must default checked with defaultForward')
  assert.equal(reviewCompact.forward.disabled, false)
  assert.ok(reviewCompact.forward.width >= 14 && reviewCompact.forward.height >= 14,
    `the forward checkbox is not laid out: ${JSON.stringify(reviewCompact.forward)}`)
  assert.notEqual(reviewCompact.forward.appearance, 'none',
    `the forward checkbox lost its native appearance: ${JSON.stringify(reviewCompact.forward)}`)
  assert.equal(reviewCompact.layout.frameBorder, '0px', 'the review card must not draw another card inside the sheet')
  assert.equal(reviewCompact.layout.frameRadius, '0px', 'the review card must not round another card inside the sheet')
  assert.equal(reviewCompact.layout.frameBackground, 'rgba(0, 0, 0, 0)',
    'the review card must not paint another card inside the sheet')
  assert.equal(reviewCompact.layout.frameShadow, 'none', 'the review card must not shadow another card inside the sheet')
  assert.equal(reviewCompact.layout.expandInTopbar, true, 'the fullscreen entry must sit in the top bar')
  assert.ok(reviewCompact.layout.expandTop < reviewCompact.layout.verdictTop,
    `the fullscreen entry must be above the review opinion: ${JSON.stringify(reviewCompact.layout)}`)
  assert.ok(reviewCompact.layout.expandHeight >= 40,
    `the fullscreen entry is too small to tap: ${JSON.stringify(reviewCompact.layout)}`)
  assert.ok(reviewCompact.layout.titleFont >= 22,
    `the sheet title is too small: ${JSON.stringify(reviewCompact.layout)}`)
  assert.ok(reviewCompact.layout.verdictFont >= 16,
    `the review body is too small: ${JSON.stringify(reviewCompact.layout)}`)
  assert.ok(reviewCompact.layout.verdictLabelFont >= 14,
    `the review label is too small: ${JSON.stringify(reviewCompact.layout)}`)
  assert.ok(reviewCompact.layout.verdictReasonBottom - reviewCompact.layout.verdictTextBottom >= 9,
    `the review opinion sits too close to its card border: ${JSON.stringify(reviewCompact.layout)}`)
  assert.ok(reviewCompact.layout.textareaFont >= 16,
    `the note field is too small: ${JSON.stringify(reviewCompact.layout)}`)
  assert.ok(reviewCompact.layout.buttonFont >= 16,
    `the action label is too small: ${JSON.stringify(reviewCompact.layout)}`)
  assert.ok(Math.abs(reviewCompact.layout.footerBottom - reviewCompact.layout.bodyBottom) <= 2,
    `the action footer is not pinned to the sheet bottom: ${JSON.stringify(reviewCompact.layout)}`)
  assert.equal(reviewCompact.layout.footnoteText, '关闭详情不会处理请求，会话会继续保持阻塞')
  assert.equal(reviewCompact.layout.footnoteWhiteSpace, 'nowrap')
  assert.ok(reviewCompact.layout.footnoteLines <= 1,
    `the blocker footnote wraps: ${JSON.stringify(reviewCompact.layout)}`)
  assert.ok(reviewCompact.layout.footnoteScrollWidth <= reviewCompact.layout.footnoteClientWidth + 1,
    `the blocker footnote is clipped: ${JSON.stringify(reviewCompact.layout)}`)
  await screenshot('mobile-review-compact.png')

  await evaluate(`document.querySelector('#blockerDialogBody [data-review-forward]').click()`)
  await sleep(30)
  assert.equal(await evaluate(`document.querySelector('#blockerDialogBody [data-review-forward]')?.checked`), false,
    'clicking the forward checkbox must uncheck it')
  await evaluate(`document.querySelector('#blockerDialogBody [data-review-forward]').click()`)
  await sleep(30)
  assert.equal(await evaluate(`document.querySelector('#blockerDialogBody [data-review-forward]')?.checked`), true,
    'clicking the forward checkbox again must check it')

  await evaluate(`document.querySelector('#blockerDialog [data-action="review-expand"]').click()`)
  await sleep(400)
  assert.ok((await evaluate('window.__reviewTransitions')) >= 1,
    'expanding the review sheet must run a view transition')
  const reviewExpanded = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const body = document.querySelector('#blockerDialogBody');
    const card = body.querySelector('.review-card');
    const codeRows = [...card.querySelectorAll('.arf-code-row')];
    const layer = document.querySelector('#blockerLayer').getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    const topbar = dialog.querySelector('.blocker-topbar');
    const expand = dialog.querySelector('.blocker-review-expand');
    const exit = dialog.querySelector('.blocker-review-exit');
    const title = dialog.querySelector('#blockerDialogTitle');
    const kicker = dialog.querySelector('.blocker-topbar-kicker');
    const verdictText = card.querySelector('.arf-verdict-text');
    const textarea = card.querySelector('.arf-textarea');
    const button = card.querySelector('.arf-btn');
    const code = card.querySelector('.arf-code-viewport');
    return {
      fullscreen: dialog.classList.contains('is-fullscreen'),
      reviewFullscreen: dialog.classList.contains('is-review-fullscreen'),
      layerReviewFullscreen: document.querySelector('#blockerLayer').classList.contains('is-review-fullscreen'),
      topbarDisplay: getComputedStyle(topbar).display,
      expanded: card.classList.contains('review-card--expanded'),
      pluginCard: Boolean(card.querySelector('.arf-root')),
      windowHeader: Boolean(card.querySelector('.arf-window-header')),
      title: title?.textContent.trim() || '',
      kicker: kicker?.textContent.trim() || '',
      expandHidden: expand?.hidden === true,
      exitVisible: Boolean(exit && !exit.hidden && getComputedStyle(exit).display !== 'none'),
      exit: exit?.textContent.replace(/\\s+/g, ' ').trim() || '',
      titleFont: title ? parseFloat(getComputedStyle(title).fontSize) : 0,
      codeFont: code ? parseFloat(getComputedStyle(code).fontSize) : 0,
      verdictFont: verdictText ? parseFloat(getComputedStyle(verdictText).fontSize) : 0,
      textareaFont: textarea ? parseFloat(getComputedStyle(textarea).fontSize) : 0,
      buttonFont: button ? parseFloat(getComputedStyle(button).fontSize) : 0,
      reason: card.querySelector('[data-review-reason-text]')?.textContent || '',
      originalToggle: card.querySelector('[data-action="review-toggle-original"]')?.textContent || '',
      command: card.querySelector('.arf-code-lines')?.textContent || '',
      rows: codeRows.length,
      indentedRows: codeRows.filter((row) => row.style.paddingLeft !== '').length,
      annotations: (window.__reviewAnnotations || []).slice(),
      annotationCards: card.querySelectorAll('.arf-note-card').length,
      hits: card.querySelectorAll('.arf-hit').length,
      pins: card.querySelectorAll('.arf-pin').length,
      railText: card.querySelector('.arf-rail')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      width: rect.width,
      height: rect.height,
      cardTop: rect.top,
      cardBottom: rect.bottom,
      bodyTop: bodyRect.top,
      bodyBottom: bodyRect.bottom,
      layerWidth: layer.width,
      layerHeight: layer.height,
      dialogHeight: dialog.getBoundingClientRect().height,
      bodyHeight: bodyRect.height,
      stackHeight: body.querySelector('.blocker-detail-stack')?.getBoundingClientRect().height || 0,
      nativeHeight: body.querySelector('#blockerNativeCards')?.getBoundingClientRect().height || 0,
      footnoteDisplay: getComputedStyle(dialog.querySelector('.blocker-footnote')).display,
      documentWidth: document.documentElement.scrollWidth,
      innerWidth,
      forwardLabel: card.querySelector('.arf-check')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      bodyOverflow: getComputedStyle(card.querySelector('.arf-body--review')).overflowY,
    };
  })()`)
  await screenshot('mobile-review-fullscreen.png')
  assert.equal(reviewExpanded.fullscreen, true)
  assert.equal(reviewExpanded.reviewFullscreen, true)
  assert.equal(reviewExpanded.layerReviewFullscreen, true)
  assert.notEqual(reviewExpanded.topbarDisplay, 'none', 'the review topbar stays visible in fullscreen')
  assert.equal(reviewExpanded.expanded, true)
  assert.equal(reviewExpanded.pluginCard, false)
  assert.equal(reviewExpanded.windowHeader, false, 'the review card must not add a second header')
  assert.equal(reviewExpanded.title, '检查命令')
  assert.equal(reviewExpanded.kicker, '等待你的决定')
  assert.equal(reviewExpanded.expandHidden, true)
  assert.equal(reviewExpanded.exitVisible, true)
  assert.match(reviewExpanded.exit, /退出全屏/)
  assert.match(reviewExpanded.reason, /构建中继并写入工作区外的产物目录/)
  assert.match(reviewExpanded.originalToggle, /查看原文/)
  assert.match(reviewExpanded.command, /pnpm test/)
  assert.ok(reviewExpanded.rows >= 3, `the command chain should wrap at its connector: ${reviewExpanded.rows}`)
  assert.ok(reviewExpanded.indentedRows > 0, 'option rows should use the shell layout indentation')
  assert.equal(reviewExpanded.annotations.length, 1)
  assert.match(reviewExpanded.annotations[0], /callId=c-review/)
  assert.match(reviewExpanded.annotations[0], /locale=zh-CN/)
  assert.equal(reviewExpanded.annotationCards, 2)
  assert.ok(reviewExpanded.hits >= 2)
  assert.ok(reviewExpanded.pins >= 2)
  assert.match(reviewExpanded.railText, /评审批注/)
  assert.match(reviewExpanded.railText, /构建中继/)
  assert.match(reviewExpanded.railText, /将构建产物写到/)
  assert.ok(reviewExpanded.width <= reviewExpanded.layerWidth + 1)
  assert.ok(Math.abs(reviewExpanded.cardTop - reviewExpanded.bodyTop) <= 2,
    `the review card must fill the body top: ${JSON.stringify(reviewExpanded)}`)
  assert.ok(Math.abs(reviewExpanded.cardBottom - reviewExpanded.bodyBottom) <= 2,
    `the review card must fill the body bottom: ${JSON.stringify(reviewExpanded)}`)
  assert.ok(reviewExpanded.documentWidth <= reviewExpanded.innerWidth)
  assert.ok(reviewExpanded.titleFont >= 22, `the fullscreen title is too small: ${reviewExpanded.titleFont}`)
  assert.ok(reviewExpanded.codeFont >= 14, `the command text is too small: ${reviewExpanded.codeFont}`)
  assert.ok(reviewExpanded.verdictFont >= 16, `the review body is too small: ${reviewExpanded.verdictFont}`)
  assert.ok(reviewExpanded.textareaFont >= 16, `the note field is too small: ${reviewExpanded.textareaFont}`)
  assert.ok(reviewExpanded.buttonFont >= 16, `the action label is too small: ${reviewExpanded.buttonFont}`)
  assert.notEqual(reviewExpanded.footnoteDisplay, 'none', 'the short blocker note stays visible in fullscreen')
  assert.equal(reviewExpanded.forwardLabel, '一并转交评审意见和 2 条批注')
  assert.equal(reviewExpanded.bodyOverflow, 'auto')

  await evaluate(`(() => {
    const card = document.querySelector('#blockerDialogBody .review-card');
    const note = card.querySelector('textarea[data-review-note]');
    note.focus();
    note.value = ${JSON.stringify(reviewNote)};
    note.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await sleep(20)
  await evaluate(`document.querySelector('#blockerDialogBody [data-action="review-toggle-original"]').click()`)
  await sleep(40)
  const reviewEdited = await evaluate(`(() => {
    const card = document.querySelector('#blockerDialogBody .review-card');
    return {
      reason: card.querySelector('[data-review-reason-text]')?.textContent || '',
      toggle: card.querySelector('[data-action="review-toggle-original"]')?.textContent || '',
      counter: card.querySelector('[data-review-counter]')?.textContent || '',
      note: card.querySelector('textarea[data-review-note]')?.value || '',
      reject: card.querySelector('[data-review-reject-label]')?.textContent || '',
    };
  })()`)
  assert.match(reviewEdited.reason, /builds the relay/)
  assert.match(reviewEdited.toggle, /收起原文/)
  assert.equal(reviewEdited.counter, `${reviewNote.length} / 2000`)
  assert.equal(reviewEdited.note, reviewNote)
  assert.equal(reviewEdited.reject, '拒绝并发送说明')

  await evaluate(`document.querySelector('#blockerDialog [data-action="review-exit-fullscreen"]').click()`)
  await sleep(400)
  const reviewExited = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const card = document.querySelector('#blockerDialogBody .review-card');
    const expand = dialog.querySelector('.blocker-review-expand');
    const exit = dialog.querySelector('.blocker-review-exit');
    return {
      fullscreen: dialog.classList.contains('is-fullscreen'),
      reviewFullscreen: dialog.classList.contains('is-review-fullscreen'),
      topbarDisplay: getComputedStyle(dialog.querySelector('.blocker-topbar')).display,
      title: dialog.querySelector('#blockerDialogTitle')?.textContent.trim() || '',
      kicker: dialog.querySelector('.blocker-topbar-kicker')?.textContent.trim() || '',
      expandVisible: Boolean(expand && !expand.hidden && getComputedStyle(expand).display !== 'none'),
      exitVisible: Boolean(exit && !exit.hidden && getComputedStyle(exit).display !== 'none'),
      expanded: card?.classList.contains('review-card--expanded') === true,
      note: card?.querySelector('textarea[data-review-note]')?.value || '',
      reason: card?.querySelector('[data-review-reason-text]')?.textContent || '',
      annotations: (window.__reviewAnnotations || []).length,
      focusedExpand: document.activeElement?.getAttribute?.('data-action') === 'review-expand',
      transitions: window.__reviewTransitions || 0,
    };
  })()`)
  assert.equal(reviewExited.fullscreen, false)
  assert.equal(reviewExited.reviewFullscreen, false)
  assert.notEqual(reviewExited.topbarDisplay, 'none')
  assert.equal(reviewExited.title, '会话正在等待你的决定')
  assert.equal(reviewExited.kicker, '会话被阻塞')
  assert.equal(reviewExited.expandVisible, true)
  assert.equal(reviewExited.exitVisible, false)
  assert.equal(reviewExited.expanded, false)
  assert.equal(reviewExited.note, reviewNote)
  assert.match(reviewExited.reason, /builds the relay/)
  assert.equal(reviewExited.annotations, 1, 'exiting must not request annotations again')
  assert.equal(reviewExited.focusedExpand, true, 'exiting returns focus to the fullscreen entry')
  assert.ok(reviewExited.transitions >= 2, 'exiting the fullscreen sheet must run a view transition')

  // Pulling a compact review sheet without reaching fullscreen must bounce back
  // to the height that fits its content instead of leaving an empty gap.
  const reviewBase = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    return { height: dialog.getBoundingClientRect().height };
  })()`)
  const reviewBounce = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const grab = dialog.querySelector('.blocker-grab');
    const rect = dialog.getBoundingClientRect();
    const start = rect.top + 8;
    const maxHeight = parseFloat(getComputedStyle(dialog).maxHeight);
    const threshold = maxHeight * 0.94;
    const room = Math.max(0, threshold - rect.height - 12);
    const drag = Math.round(Math.max(20, Math.min(140, room / 2)));
    const fire = (target, type, y) => target.dispatchEvent(new PointerEvent(type, {
      pointerId: 23, pointerType: 'touch', isPrimary: true,
      clientX: rect.left + rect.width / 2, clientY: y, bubbles: true, cancelable: true,
    }));
    fire(grab, 'pointerdown', start);
    fire(dialog, 'pointermove', start - drag);
    const expandedHeight = dialog.getBoundingClientRect().height;
    fire(dialog, 'pointerup', start - drag);
    return { expandedHeight, drag, threshold };
  })()`)
  assert.ok(reviewBounce.expandedHeight > reviewBase.height + reviewBounce.drag / 2,
    `the review sheet should follow the drag before bouncing: ${JSON.stringify({ reviewBase, reviewBounce })}`)
  await sleep(450)
  const reviewSettled = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    return {
      height: dialog.getBoundingClientRect().height,
      expanded: dialog.classList.contains('is-expanded'),
      fullscreen: dialog.classList.contains('is-fullscreen'),
      title: dialog.querySelector('#blockerDialogTitle')?.textContent.trim() || '',
      transitions: window.__reviewTransitions || 0,
    };
  })()`)
  assert.ok(Math.abs(reviewSettled.height - reviewBase.height) <= 1,
    `the review sheet must bounce back to its content height: ${JSON.stringify({ reviewBase, reviewSettled })}`)
  assert.equal(reviewSettled.expanded, false)
  assert.equal(reviewSettled.fullscreen, false)
  assert.equal(reviewSettled.title, '会话正在等待你的决定')
  assert.equal(reviewSettled.transitions, reviewExited.transitions, 'the bounce must not run a view transition')

  const reviewDrag = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const grab = dialog.querySelector('.blocker-grab');
    const rect = dialog.getBoundingClientRect();
    const start = rect.top + 8;
    const fire = (target, type, y) => target.dispatchEvent(new PointerEvent(type, {
      pointerId: 21, pointerType: 'touch', isPrimary: true,
      clientX: rect.left + rect.width / 2, clientY: y, bubbles: true, cancelable: true,
    }));
    const footer = () => {
      const row = dialog.querySelector('.review-card .arf-action-row').getBoundingClientRect();
      const body = document.querySelector('#blockerDialogBody').getBoundingClientRect();
      return { actionBottom: row.bottom, bodyBottom: body.bottom };
    };
    fire(grab, 'pointerdown', start);
    fire(dialog, 'pointermove', start - 120);
    const mid = footer();
    fire(dialog, 'pointermove', 0);
    const transitionsBeforeUp = window.__reviewTransitions || 0;
    fire(dialog, 'pointerup', 0);
    return { mid, transitionsBeforeUp };
  })()`)
  assert.ok(reviewDrag.mid.actionBottom <= reviewDrag.mid.bodyBottom + 2
    && reviewDrag.mid.actionBottom >= reviewDrag.mid.bodyBottom - 2,
  `the action footer must stay pinned while the sheet is dragged: ${JSON.stringify(reviewDrag.mid)}`)
  assert.ok(reviewDrag.transitionsBeforeUp >= 3,
    `dragging to the fullscreen threshold must start the transition before release: ${reviewDrag.transitionsBeforeUp}`)
  await sleep(400)
  const reviewDragged = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    return {
      fullscreen: dialog.classList.contains('is-fullscreen'),
      reviewFullscreen: dialog.classList.contains('is-review-fullscreen'),
      expanded: document.querySelector('#blockerDialogBody .review-card')?.classList.contains('review-card--expanded') === true,
      annotations: (window.__reviewAnnotations || []).length,
      transitions: window.__reviewTransitions || 0,
    };
  })()`)
  assert.equal(reviewDragged.fullscreen, true)
  assert.equal(reviewDragged.reviewFullscreen, true)
  assert.equal(reviewDragged.expanded, true)
  assert.equal(reviewDragged.annotations, 1, 'dragging to fullscreen must reuse the loaded annotations')
  assert.ok(reviewDragged.transitions >= 3, 'dragging to fullscreen must run a view transition')

  // Pulling the fullscreen card down returns to the compact sheet with the same gesture.
  const reviewExitDrag = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const grab = dialog.querySelector('.blocker-grab');
    const rect = dialog.getBoundingClientRect();
    const start = rect.top + 12;
    const fire = (target, type, y) => target.dispatchEvent(new PointerEvent(type, {
      pointerId: 22, pointerType: 'touch', isPrimary: true,
      clientX: rect.left + rect.width / 2, clientY: y, bubbles: true, cancelable: true,
    }));
    fire(grab, 'pointerdown', start);
    fire(dialog, 'pointermove', start + 120);
    const midTransform = dialog.style.transform;
    fire(dialog, 'pointerup', start + 120);
    return { midTransform };
  })()`)
  assert.match(reviewExitDrag.midTransform, /translateY/,
    'dragging down from fullscreen should move the sheet before releasing')
  await sleep(400)
  const reviewDismissed = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    const card = document.querySelector('#blockerDialogBody .review-card');
    return {
      fullscreen: dialog.classList.contains('is-fullscreen'),
      reviewFullscreen: dialog.classList.contains('is-review-fullscreen'),
      expanded: card?.classList.contains('review-card--expanded') === true,
      title: dialog.querySelector('#blockerDialogTitle')?.textContent.trim() || '',
      kicker: dialog.querySelector('.blocker-topbar-kicker')?.textContent.trim() || '',
      transitions: window.__reviewTransitions || 0,
    };
  })()`)
  assert.equal(reviewDismissed.fullscreen, false)
  assert.equal(reviewDismissed.reviewFullscreen, false)
  assert.equal(reviewDismissed.expanded, false)
  assert.equal(reviewDismissed.title, '会话正在等待你的决定')
  assert.equal(reviewDismissed.kicker, '会话被阻塞')
  assert.ok(reviewDismissed.transitions >= 4, 'pulling the fullscreen card down must run a view transition')

  await evaluate(`document.querySelector('#blockerDialog [data-action="review-expand"]').click()`)
  await sleep(400)
  assert.equal(await evaluate(`document.querySelector('#blockerDialog').classList.contains('is-review-fullscreen')`), true,
    'the topbar entry must reopen the fullscreen inspector')
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
  await sleep(400)
  const reviewEscaped = await evaluate(`(() => {
    const dialog = document.querySelector('#blockerDialog');
    return {
      fullscreen: dialog.classList.contains('is-fullscreen'),
      title: dialog.querySelector('#blockerDialogTitle')?.textContent.trim() || '',
      kicker: dialog.querySelector('.blocker-topbar-kicker')?.textContent.trim() || '',
      focusedExpand: document.activeElement?.getAttribute?.('data-action') === 'review-expand',
      transitions: window.__reviewTransitions || 0,
    };
  })()`)
  assert.equal(reviewEscaped.fullscreen, false)
  assert.equal(reviewEscaped.title, '会话正在等待你的决定')
  assert.equal(reviewEscaped.kicker, '会话被阻塞')
  assert.equal(reviewEscaped.focusedExpand, true)
  assert.ok(reviewEscaped.transitions >= 6, 'exiting with Escape must run a view transition')

  await evaluate(`document.querySelector('#blockerDialogBody [data-action="review-reject"]').click()`)
  await sleep(500)
  const reviewRejected = await evaluate(`(() => {
    const card = document.querySelector('#blockerDialogBody .review-card');
    return {
      notes: window.__reviewNotes || [],
      answer: (window.__sent || []).filter((item) => item.type === 'answer').at(-1) || null,
      deliveries: window.__reviewDeliveryPolls || 0,
      status: card?.querySelector('.arf-status')?.textContent || '',
      rejectDisabled: card?.querySelector('[data-action="review-reject"]')?.disabled === true,
      allowDisabled: card?.querySelector('[data-action="review-allow"]')?.disabled === true,
    };
  })()`)
  assert.equal(reviewRejected.notes.length, 1)
  assert.deepEqual(reviewRejected.notes[0], {
    callId: 'c-review',
    note: reviewNote,
    forward: true,
    locale: 'zh-CN',
  })
  assert.equal(reviewRejected.answer?.pendingId, 'approval-review-ui')
  assert.equal(reviewRejected.answer?.payload?.outcome, 'rejected')
  assert.ok(reviewRejected.deliveries >= 1, 'rejection should watch the forwarded note')
  assert.match(reviewRejected.status, /此审批已处理/)
  assert.equal(reviewRejected.rejectDisabled, true)
  assert.equal(reviewRejected.allowDisabled, true)

  await evaluate(`(() => {
    window.__fixture.pending = [];
    window.__sockets.at(-1).emit({ type: 'view', view: JSON.parse(JSON.stringify(window.__fixture)) });
  })()`)
  await sleep(80)
  assert.equal(await evaluate(`document.querySelector('#blockerLayer').hidden`), true)

  // A repeat visit must show the browser-cached history even when the session
  // WebSocket has not delivered a view yet.
  const cacheKey = `dsh-relay.session.v1:${TOKEN}`
  let cachedHistory = null
  for (let i = 0; i < 100; i += 1) {
    cachedHistory = await evaluate(`localStorage.getItem(${JSON.stringify(cacheKey)})`)
    if (cachedHistory) break
    await sleep(50)
  }
  assert.ok(cachedHistory, 'the session history was not written to the browser cache')
  assert.match(cachedHistory, /请帮我修复手机端的问题/)
  await evaluate(`localStorage.setItem('dsh-relay-ui-cache-only', '1')`)
  await send('Page.reload')
  let restoredFromCache = false
  for (let i = 0; i < 100; i += 1) {
    restoredFromCache = await evaluate(`Boolean(document.querySelector('#messageList')?.innerText.includes('请帮我修复手机端的问题'))`)
    if (restoredFromCache) break
    await sleep(50)
  }
  assert.equal(restoredFromCache, true, 'cached history did not render before a live view arrived')
  assert.equal(await evaluate("document.querySelector('#threadSkeleton')?.hidden"), true,
    'the connecting skeleton must yield to cached history')
  await evaluate(`localStorage.removeItem('dsh-relay-ui-cache-only')`)

  assert.deepEqual(pageErrors, [], 'browser reported runtime errors')
  console.log('ui smoke ok')
} finally {
  try { cdp?.ws?.close() } catch {}
  try { browser.kill() } catch {}
  await new Promise(resolve => server.close(resolve))
  await sleep(150)
  await rm(profile, { recursive: true, force: true }).catch(() => {})
}
