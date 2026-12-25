/**
 * Optional browser smoke for the unified app: registers the first passkey
 * through the real UI (Chrome virtual authenticator), lands on the session
 * directory, navigates in place between sessions and management views,
 * switches sessions from the persistent sidebar, creates a new session,
 * proves protected deep links round-trip through passkey login, and checks
 * the storage and instance pages. Screenshots are written under RELAY_UI_SHOTS
 * or the OS temp directory.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
  permission: {
    current: 'workspace-write',
    defaultPreset: 'workspace-write',
    options: [
      { value: 'read-only', name: '仅只读' },
      { value: 'workspace-write', name: '工作区可写' },
      { value: 'danger-full-access', name: '完全访问' },
      { value: 'auto', name: '自动审查' },
    ],
  },
}
const now = Date.now()
const uiCatalog = {
  workspaces: [
    {
      id: 'ws-ui', title: 'UI 工作区', path: '/work/ui',
      sessions: [
        { sessionId: 'ui-session', title: 'UI 会话', updatedAt: now - 2000, running: false, blank: false, agentAvailable: true },
        { sessionId: 'ui-older', title: '较早会话', updatedAt: now - 4000, running: false, blank: false, agentAvailable: true },
      ],
    },
    {
      id: 'ws-second', title: '第二工作区', path: '/work/second',
      sessions: [
        { sessionId: 'ui-newest', title: '最新会话', updatedAt: now - 1000, running: false, blank: false, agentAvailable: true },
      ],
    },
  ],
  otherSessions: [
    { sessionId: 'ui-loose', title: '未归入会话', updatedAt: now - 3000, running: false, blank: false, agentAvailable: true },
  ],
  createOptions: {
    permission: {
      options: [
        { value: 'read-only', name: 'read-only' },
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'danger-full-access', name: 'danger-full-access' },
        { value: 'auto', name: 'auto' },
      ],
      defaultPreset: 'workspace-write',
    },
    models: {
      default: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high' },
      groups: [
        {
          id: 'deepseek-account', name: 'DeepSeek Account',
          models: [{
            id: 'deepseek-chat', name: 'DeepSeek Chat', description: '通用模型',
            reasoning: { defaultEffort: 'high', efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }] },
          }],
        },
        {
          id: 'custom-provider', name: 'Custom Provider',
          models: [{
            id: 'custom-model', name: 'Custom Model', description: '自定义模型',
            reasoning: { defaultEffort: 'medium', efforts: [{ id: 'medium', name: '中' }, { id: 'max', name: '最大' }] },
          }],
        },
      ],
      failures: [],
    },
  },
}
const sessionCreateCalls = []
const sessionPermissionCalls = []
const plugin = new NodeWebSocket(`${base.replace(/^http/, 'ws')}/relay/_plugin/ws`)
plugin.on('message', async (raw) => {
  const message = JSON.parse(raw.toString())
  if (message.type === 'challenge') {
    plugin.send(JSON.stringify({
      type: 'auth', instanceId: enrolled.instanceId,
      signature: signInstanceChallenge(keyPair.privateKey, `dsh-relay:1:${message.challenge}`),
      pluginVersion: '0.7.0', dshVersion: 'test',
    }))
  } else if (message.type === 'request') {
    let result
    let error = null
    try {
      if (message.method === 'catalog.list') {
        result = uiCatalog
      } else if (message.method === 'session.attach') {
        const sessionId = String(message.params?.sessionId || 'ui-session')
        result = { view: { ...viewFixture, sessionId, title: sessionId === 'ui-created' ? '新会话' : 'UI 会话' } }
      } else if (message.method === 'session.create') {
        sessionCreateCalls.push(message.params)
        result = { sessionId: 'ui-created', title: '新会话' }
      } else if (message.method === 'session.permission') {
        sessionPermissionCalls.push({ sessionId: String(message.params?.sessionId || ''), preset: String(message.params?.preset || '') })
        viewFixture = { ...viewFixture, permission: { ...viewFixture.permission, current: message.params.preset } }
        result = { currentValue: message.params.preset, permission: viewFixture.permission }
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
      signature: signInstanceChallenge(keyPair2.privateKey, `dsh-relay:1:${message.challenge}`),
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
          createOptions: {
            permission: {
              options: [
                { value: 'read-only', name: 'read-only' },
                { value: 'workspace-write', name: 'workspace-write' },
              ],
              defaultPreset: 'read-only',
            },
            models: {
              default: { provider: 'deepseek-account', model: 'deepseek-chat' },
              groups: [{ id: 'deepseek-account', name: 'DeepSeek Account', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] }],
              failures: [],
            },
          },
        }
      } else if (message.method === 'session.attach') {
        result = { view: {
          sessionId: String(message.params?.sessionId || 'ui-remote-session'),
          title: String(message.params?.sessionId || 'ui-remote-session') === 'ui-remote-created' ? '远端新会话' : '第二实例会话', revision: 1, running: false,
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
  const shotsDir = process.env.RELAY_UI_SHOTS || join(tmpdir(), 'dsh-relay-ui-shots')
  await mkdir(shotsDir, { recursive: true })
  const screenshot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(shotsDir, name), Buffer.from(data, 'base64'))
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  await send('WebAuthn.enable')
  const virtualAuthenticator = await send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    },
  })
  assert.ok(virtualAuthenticator.authenticatorId)

  const initialAdminUsername = 'UI 管理员'
  let adminUsername = initialAdminUsername
  await send('Page.navigate', { url: `${base}/` })
  await until(evaluate, "document.querySelector('#setupForm')", 'first-run setup form')
  assert.equal(await evaluate("document.querySelector('#setupUsername').value"), 'chofu')
  assert.equal(await evaluate("document.querySelector('#setupUsername').tagName"), 'INPUT')
  const setupCode = app.store.getMeta('bootstrap_code')
  await evaluate(`(() => {
    const username = document.querySelector('#setupUsername');
    username.value = ${JSON.stringify(initialAdminUsername)};
    username.dispatchEvent(new Event('input', { bubbles: true }));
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
  assert.equal(app.store.getAdminAccount()?.username, initialAdminUsername)
  assert.equal(await evaluate('location.pathname'), '/', 'sign-in lands on the session directory')
  await until(evaluate, "document.querySelector('.instance-card') && document.querySelector('.directory-panel .remote-workspace')", 'session-first home')
  if (await evaluate(`!document.querySelector('.instance-card.is-active[data-id="${enrolled.instanceId}"]')`)) {
    await evaluate(`document.querySelector('[data-action="select-directory-instance"][data-id="${enrolled.instanceId}"]').click()`)
  }
  await until(evaluate, "document.querySelector('.instance-card.is-active')?.dataset.id === " + JSON.stringify(enrolled.instanceId) + " && document.querySelector('.directory-panel')?.innerText.includes('UI 工作区')", 'first instance directory selected')
  assert.match(await evaluate("document.querySelector('.instance-card.is-active').innerText"), /UI 测试实例/)
  assert.match(await evaluate("document.querySelector('.directory-panel').innerText"), /UI 工作区/)
  assert.match(await evaluate("document.querySelector('.directory-panel').innerText"), /UI 会话/)
  assert.match(await evaluate("document.querySelector('#sideSessions').innerText"), /UI 工作区/)
  // The sidebar is a flat, newest-first session list across every workspace.
  assert.equal(await evaluate("document.querySelectorAll('#sideSessions .side-workspace').length"), 0)
  assert.deepEqual(
    await evaluate("[...document.querySelectorAll('#sideSessions .side-session')].map((item) => item.dataset.sessionId)"),
    ['ui-newest', 'ui-session', 'ui-loose', 'ui-older'],
  )
  assert.match(await evaluate("document.querySelector('#sideSessions').innerText"), /所有会话[\s\S]*最新在前/)
  // Workspace search filters by name or path without rebuilding the whole view.
  await evaluate(`(() => {
    const input = document.querySelector('#workspaceSearch');
    input.value = '第二工作区';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await until(evaluate, "document.querySelectorAll('#remoteWorkspaceList .remote-workspace').length === 1 && document.querySelector('#remoteWorkspaceList')?.innerText.includes('第二工作区')", 'workspace search filters the home list')
  assert.match(await evaluate("document.querySelector('#remoteSessionsCol').innerText"), /最新会话/)
  await screenshot('desktop-workspace-search.png')
  await evaluate(`(() => {
    const input = document.querySelector('#workspaceSearch');
    input.value = 'no-such-workspace';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await until(evaluate, "document.querySelector('#remoteWorkspaceList')?.innerText.includes('没有匹配的工作区')", 'workspace search empty state')
  await evaluate("document.querySelector('#remoteWorkspaceList [data-action=\"clear-workspace-search\"]').click()")
  await until(evaluate, "document.querySelectorAll('#remoteWorkspaceList .remote-workspace').length === 2 && document.querySelector('#remoteWorkspaceList')?.innerText.includes('UI 工作区')", 'workspace search cleared')
  assert.equal(await evaluate("document.querySelector('#viewRoot').hidden"), false)
  assert.equal(await evaluate("document.querySelector('#sessionView').hidden"), true)
  await screenshot('desktop-home.png')

  // Admin passkeys can be renamed through the settings UI; the existing
  // rename API validates the name and the row updates in place.
  const primaryPasskey = app.store.listAdminPasskeys()[0]
  assert.ok(primaryPasskey)
  await evaluate("window.__spaMarker = 'stay'; document.querySelector('a.nav-link[data-view=\"settings\"]').click()")
  await until(evaluate, "location.pathname === '/settings' && document.querySelector('.passkey-row')", 'passkey settings list')
  assert.equal(await evaluate('window.__spaMarker'), 'stay', 'navigation must not reload the document')
  assert.match(await evaluate("document.querySelector('.passkey-row').innerText"), /通行密钥/)
  await screenshot('desktop-settings.png')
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

  const renamedAdminUsername = 'UI 管理员二'
  await evaluate(`(() => {
    const input = document.querySelector('#settingsAdminUsername');
    input.value = ${JSON.stringify(renamedAdminUsername)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#adminAccountForm button[type=submit]').click();
  })()`)
  await until(evaluate, `document.querySelector('#settingsAccountBadge')?.textContent.includes(${JSON.stringify(renamedAdminUsername)}) && document.querySelector('#settingsAdminUsername')?.value === ${JSON.stringify(renamedAdminUsername)}`, 'renamed admin rendered in settings')
  assert.equal(app.store.getAdminAccount()?.username, renamedAdminUsername)
  assert.ok(app.store.listAudit({ type: 'admin.renamed', limit: 20 }).some(event => event.detail?.from === initialAdminUsername && event.detail?.to === renamedAdminUsername))
  adminUsername = renamedAdminUsername

  // Unused invitations can be removed from the key list through the
  // confirmation dialog; used keys follow their instance and cannot be deleted here.
  const disposableKey = app.store.createEnrollmentKey({ label: 'UI 待删除密钥', ttlMs: 60_000 })
  await evaluate("document.querySelector('a.nav-link[data-view=\"keys\"]').click()")
  await until(evaluate, "document.querySelector('.key-label-cell')?.innerText.includes('UI 待删除密钥')", 'enrollment key ledger')
  assert.equal(await evaluate('window.__spaMarker'), 'stay', 'keys view stays in the app')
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

  await evaluate("window.__spaMarker = 'stay'; document.querySelector('a.side-sessions-title').click()")
  await until(evaluate, "location.pathname === '/' && document.querySelector('.instance-card.is-active')", 'session home after keys')
  assert.equal(await evaluate('window.__spaMarker'), 'stay')
  assert.match(await evaluate("document.querySelector('.directory-panel').innerText"), /UI 工作区/)
  assert.match(await evaluate("document.querySelector('.remote-session').innerText"), /UI 会话/)
  // Switching the online instance updates both the home directory and the
  // persistent sidebar without leaving the document.
  await evaluate(`document.querySelector('[data-action="select-directory-instance"][data-id="${enrolled2.instanceId}"]').click()`)
  await until(evaluate, "document.querySelector('.directory-panel')?.innerText.includes('远端工作区')", 'second instance workspace in home')
  assert.match(await evaluate("document.querySelector('#sideSessions').innerText"), /远端工作区/)
  // An instance whose DSH permission catalog lacks auto review still renders
  // the explicit choices plus the follow-default choice, while the unavailable
  // Auto review entry stays disabled.
  await evaluate("document.querySelector('.directory-panel [data-action=\"new-remote-session\"]').click()")
  await until(evaluate, "location.pathname === '/new' && document.querySelector('#createSessionForm') && document.querySelector('#createInstanceSelect').value === " + JSON.stringify(enrolled2.instanceId), 'creation page follows the selected instance')
  assert.equal(await evaluate("document.querySelector('input[name=\"workspaceId\"][value=\"ws-remote\"]').checked"), true)
  assert.equal(await evaluate("document.querySelectorAll('input[name=\"permissionPreset\"]:not(:disabled)').length"), 3)
  assert.equal(await evaluate("document.querySelector('input[name=\"permissionPreset\"][value=\"\"]').checked"), true)
  assert.equal(await evaluate("Boolean(document.querySelector('input[name=\"permissionPreset\"][value=\"auto\"]:disabled'))"), true)
  assert.match(await evaluate("document.querySelector('#createSessionForm').innerText"), /自动审查[\s\S]*未启用自动审查插件/)
  await evaluate("document.querySelector('a.side-sessions-title').click()")
  await until(evaluate, "location.pathname === '/' && document.querySelector('.directory-panel')", 'session home from creation page')
  await evaluate(`document.querySelector('[data-action="select-directory-instance"][data-id="${enrolled.instanceId}"]').click()`)
  await until(evaluate, "document.querySelector('.directory-panel')?.innerText.includes('UI 工作区')", 'first instance workspace in home')
  assert.equal(await evaluate('window.__spaMarker'), 'stay', 'switching instances stays in the app')

  await evaluate("document.querySelector('.directory-panel [data-action=\"new-remote-session\"]').click()")
  await until(evaluate, "location.pathname === '/new' && document.querySelector('#createSessionForm')", 'session creation page')
  assert.equal(sessionCreateCalls.length, 0, 'opening the creation page must not create a session')
  assert.equal(await evaluate("document.querySelector('#createInstanceSelect').value"), enrolled.instanceId)
  assert.match(await evaluate("document.querySelector('#createSessionForm').innerText"), /只读[\s\S]*可写[\s\S]*完全访问[\s\S]*自动审查/)
  assert.equal(await evaluate("document.querySelectorAll('input[name=\"modelKey\"]').length"), 3)
  assert.equal(await evaluate("document.querySelector('input[name=\"workspaceId\"][value=\"ws-ui\"]').checked"), true)
  assert.equal(await evaluate("document.querySelector('input[name=\"permissionPreset\"][value=\"\"]').checked"), true)
  assert.equal(await evaluate("document.querySelector('input[name=\"permissionPreset\"][value=\"workspace-write\"]').checked"), false)
  assert.equal(await evaluate("document.querySelector('input[name=\"modelKey\"][value=\"\"]').checked"), true)
  await screenshot('desktop-new-session.png')
  await evaluate(`(() => {
    const input = document.querySelector('#createWorkspaceSearch');
    input.value = 'second';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await until(evaluate, "document.querySelectorAll('#createWorkspaceList input[name=\"workspaceId\"]').length === 1 && document.querySelector('#createWorkspaceList').innerText.includes('第二工作区')", 'creation workspace search')
  await evaluate("document.querySelector('input[name=\"workspaceId\"][value=\"ws-second\"]').closest('label').click()")
  await until(evaluate, "document.querySelector('input[name=\"workspaceId\"][value=\"ws-second\"]').checked", 'workspace changed on creation page')
  await evaluate(`(() => {
    const input = document.querySelector('#createModelSearch');
    input.value = 'custom';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await until(evaluate, "document.querySelectorAll('#createModelList input[name=\"modelKey\"]').length === 1 && document.querySelector('#createModelList').innerText.includes('Custom Model')", 'model search filters the selector')
  await evaluate("document.querySelector('input[name=\"modelKey\"][data-provider=\"custom-provider\"]').closest('label').click()")
  await until(evaluate, "document.querySelector('#createEffortSelect')?.value === 'medium'", 'model default reasoning effort selected')
  await evaluate(`(() => {
    const select = document.querySelector('#createEffortSelect');
    select.value = 'max';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await evaluate("document.querySelector('input[name=\"permissionPreset\"][value=\"auto\"]').closest('label').click()")
  await until(evaluate, "document.querySelector('input[name=\"permissionPreset\"][value=\"auto\"]').checked && !document.querySelector('#createPermissionWarning').hidden", 'auto review selected with warning')
  assert.match(await evaluate("document.querySelector('#createPermissionWarning').innerText"), /误放行|Token/)
  await evaluate("document.querySelector('#createSessionForm button[type=submit]').click()")
  await until(evaluate, "location.pathname.startsWith('/s/')", 'new session route', 15_000)
  assert.equal(app.store.getLinkByPair(enrolled.instanceId, 'ui-created') !== undefined, true)
  assert.deepEqual(sessionCreateCalls.at(-1), {
    workspaceId: 'ws-second',
    permissionPreset: 'auto',
    model: { provider: 'custom-provider', model: 'custom-model', reasoningEffort: 'max' },
  })
  await until(evaluate, "document.querySelector('#sessionApp')?.dataset.presence === 'online'", 'new session online state')
  assert.equal(await evaluate('window.__spaMarker'), 'stay', 'creating and entering a session must not reload')
  assert.equal(await evaluate("document.querySelector('#viewRoot').hidden"), true)
  assert.equal(await evaluate("document.querySelector('#sessionView').hidden"), false)
  assert.equal(await evaluate("document.querySelector('#sessionStylesheet').media"), 'all')
  assert.match(await evaluate("document.querySelector('#sideSessions').innerText"), /UI 工作区/)
  assert.match(await evaluate("document.querySelector('#topbarSection').textContent"), /UI 测试实例/)
  assert.equal(await evaluate("document.querySelector('#statusPill').hidden"), false)
  assert.equal(await evaluate("document.querySelector('#livePill').hidden"), true)
  await until(evaluate, "!document.querySelector('#composerPermission').hidden && document.querySelector('#permissionValue').textContent === '工作区可写'", 'session permission selector')
  await evaluate("document.querySelector('#permissionBtn').click()")
  await until(evaluate, "!document.querySelector('#permissionPopover').hidden && document.querySelectorAll('#permissionPopover .permission-menu-option').length === 4", 'session permission menu')
  await evaluate("document.querySelector('#permissionPopover [data-permission-value=\"auto\"]').click()")
  await until(evaluate, "document.querySelector('.toast-text')?.textContent.includes('审查模式已切换')", 'permission switch toast')
  await until(evaluate, "document.querySelector('#permissionValue').textContent === '自动审查'", 'permission control reflects switch')
  assert.deepEqual(sessionPermissionCalls.at(-1), { sessionId: 'ui-created', preset: 'auto' })
  const createdPath = await evaluate('location.pathname')
  await screenshot('desktop-session.png')

  // The persistent sidebar directory switches instances and enters another
  // session in place; the chat socket is remounted by the app router.
  await evaluate(`(() => { const select = document.querySelector('#sideInstanceSelect'); select.value = ${JSON.stringify(enrolled2.instanceId)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`)
  await until(evaluate, "document.querySelector('#sideSessions').innerText.includes('远端工作区')", 'second instance in sidebar')
  assert.equal(await evaluate("document.querySelector('#topbarSection').textContent"), 'UI 测试实例')
  await evaluate(`(() => { const select = document.querySelector('#sideInstanceSelect'); select.value = ${JSON.stringify(enrolled.instanceId)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`)
  await until(evaluate, "document.querySelector('#sideSessions').innerText.includes('UI 工作区')", 'first instance back in sidebar')
  await evaluate("document.querySelector('[data-action=\"side-open-session\"][data-session-id=\"ui-session\"]').click()")
  try {
    await until(evaluate, `location.pathname !== ${JSON.stringify(createdPath)} && document.querySelector('.side-session.is-current')?.innerText.includes('UI 会话')`, 'switched to the existing session from the sidebar')
  } catch (error) {
    console.log('sidebar switch debug:', await evaluate(`(() => {
      const btn = document.querySelector('[data-action="side-open-session"][data-session-id="ui-session"]');
      return { path: location.pathname, button: btn?.outerHTML, disabled: btn?.disabled, busy: window.__dbg, side: document.querySelector('#sideSessions')?.innerText, modalHidden: document.querySelector('#modalRoot')?.hidden };
    })()`))
    console.log('page errors:', pageErrors)
    throw error
  }
  await until(evaluate, "document.querySelector('#sessionTitle').textContent === 'UI 会话'", 'session header updates after client navigation')
  assert.equal(await evaluate('window.__spaMarker'), 'stay', 'switching sessions must not reload')
  const sessionPath = await evaluate('location.pathname')
  assert.match(await evaluate("document.querySelector('#sideSessions').innerText"), /UI 会话/)
  assert.equal(await evaluate("Boolean(document.querySelector('#aggregateLayer'))"), false, 'legacy aggregate layer must be gone')

  // A cold reload on a session deep link must boot the same authenticated shell
  // and let the persistent directory discover the session's instance again.
  await send('Page.navigate', { url: `${base}${sessionPath}` })
  await until(evaluate, `location.pathname === ${JSON.stringify(sessionPath)} && document.querySelector('#sessionApp')?.dataset.presence === 'online' && document.querySelector('#sideSessions')?.innerText.includes('UI 工作区')`, 'direct session deep-link reload')
  assert.equal(await evaluate("document.querySelector('#sessionStylesheet').media"), 'all')
  assert.equal(await evaluate("document.querySelector('#statusPill').hidden"), false)

  // Session -> storage is a normal in-app route change; the document survives
  // and the session stylesheet is disabled again for management views.
  await evaluate("window.__spaMarker = 'stay'; document.querySelector('a.nav-link[data-view=\"storage\"]').click()")
  await until(evaluate, "location.pathname === '/storage' && document.querySelector('.storage-instance')", 'storage panel')
  assert.equal(await evaluate('window.__spaMarker'), 'stay', 'leaving a session must not reload')
  assert.equal(await evaluate("document.querySelector('body').classList.contains('session-active')"), false)
  assert.equal(await evaluate("document.querySelector('#sessionView').hidden"), true)
  assert.equal(await evaluate("document.querySelector('#sessionStylesheet').media"), 'not all')
  assert.match(await evaluate("document.querySelector('.storage-instance').innerText"), /UI 测试实例/)

  // Browser history re-enters the session view and remounts its socket without
  // a document reload, then returns to storage the same way.
  await evaluate('history.back()')
  await until(evaluate, `location.pathname === ${JSON.stringify(sessionPath)} && document.querySelector('#sessionApp')?.dataset.presence === 'online' && document.body.classList.contains('session-active')`, 'history back remounts the session')
  assert.equal(await evaluate('window.__spaMarker'), 'stay')
  await evaluate('history.forward()')
  await until(evaluate, "location.pathname === '/storage' && document.querySelector('.storage-instance')", 'history forward returns to storage')
  assert.equal(await evaluate('window.__spaMarker'), 'stay')

  // Old `/admin/#view` bookmarks still resolve to the unified path routes.
  await send('Page.navigate', { url: `${base}/admin/#storage` })
  await until(evaluate, "location.pathname === '/storage' && document.querySelector('.storage-instance')", 'legacy hash bookmark migrated to /storage')

  // A signed-out browser is sent to the shared login, then returns to the
  // exact session link after authenticating with the current admin account.
  await send('Network.enable')
  await send('Network.clearBrowserCookies')
  await send('Page.navigate', { url: `${base}${sessionPath}` })
  await until(evaluate, "document.querySelector('#loginForm')", 'passkey login form')
  assert.equal(await evaluate("new URLSearchParams(location.search).get('next')"), sessionPath)
  assert.equal(await evaluate("document.querySelector('#loginUsername').textContent.trim()"), adminUsername)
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
  assert.match(await evaluate("document.querySelector('#sideSessions').innerText"), /UI 工作区/)
  assert.match(await evaluate("document.querySelector('.side-session.is-current').innerText"), /UI 会话/)

  // Phone geometry: session remains full-screen while the same sidebar becomes
  // a drawer carrying the session directory and management links.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await sleep(280)
  await screenshot('mobile-session.png')
  await evaluate("document.querySelector('#menuBtn').click()", { userGesture: true })
  await until(evaluate, "document.body.classList.contains('nav-open') && document.querySelector('#sidebar').getBoundingClientRect().left >= 0", 'mobile navigation drawer open')
  await sleep(260)
  await screenshot('mobile-drawer.png')
  await evaluate("document.querySelector('a.side-all-link').click()")
  await until(evaluate, "location.pathname === '/' && document.querySelector('.instance-card') && !document.body.classList.contains('nav-open')", 'mobile session home')
  await sleep(250)
  await screenshot('mobile-home.png')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  await sleep(200)

  // Deleting an instance from the instances page also removes its used key.
  await evaluate("window.__spaMarker = 'stay'; document.querySelector('a.nav-link[data-view=\"instances\"]').click()")
  await until(evaluate, `document.querySelector('[data-action="delete-instance"][data-id="${enrolled2.instanceId}"]')`, 'instance delete button')
  assert.equal(await evaluate('window.__spaMarker'), 'stay')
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

  // Appearance follows the OS by default, supports explicit light/dark
  // overrides, and remembers the choice in this browser.
  await evaluate("document.querySelector('a.nav-link[data-view=\"settings\"]').click()")
  await until(evaluate, "location.pathname === '/settings' && document.querySelector('.appearance-panel')", 'appearance settings')
  assert.equal(await evaluate("document.documentElement.dataset.colorMode"), 'system')
  assert.equal(await evaluate("document.documentElement.dataset.colorScheme"), await evaluate("matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'"))
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await until(evaluate, "document.documentElement.dataset.colorScheme === 'light'", 'system light mode')
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
  await until(evaluate, "document.documentElement.dataset.colorScheme === 'dark'", 'system dark mode')
  assert.equal(await evaluate("matchMedia('(prefers-color-scheme: dark)').matches"), true)
  await screenshot('desktop-settings-dark.png')
  await evaluate("document.querySelector('.appearance-panel [data-theme-mode-option=\"light\"]').click()")
  assert.equal(await evaluate("document.documentElement.dataset.colorMode"), 'light')
  assert.equal(await evaluate("document.documentElement.dataset.colorScheme"), 'light')
  assert.equal(await evaluate("document.querySelectorAll('.appearance-panel [data-theme-palette-option]').length"), 5)
  await evaluate("document.querySelector('.appearance-panel [data-theme-palette-option=\"tide\"]').click()")
  assert.equal(await evaluate("document.documentElement.dataset.themePalette"), 'tide')
  assert.equal(await evaluate("localStorage.getItem('dsh-relay:theme-palette')"), 'tide')
  assert.equal(await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--forest').trim()"), '#0e4652')
  await screenshot('desktop-settings-light-tide.png')
  await evaluate("document.querySelector('.appearance-panel [data-theme-mode-option=\"dark\"]').click()")
  assert.equal(await evaluate("document.documentElement.dataset.colorMode"), 'dark')
  assert.equal(await evaluate("document.documentElement.dataset.colorScheme"), 'dark')
  assert.equal(await evaluate("localStorage.getItem('dsh-relay:color-mode')"), 'dark')
  await send('Page.navigate', { url: `${base}/settings` })
  await until(evaluate, "location.pathname === '/settings' && document.querySelector('.appearance-panel')", 'appearance settings after reload')
  assert.equal(await evaluate("document.documentElement.dataset.colorScheme"), 'dark')
  assert.equal(await evaluate("document.documentElement.dataset.themePalette"), 'tide')
  assert.equal(await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--forest').trim()"), '#82d6df')
  await evaluate("document.querySelector('#themeBtn').click()")
  await until(evaluate, "!document.querySelector('#themePopover').hidden", 'topbar appearance popover')
  assert.equal(await evaluate("document.querySelector('#themePopover [data-theme-mode-option][aria-checked=\"true\"]')?.dataset.themeModeOption"), 'dark')
  assert.equal(await evaluate("document.querySelector('#themePopover [data-theme-palette-option][aria-checked=\"true\"]')?.dataset.themePaletteOption"), 'tide')
  await screenshot('desktop-theme-popover-dark.png')
  await evaluate("document.querySelector('#themePopover [data-theme-close]').click()")
  await until(evaluate, "document.querySelector('#themePopover').hidden", 'topbar appearance popover closed')

  await evaluate("document.querySelector('a.side-sessions-title').click()")
  await until(evaluate, "location.pathname === '/' && document.querySelector('.instance-card')", 'dark home')
  await screenshot('desktop-home-dark.png')
  await until(evaluate, "document.querySelector('[data-action=\"side-open-session\"][data-session-id=\"ui-session\"]')", 'dark session entry')
  await evaluate("document.querySelector('[data-action=\"side-open-session\"][data-session-id=\"ui-session\"]').click()")
  await until(evaluate, "location.pathname.startsWith('/s/') && document.querySelector('#sessionApp')?.dataset.presence === 'online'", 'dark session')
  await screenshot('desktop-session-dark.png')
  await send('Page.navigate', { url: `${base}/relay/` })
  await until(evaluate, "document.querySelector('#statusCard')", 'public status page')
  await screenshot('status-dark.png')
  await send('Network.clearBrowserCookies')
  await send('Page.navigate', { url: `${base}/` })
  await until(evaluate, "document.querySelector('#loginForm')", 'passkey login form')
  await screenshot('login-dark.png')
  assert.equal(await evaluate("document.documentElement.dataset.colorScheme"), 'dark')
  await evaluate("document.querySelector('#authThemeBtn').click()")
  await until(evaluate, "!document.querySelector('#themePopover').hidden", 'login theme popover')
  await screenshot('login-theme-popover-dark.png')
  await evaluate("document.querySelector('#themePopover [data-theme-mode-option=\"system\"]').click()")
  await evaluate("document.querySelector('#themePopover [data-theme-palette-option=\"evergreen\"]').click()")
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await until(evaluate, "document.documentElement.dataset.colorScheme === 'light'", 'system light restored')
  assert.equal(await evaluate("localStorage.getItem('dsh-relay:color-mode')"), 'system')
  assert.equal(await evaluate("localStorage.getItem('dsh-relay:theme-palette')"), 'evergreen')
  await evaluate("document.querySelector('#themePopover [data-theme-close]').click()")
  await until(evaluate, "document.querySelector('#themePopover').hidden", 'login theme popover closed')

  const errors = pageErrors.filter(error => !String(error).includes('favicon'))
  assert.deepEqual(errors, [], 'admin UI should not raise uncaught errors')
  await send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: virtualAuthenticator.authenticatorId })
  console.log('admin ui check ok')
} finally {
  try { cdp?.ws?.close() } catch {}
  try { plugin.close() } catch {}
  try { plugin2.close() } catch {}
  try { browser.kill() } catch {}
  if (browser.exitCode === null) await Promise.race([new Promise(resolve => browser.once('exit', resolve)), sleep(2500)])
  await app.close()
  await rm(dataDir, { recursive: true, force: true }).catch(() => {})
  await rm(profileDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).catch(() => {})
}
