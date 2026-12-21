/**
 * Optional browser smoke for the admin console: registers the first admin
 * passkey through the real UI (Chrome virtual authenticator), signs out,
 * signs back in, opens the remote workspace view, creates a blank session,
 * and renders the storage panel.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { WebSocket as NodeWebSocket } from 'ws'
import { createRelayServer } from '../src/server.js'
import { generateInstanceKeyPair, signInstanceChallenge } from '../src/crypto.js'

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  process.env.ProgramFiles && join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env.ProgramFiles && join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
]

async function until(evaluate, expression, label, timeout = 20_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return
    await sleep(80)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const browserPath = CHROME_CANDIDATES.find(path => path && existsSync(path))
if (!browserPath) {
  console.log('admin UI check skipped: no Chrome or Edge found')
  process.exit(0)
}

const dataDir = await mkdtemp(join(tmpdir(), 'dsh-relay-admin-ui-'))
const app = createRelayServer({ dataDir })
const { port } = await app.listen(0, 'localhost')
const base = `http://localhost:${port}`
app.store.setSetting('public_url', base)

// A paired instance exists before the admin logs in, so the remote view has
// something real to list once the passkey flow finishes.
const enrollment = app.store.createEnrollmentKey({ label: 'UI 测试实例', ttlMs: 60_000 })
const keyPair = generateInstanceKeyPair()
let enrollResponse = await fetch(`${base}/relay/_api/enroll`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code: enrollment.secret, publicKey: keyPair.publicKey, pluginVersion: '0.7.0' }),
})
const enrolled = await enrollResponse.json()
assert.equal(enrollResponse.status, 200)

let viewFixture = {
  sessionId: 'ui-session', title: 'UI 会话', revision: 1, running: false,
  streamingText: '', streamingReasoningText: '', messages: [], queue: [], todos: [], stats: {},
  pending: [], hasMore: false, oldestSeq: null,
}
const plugin = new NodeWebSocket(`${base.replace(/^http/, 'ws')}/relay/_plugin/ws`)
plugin.on('message', async (raw) => {
  const message = JSON.parse(raw.toString())
  if (message.type === 'challenge') {
    plugin.send(JSON.stringify({
      type: 'auth', instanceId: enrolled.instanceId,
      signature: signInstanceChallenge(keyPair.privateKey, `dsh-bark-relay:1:${message.challenge}`),
      pluginVersion: '0.7.0', dshVersion: 'test',
    }))
  } else if (message.type === 'request') {
    let result
    let error = null
    try {
      if (message.method === 'catalog.list') {
        result = {
          workspaces: [{
            id: 'ws-ui', title: 'UI 工作区', path: '/work/ui',
            sessions: [{ sessionId: 'ui-session', title: 'UI 会话', updatedAt: Date.now(), running: false, blank: false, agentAvailable: true }],
          }],
          otherSessions: [],
        }
      } else if (message.method === 'session.attach') {
        result = { view: viewFixture }
      } else if (message.method === 'session.create') {
        result = { sessionId: 'ui-created', title: '新会话' }
      } else if (message.method === 'session.history') {
        result = { messages: [], hasMore: false }
      } else {
        throw Object.assign(new Error(`unexpected ${message.method}`), { code: 'unexpected' })
      }
    } catch (caught) { error = caught }
    plugin.send(JSON.stringify({ type: 'response', id: message.id, ...(error ? { ok: false, error: { code: error.code || 'error', message: error.message } } : { ok: true, result }) }))
  }
})
await new Promise((resolve, reject) => { plugin.once('open', resolve); plugin.once('error', reject) })
for (let i = 0; i < 200 && !app.hub.instanceOnline(enrolled.instanceId); i += 1) await sleep(20)
assert.equal(app.hub.instanceOnline(enrolled.instanceId), true)

// A second paired instance proves the session-page drawer can switch
// machines without a fresh login.
const enrollment2 = app.store.createEnrollmentKey({ label: 'UI 第二实例', ttlMs: 60_000 })
const keyPair2 = generateInstanceKeyPair()
const enrollResponse2 = await fetch(`${base}/relay/_api/enroll`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code: enrollment2.secret, publicKey: keyPair2.publicKey, pluginVersion: '0.7.0' }),
})
const enrolled2 = await enrollResponse2.json()
assert.equal(enrollResponse2.status, 200)
const plugin2 = new NodeWebSocket(`${base.replace(/^http/, 'ws')}/relay/_plugin/ws`)
plugin2.on('message', async (raw) => {
  const message = JSON.parse(raw.toString())
  if (message.type === 'challenge') {
    plugin2.send(JSON.stringify({
      type: 'auth', instanceId: enrolled2.instanceId,
      signature: signInstanceChallenge(keyPair2.privateKey, `dsh-bark-relay:1:${message.challenge}`),
      pluginVersion: '0.7.0', dshVersion: 'test',
    }))
  } else if (message.type === 'request') {
    let result
    try {
      if (message.method === 'catalog.list') {
        result = {
          workspaces: [{ id: 'ws-remote', title: '远端工作区', path: '/work/remote', sessions: [
            { sessionId: 'ui-remote-session', title: '第二实例会话', updatedAt: Date.now(), running: false, blank: false, agentAvailable: true },
          ] }],
          otherSessions: [],
        }
      } else if (message.method === 'session.attach') {
        result = { view: {
          sessionId: 'ui-remote-session', title: '第二实例会话', revision: 1, running: false,
          streamingText: '', streamingReasoningText: '', messages: [], queue: [], todos: [], stats: {},
          pending: [], hasMore: false, oldestSeq: null,
        } }
      } else if (message.method === 'session.create') result = { sessionId: 'ui-remote-created', title: '远端新会话' }
      else if (message.method === 'session.history') result = { messages: [], hasMore: false }
      else throw Object.assign(new Error(`unexpected ${message.method}`), { code: 'unexpected' })
      plugin2.send(JSON.stringify({ type: 'response', id: message.id, ok: true, result }))
    } catch (caught) {
      plugin2.send(JSON.stringify({ type: 'response', id: message.id, ok: false, error: { code: caught.code || 'error', message: caught.message } }))
    }
  }
})
await new Promise((resolve, reject) => { plugin2.once('open', resolve); plugin2.once('error', reject) })
for (let i = 0; i < 200 && !app.hub.instanceOnline(enrolled2.instanceId); i += 1) await sleep(20)
assert.equal(app.hub.instanceOnline(enrolled2.instanceId), true)

const profileDir = await mkdtemp(join(tmpdir(), 'dsh-relay-admin-chrome-'))
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  '--no-default-browser-check', `--user-data-dir=${profileDir}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' })
let cdp
try {
  let debugPort
  for (let i = 0; i < 100; i += 1) {
    try {
      debugPort = Number((await readFile(join(profileDir, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
      if (debugPort) break
    } catch {}
    await sleep(100)
  }
  assert.ok(debugPort, 'browser DevTools port did not open')
  let target
  for (let i = 0; i < 50; i += 1) {
    const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
    target = list.find(item => item.type === 'page')
    if (target) break
    await sleep(100)
  }
  assert.ok(target?.webSocketDebuggerUrl, 'no browser page target')
  const ws = new NodeWebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
  let seq = 0
  const pending = new Map()
  const pageErrors = []
  ws.on('message', (raw) => {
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
  const evaluate = async (expression, { userGesture = false } = {}) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('WebAuthn.enable')
  const virtualAuthenticator = await send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    },
  })
  assert.ok(virtualAuthenticator.authenticatorId)

  await send('Page.navigate', { url: `${base}/` })
  await until(evaluate, "document.querySelector('#setupForm')", 'first-run setup form')
  assert.equal(await evaluate("document.querySelector('#setupUsername').textContent.trim()"), 'chofu')
  assert.equal(await evaluate("document.querySelector('#setupUsername').tagName"), 'OUTPUT')
  assert.equal(await evaluate("document.querySelector('#setupForm input[name=username]') === null"), true)
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#setupUsername')).userSelect"), 'none')
  const setupCode = app.store.getMeta('bootstrap_code')
  await evaluate(`(() => {
    const input = document.querySelector('#setupCode');
    input.value = ${JSON.stringify(setupCode)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#setupForm button[type=submit]').click();
  })()`, { userGesture: true })
  try {
    await until(evaluate, "!document.querySelector('#appShell').hidden", 'admin app after passkey registration')
  } catch (error) {
    console.log('setup alert:', await evaluate("document.querySelector('#setupAlert')?.innerText || ''"))
    console.log('page errors:', pageErrors)
    throw error
  }
  assert.equal(await evaluate('document.querySelector("#authView").hidden'), true)
  assert.equal(app.store.countAdminPasskeys(), 1)

  // Admin passkeys can be renamed through the settings UI; the existing
  // rename API validates the name and the row updates in place.
  const primaryPasskey = app.store.listAdminPasskeys()[0]
  assert.ok(primaryPasskey)
  await evaluate("location.hash = '#settings'")
  await until(evaluate, "document.querySelector('.passkey-row')", 'admin passkey settings list')
  assert.match(await evaluate("document.querySelector('.passkey-row').innerText"), /管理员通行密钥/)
  const renamePasskeySelector = `[data-action="rename-passkey"][data-id="${primaryPasskey.id}"]`
  assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(renamePasskeySelector)}))`), true)
  await evaluate(`document.querySelector(${JSON.stringify(renamePasskeySelector)}).click()`)
  await until(evaluate, "document.querySelector('#renamePasskeyForm') && document.activeElement?.id === 'passkeyRenameInput'", 'passkey rename modal')
  assert.equal(await evaluate("document.querySelector('[data-passkey-rename-submit]').disabled"), true)
  await evaluate(`(() => {
    const input = document.querySelector('#passkeyRenameInput');
    input.value = '我的主通行密钥';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  assert.equal(await evaluate("document.querySelector('[data-passkey-rename-submit]').disabled"), false)
  await evaluate("document.querySelector('[data-passkey-rename-submit]').click()")
  await until(evaluate, `document.querySelector('#modalRoot').hidden && [...document.querySelectorAll('.passkey-row strong')].some(el => el.textContent === '我的主通行密钥')`, 'renamed passkey rendered in settings')
  assert.equal(app.store.getAdminPasskey(primaryPasskey.id)?.name, '我的主通行密钥')
  assert.ok(app.store.listAudit({ type: 'admin.passkey_renamed', limit: 20 }).some(event => event.detail?.id === primaryPasskey.id && event.detail?.name === '我的主通行密钥'))

  // Unused invitations can be removed from the key list through the
  // confirmation dialog; used keys follow their instance and cannot be deleted here.
  const disposableKey = app.store.createEnrollmentKey({ label: 'UI 待删除密钥', ttlMs: 60_000 })
  await evaluate("location.hash = '#keys'")
  await until(evaluate, "document.querySelector('.key-label-cell')?.innerText.includes('UI 待删除密钥')", 'enrollment key ledger')
  assert.equal(await evaluate("Boolean(document.querySelector('[data-action=\"revoke-key\"]'))"), false)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-action="delete-key"][data-id="${disposableKey.id}"]'))`), true)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-action="delete-key"][data-id="${enrollment.id}"]'))`), false)
  assert.match(await evaluate("document.querySelector('.key-list-panel').innerText"), /随实例删除/)
  await evaluate(`document.querySelector('[data-action="delete-key"][data-id="${disposableKey.id}"]').click()`)
  await until(evaluate, "document.querySelector('[data-confirm-ok]')", 'delete-key confirmation')
  await evaluate("document.querySelector('[data-confirm-ok]').click()")
  await until(evaluate, `!document.querySelector('[data-action="delete-key"][data-id="${disposableKey.id}"]')`, 'deleted key removed from ledger')
  assert.equal(app.store.listEnrollmentKeys().some(key => key.id === disposableKey.id), false)
  assert.equal(await evaluate("document.querySelectorAll('[data-action=\"delete-key\"]').length"), 0)

  await evaluate("location.hash = '#remote'")
  await until(evaluate, "document.querySelector('.remote-workspace')", 'remote workspace list')
  await evaluate(`(() => { const select = document.querySelector('#remoteInstance'); select.value = ${JSON.stringify(enrolled.instanceId)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`)
  await until(evaluate, "document.querySelector('.remote-workspace')?.innerText.includes('UI 工作区')", 'first instance workspace selected')
  assert.match(await evaluate("document.querySelector('.remote-session').innerText"), /UI 会话/)
  await evaluate("document.querySelector('[data-action=\"create-remote-session\"]').click()")
  await until(evaluate, "document.querySelector('[data-confirm-ok]')", 'create-session confirmation')
  await evaluate("document.querySelector('[data-confirm-ok]').click()")
  await until(evaluate, "location.pathname.startsWith('/relay/')", 'new session relay page', 15_000)
  assert.equal(app.store.getLinkByPair(enrolled.instanceId, 'ui-created') !== undefined, true)
  await until(evaluate, "document.querySelector('#sessionApp')?.dataset.presence === 'online'", 'new session page online state')
  const sessionPath = await evaluate('location.pathname')

  // The session page itself opens the aggregate drawer: other sessions in this
  // instance, another paired instance, and links into the admin console.
  await evaluate("document.querySelector('#aggregateToggle').click()", { userGesture: true })
  await until(evaluate, "document.querySelector('.aggregate-workspace')", 'aggregate workspace list')
  assert.match(await evaluate("document.querySelector('#aggregateBody').innerText"), /UI 工作区/)
  assert.match(await evaluate("document.querySelector('#aggregateBody').innerText"), /UI 会话/)
  assert.match(await evaluate("document.querySelector('#aggregateUsername').textContent"), /chofu/)
  assert.match(await evaluate("document.querySelector('.aggregate-foot').innerText"), /管理后台/)
  await evaluate(`(() => { const select = document.querySelector('#aggregateInstance'); select.value = ${JSON.stringify(enrolled2.instanceId)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`)
  await until(evaluate, "document.querySelector('#aggregateBody').innerText.includes('远端工作区')", 'second instance workspace')
  await evaluate(`(() => { const select = document.querySelector('#aggregateInstance'); select.value = ${JSON.stringify(enrolled.instanceId)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`)
  await until(evaluate, "document.querySelector('#aggregateBody').innerText.includes('UI 工作区')", 'first instance workspace after switch')
  await evaluate("document.querySelector('[data-action=\"close-aggregate\"]').click()")
  await until(evaluate, "document.querySelector('#aggregateLayer').hidden", 'aggregate drawer closed')

  await send('Page.navigate', { url: `${base}/admin/#storage` })
  await until(evaluate, "document.querySelector('.storage-instance')", 'storage panel')
  assert.match(await evaluate("document.querySelector('.storage-instance').innerText"), /UI 测试实例/)

  // A signed-out browser is sent to the shared login, then returns to the
  // exact session link after authenticating with the same chofu account.
  await send('Network.enable')
  await send('Network.clearBrowserCookies')
  await send('Page.navigate', { url: `${base}${sessionPath}` })
  await until(evaluate, "document.querySelector('#loginForm')", 'passkey login form')
  assert.equal(await evaluate("new URLSearchParams(location.search).get('next')"), sessionPath)
  assert.equal(await evaluate("document.querySelector('#loginUsername').textContent.trim()"), 'chofu')
  assert.equal(await evaluate("document.querySelector('#loginUsername').tagName"), 'OUTPUT')
  assert.equal(await evaluate("document.querySelector('#loginForm input[name=username]') === null"), true)
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#loginUsername')).userSelect"), 'none')
  await sleep(120)
  const usernamePoint = await evaluate(`(() => {
    const rect = document.querySelector('#loginUsername').getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: usernamePoint.x, y: usernamePoint.y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: usernamePoint.x, y: usernamePoint.y, button: 'left', clickCount: 1 })
  assert.notEqual(await evaluate("document.activeElement?.id"), 'loginUsername')
  assert.equal(await evaluate("window.getSelection()?.toString() || ''"), '')
  await evaluate("document.querySelector('#loginForm button[type=submit]').click()", { userGesture: true })
  await until(evaluate, `location.pathname === ${JSON.stringify(sessionPath)}`, 'return to session after login')
  await until(evaluate, "document.querySelector('#sessionApp')?.dataset.presence === 'online'", 'session page online after login return')
  await evaluate("document.querySelector('#aggregateToggle').click()", { userGesture: true })
  await until(evaluate, "document.querySelector('.aggregate-workspace')", 'aggregate panel after login return')
  await evaluate("document.querySelector('[data-action=\"close-aggregate\"]').click()")

  // Deleting an instance from the instances page also removes its used key.
  await send('Page.navigate', { url: `${base}/admin/#instances` })
  await until(evaluate, `document.querySelector('[data-action="delete-instance"][data-id="${enrolled2.instanceId}"]')`, 'instance delete button')
  assert.equal(await evaluate("Boolean(document.querySelector('[data-action=\"revoke-instance\"]'))"), false)
  assert.equal(await evaluate("Boolean(document.querySelector('[data-action=\"restore-instance\"]'))"), false)
  await evaluate(`document.querySelector('[data-action="delete-instance"][data-id="${enrolled2.instanceId}"]').click()`)
  await until(evaluate, "document.querySelector('[data-confirm-ok]')", 'delete-instance confirmation')
  const deleteInstanceDialog = await evaluate("document.querySelector('#modalRoot').innerText")
  assert.match(deleteInstanceDialog, /删除实例/)
  assert.match(deleteInstanceDialog, /连接密钥/)
  await evaluate("document.querySelector('[data-confirm-ok]').click()")
  await until(evaluate, `!document.querySelector('[data-action="delete-instance"][data-id="${enrolled2.instanceId}"]')`, 'deleted instance removed')
  assert.equal(app.store.getInstance(enrolled2.instanceId), undefined)
  assert.equal(app.store.listEnrollmentKeys().some(key => key.id === enrollment2.id), false)
  for (let i = 0; i < 200 && plugin2.readyState !== NodeWebSocket.CLOSED; i += 1) await sleep(20)
  assert.equal(plugin2.readyState, NodeWebSocket.CLOSED)

  const errors = pageErrors.filter(error => !String(error).includes('favicon'))
  assert.deepEqual(errors, [], 'admin UI should not raise uncaught errors')
  await send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: virtualAuthenticator.authenticatorId })
  console.log('admin ui check ok')
} finally {
  try { cdp?.ws?.close() } catch {}
  try { plugin.close() } catch {}
  try { plugin2.close() } catch {}
  try { browser.kill('SIGKILL') } catch {}
  await app.close()
  await rm(dataDir, { recursive: true, force: true })
  await rm(profileDir, { recursive: true, force: true })
}
