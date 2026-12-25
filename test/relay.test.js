import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { createRelayServer } from '../src/server.js'
import { Store } from '../src/db.js'
import {
  generateInstanceKeyPair, signInstanceChallenge,
} from '../src/crypto.js'
import { VirtualAuthenticator } from './webauthn.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function cookiePair(response) {
  return String(response.headers.get('set-cookie') ?? '').split(';')[0]
}

async function waitFor(predicate, label = 'condition', timeout = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (predicate()) return
    await sleep(15)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function connectRaw(url, options) {
  const ws = new WebSocket(url, options)
  const listeners = []
  const queue = []
  ws.on('message', (raw) => {
    let message
    try { message = JSON.parse(raw.toString()) } catch { return }
    if (listeners.length > 0) {
      for (const listener of [...listeners]) listener(message)
    } else queue.push(message)
  })
  return {
    ws,
    send: value => ws.send(JSON.stringify(value)),
    next(timeout = 4000) {
      if (queue.length > 0) return Promise.resolve(queue.shift())
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { listeners.splice(listeners.indexOf(on), 1); reject(new Error('ws message timeout')) }, timeout)
        const on = (message) => { clearTimeout(timer); listeners.splice(listeners.indexOf(on), 1); resolve(message) }
        listeners.push(on)
      })
    },
    onMessage(listener) { listeners.push(listener) },
  }
}

test('relay supports setup, instance auth, links, browser actions, uploads, reset, and admin APIs', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'dsh-relay-test-'))
  const app = createRelayServer({ dataDir })
  const { port } = await app.listen(0, '127.0.0.1')
  const base = `http://127.0.0.1:${port}`
  app.store.setSetting('public_url', base)
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const api = (path, options = {}) => fetch(`${base}${path}`, options)
  const jsonPost = (path, body, headers = {}) => api(path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  })
  let response

  let res = await api('/healthz')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, service: 'dsh-relay-server' })
  res = await api('/relay/assets/viewport.js')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-cache')
  assert.match(await res.text(), /computeViewportFrame/)
  res = await api('/relay/assets/session.js')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-cache')
  assert.match(await res.text(), /is-context/)
  res = await api('/admin/assets/admin.js')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-cache')
  assert.match(await res.text(), /delete-instance/)
  res = await api('/admin/assets/app.css')
  assert.equal(res.status, 200)
  assert.match(await res.text(), /session-active/)
  res = await api('/relay/')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')

  // One shell serves login, management, and session routes; every protected
  // route is refused on the server without the passkey-backed account session.
  res = await api('/')
  assert.equal(res.status, 200)
  const loginShell = await res.text()
  assert.match(loginShell, /id="appShell"/)
  assert.match(loginShell, /id="sessionView"/)
  assert.doesNotMatch(loginShell, /aggregateLayer/)
  const loginBootMatch = /<script id="relayBoot" type="application\/json">([\s\S]*?)<\/script>/.exec(loginShell)
  assert.ok(loginBootMatch, 'the shell must embed its initial auth state')
  const loginBoot = JSON.parse(loginBootMatch[1])
  assert.equal(loginBoot.setupRequired, true)
  assert.equal(loginBoot.authenticated, false)
  assert.equal(loginBoot.csrf, undefined)
  const versionedCss = /href="(\/admin\/assets\/app\.css\?v=[^"]+)"/.exec(loginShell)
  assert.ok(versionedCss, 'the shell must reference content-versioned assets')
  res = await api(versionedCss[1])
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  assert.match(await res.text(), /session-active/)
  for (const guarded of ['/instances', '/keys', '/links', '/storage', '/audit', '/settings']) {
    res = await api(guarded, { redirect: 'manual' })
    assert.equal(res.status, 302, `${guarded} must require an account session`)
    assert.equal(res.headers.get('location'), `/?next=${encodeURIComponent(guarded)}`)
  }

  res = await api('/admin/api/bootstrap-state')
  const initialBoot = await res.json()
  assert.equal(initialBoot.setupRequired, true)
  assert.equal(initialBoot.passkeyCount, 0)
  assert.equal(initialBoot.username, 'chofu')
  assert.equal(initialBoot.version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)

  const setupCode = app.store.getMeta('bootstrap_code')
  const initialAdminUsername = '测试管理员'
  res = await jsonPost('/admin/api/setup/passkey/options', { code: 'WRONG-CODE' })
  assert.equal(res.status, 403)
  res = await jsonPost('/admin/api/setup', { code: setupCode, password: 'correct horse battery staple' })
  assert.equal(res.status, 404)
  res = await jsonPost('/admin/api/setup/passkey/options', { code: setupCode, username: '   ' })
  assert.equal(res.status, 422)
  assert.equal((await res.json()).code, 'invalid-username')
  res = await jsonPost('/admin/api/setup/passkey/options', { code: setupCode, username: 'x'.repeat(33) })
  assert.equal(res.status, 422)
  res = await jsonPost('/admin/api/setup/passkey/options', { code: setupCode, username: initialAdminUsername })
  assert.equal(res.status, 200)
  const setupOptions = await res.json()
  assert.equal(setupOptions.options.rp.id, '127.0.0.1')
  assert.equal(setupOptions.options.user.name, initialAdminUsername)
  assert.ok(Array.isArray(setupOptions.options.excludeCredentials))
  const authenticator = new VirtualAuthenticator({ rpID: '127.0.0.1', origin: base })
  res = await jsonPost('/admin/api/setup/passkey/verify', {
    flowId: setupOptions.flowId, response: await authenticator.create(setupOptions.options),
  })
  assert.equal(res.status, 200)
  const adminCookie = cookiePair(res)
  const setup = await res.json()
  assert.ok(setup.csrf)
  assert.equal(setup.passkeyCount, 1)
  assert.equal(setup.username, initialAdminUsername)
  assert.equal(setup.role, 'admin')
  const cookieHeader = String(res.headers.get('set-cookie') ?? '')
  assert.match(cookieHeader, /^dsh_relay_session=/)
  assert.match(cookieHeader, /Path=\//)
  assert.match(cookieHeader, /HttpOnly/)
  assert.match(cookieHeader, /SameSite=Lax/)
  assert.equal(app.store.getAccount(initialAdminUsername)?.role, 'admin')
  assert.equal(app.store.getAccount('chofu'), undefined)
  assert.equal(app.store.getMeta('bootstrap_code'), undefined)
  const adminHeaders = { cookie: adminCookie, 'x-csrf-token': setup.csrf }
  const adminGet = async (path) => {
    const response = await api(path, { headers: { cookie: adminCookie } })
    assert.equal(response.status, 200, `${path} returned ${response.status}`)
    return response.json()
  }
  const adminPost = async (path, body = {}) => {
    const response = await jsonPost(path, body, adminHeaders)
    const parsed = await response.json()
    assert.equal(response.status, 200, `${path}: ${JSON.stringify(parsed)}`)
    return parsed
  }
  const sessionApi = (path, options = {}) => api(path, {
    ...options, headers: { cookie: adminCookie, ...(options.headers || {}) },
  })
  const sessionPost = (path, body = {}) => jsonPost(path, body, { cookie: adminCookie })

  let me = await adminGet('/admin/api/me')
  assert.equal(me.authenticated, true)
  assert.equal(me.passkeyCount, 1)
  assert.equal(me.username, initialAdminUsername)
  assert.equal(me.role, 'admin')
  assert.equal('totpEnabled' in me, false)
  await assert.rejects(() => fetch(`${base}/admin/api/keys`, { method: 'POST', headers: { cookie: adminCookie, 'content-type': 'application/json' }, body: '{}' }).then(r => { if (!r.ok) throw new Error('csrf'); return r }))

  let adminUsername = initialAdminUsername
  res = await jsonPost('/admin/api/account/rename', { username: 'someone-else' }, { cookie: adminCookie })
  assert.equal(res.status, 403, 'renaming the admin requires CSRF')
  res = await jsonPost('/admin/api/account/rename', { username: '   ' }, adminHeaders)
  assert.equal(res.status, 422)
  const renamedAdminUsername = '新管理员'
  const renamed = await adminPost('/admin/api/account/rename', { username: renamedAdminUsername })
  assert.equal(renamed.username, renamedAdminUsername)
  adminUsername = renamedAdminUsername
  me = await adminGet('/admin/api/me')
  assert.equal(me.username, adminUsername)
  const overviewAfterRename = await adminGet('/admin/api/overview')
  assert.equal(overviewAfterRename.admin.username, adminUsername)
  res = await api('/admin/api/bootstrap-state')
  assert.equal((await res.json()).username, adminUsername)
  const adminRenameAudit = await adminGet('/admin/api/audit?type=admin.renamed&limit=20')
  assert.ok(adminRenameAudit.events.some(event => event.detail?.from === initialAdminUsername && event.detail?.to === adminUsername))

  // Password and TOTP endpoints are removed with the one-time-code scheme.
  for (const removed of ['/admin/api/setup', '/admin/api/login', '/admin/api/password', '/admin/api/totp/setup', '/admin/api/totp/enable', '/admin/api/totp/disable']) {
    const response = await jsonPost(removed, {}, adminHeaders)
    assert.equal(response.status, 404, `${removed} should be gone`)
  }

  // The current admin name is required for login; a renamed or unknown name is rejected.
  res = await jsonPost('/admin/api/login/passkey/options', { username: initialAdminUsername })
  assert.equal(res.status, 401)
  res = await jsonPost('/admin/api/login/passkey/options', { username: 'someone-else' })
  assert.equal(res.status, 401)
  assert.equal((await res.json()).code, 'invalid-credentials')

  // A passkey login challenge is single-use, and the passkey counter advances.
  res = await jsonPost('/admin/api/login/passkey/options', { username: adminUsername })
  assert.equal(res.status, 200)
  const loginChallenge = await res.json()
  const loginAssertion = await authenticator.get(loginChallenge.options)
  res = await jsonPost('/admin/api/login/passkey/verify', { flowId: loginChallenge.flowId, response: loginAssertion })
  assert.equal(res.status, 200)
  const second = await res.json()
  const secondCookie = cookiePair(res)
  assert.notEqual(secondCookie, adminCookie)
  assert.ok(second.csrf)
  res = await jsonPost('/admin/api/login/passkey/verify', { flowId: loginChallenge.flowId, response: loginAssertion })
  assert.equal(res.status, 400, 'a login challenge cannot be replayed')

  // An unknown credential is rejected with a fresh challenge.
  res = await jsonPost('/admin/api/login/passkey/options', { username: adminUsername })
  const unknownChallenge = await res.json()
  const stranger = new VirtualAuthenticator({ rpID: '127.0.0.1', origin: base })
  res = await jsonPost('/admin/api/login/passkey/verify', {
    flowId: unknownChallenge.flowId, response: await stranger.get(unknownChallenge.options),
  })
  assert.equal(res.status, 401)

  // Add a second passkey through the authenticated settings API and use it.
  res = await jsonPost('/admin/api/passkeys/options', {}, adminHeaders)
  assert.equal(res.status, 200)
  const addOptions = await res.json()
  const secondAuthenticator = new VirtualAuthenticator({ rpID: '127.0.0.1', origin: base })
  res = await jsonPost('/admin/api/passkeys', {
    flowId: addOptions.flowId, response: await secondAuthenticator.create(addOptions.options),
  }, adminHeaders)
  assert.equal(res.status, 200)
  assert.equal((await res.json()).passkeys.length, 2)
  let passkeys = await adminGet('/admin/api/passkeys')
  assert.equal(passkeys.passkeys.length, 2)
  assert.ok(passkeys.passkeys.every(item => item.lastUsedAt === null || typeof item.lastUsedAt === 'number'))
  response = await jsonPost('/admin/api/passkeys/rename', {
    id: authenticator.credentialId, name: '备用通行密钥',
  }, { cookie: adminCookie })
  assert.equal(response.status, 403, 'renaming a passkey requires CSRF')
  response = await jsonPost('/admin/api/passkeys/rename', {
    id: authenticator.credentialId, name: '   ',
  }, adminHeaders)
  assert.equal(response.status, 422)
  const renamedPasskey = await adminPost('/admin/api/passkeys/rename', {
    id: authenticator.credentialId, name: '  备用通行密钥  ',
  })
  assert.ok(renamedPasskey.passkeys.some(item => item.id === authenticator.credentialId && item.name === '备用通行密钥'))
  passkeys = await adminGet('/admin/api/passkeys')
  assert.ok(passkeys.passkeys.some(item => item.name === '备用通行密钥'))
  const renameAudit = await adminGet('/admin/api/audit?type=admin.passkey_renamed&limit=20')
  assert.ok(renameAudit.events.some(event => event.detail?.id === authenticator.credentialId && event.detail?.name === '备用通行密钥'))

  res = await jsonPost('/admin/api/login/passkey/options', { username: adminUsername })
  const secondLoginChallenge = await res.json()
  res = await jsonPost('/admin/api/login/passkey/verify', {
    flowId: secondLoginChallenge.flowId, response: await secondAuthenticator.get(secondLoginChallenge.options),
  })
  assert.equal(res.status, 200)

  const deleted = await adminPost('/admin/api/passkeys/delete', { id: secondAuthenticator.credentialId })
  assert.equal(deleted.passkeys.length, 1)
  res = await jsonPost('/admin/api/passkeys/delete', { id: authenticator.credentialId }, adminHeaders)
  assert.equal(res.status, 409)
  assert.equal((await res.json()).code, 'last-passkey')

  // A legacy password admin database is migrated to the passkey-only flow.
  const legacyDir = mkdtempSync(join(tmpdir(), 'dsh-relay-legacy-'))
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const raw = new DatabaseSync(join(legacyDir, 'relay.sqlite'))
    raw.exec(`CREATE TABLE admins (
      id INTEGER PRIMARY KEY CHECK (id = 1), password_hash TEXT NOT NULL, totp_secret TEXT,
      totp_enabled INTEGER NOT NULL DEFAULT 0, totp_recovery TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`)
    raw.prepare('INSERT INTO admins VALUES (1, ?, NULL, 0, NULL, 1, 1)').run('legacy-hash')
    raw.close()
    const migrated = createRelayServer({ dataDir: legacyDir })
    assert.equal(migrated.store.hasAdminPasskeys(), false)
    assert.ok(migrated.store.getMeta('bootstrap_code'))
    assert.equal(migrated.store.listAdminSessions().length, 0)
    assert.equal(migrated.store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admins'").get(), undefined)
    await migrated.close()
  } finally { rmSync(legacyDir, { recursive: true, force: true }) }

  const createdKey = await adminPost('/admin/api/keys', { label: 'Test workstation', ttlMinutes: 15 })
  assert.match(createdKey.key.secret, /^dsh_relay_/)

  // Unauthenticated and replayed enrollment keys are rejected.
  const keyPair = generateInstanceKeyPair()
  const discardKey = await adminPost('/admin/api/keys', { label: 'Temporary key', ttlMinutes: 5 })
  let keys = await adminGet('/admin/api/keys')
  assert.ok(keys.keys.some(key => key.id === discardKey.key.id && key.status === 'unused'))
  response = await jsonPost('/admin/api/keys/delete', { id: discardKey.key.id }, { cookie: adminCookie })
  assert.equal(response.status, 403, 'deleting a key requires CSRF')
  await adminPost('/admin/api/keys/delete', { id: discardKey.key.id })
  keys = await adminGet('/admin/api/keys')
  assert.equal(keys.keys.some(key => key.id === discardKey.key.id), false)
  response = await jsonPost('/relay/_api/enroll', { code: discardKey.key.secret, publicKey: keyPair.publicKey })
  assert.equal(response.status, 401, 'a deleted enrollment key cannot enroll an instance')
  response = await jsonPost('/admin/api/keys/delete', { id: discardKey.key.id }, adminHeaders)
  assert.equal(response.status, 404)
  assert.equal((await response.json()).code, 'not_found')

  response = await jsonPost('/relay/_api/enroll', { code: 'dsh_relay_not-a-real-key', label: 'X', publicKey: keyPair.publicKey })
  assert.equal(response.status, 401)
  response = await jsonPost('/relay/_api/enroll', { code: createdKey.key.secret, label: 'ignored', publicKey: keyPair.publicKey, pluginVersion: '0.3.0' })
  assert.equal(response.status, 200)
  const enrolled = await response.json()
  assert.match(enrolled.instanceId, /^[0-9A-HJKMNP-TV-Z]{26}$/)
  assert.equal(enrolled.label, 'Test workstation', 'the enrollment key label names the instance')
  response = await jsonPost('/relay/_api/enroll', { code: createdKey.key.secret, label: 'Again', publicKey: keyPair.publicKey })
  assert.equal(response.status, 401)

  // A used key cannot be deleted on its own; it goes away with its instance.
  const usedKeys = await adminGet('/admin/api/keys')
  const usedKey = usedKeys.keys.find(key => key.id === createdKey.key.id)
  assert.equal(usedKey?.status, 'used')
  assert.equal(usedKey?.usedBy, enrolled.instanceId)
  response = await jsonPost('/admin/api/keys/delete', { id: createdKey.key.id }, adminHeaders)
  assert.equal(response.status, 409)
  assert.equal((await response.json()).code, 'key_used')
  const keysAfterUsedDeleteAttempt = await adminGet('/admin/api/keys')
  assert.ok(keysAfterUsedDeleteAttempt.keys.some(key => key.id === createdKey.key.id))

  // Fake DSH instance: signs the challenge then serves relay RPC methods.
  let attachedView = {
    sessionId: 'session-demo', title: '测试会话', revision: 1, running: false, streamingText: '',
    messages: [{ id: 'm1', seq: 1, role: 'assistant', blocks: [{ type: 'text', text: '你好' }] }],
    queue: [], todos: [], hasMore: false, oldestSeq: 1,
    stats: {
      session: { turns: 2, steps: 12, llmMs: 5000, toolMs: 2000, ttftMs: 600, ttftSteps: 2, decodeMs: 2000, decodeTokens: 500 },
      usage: { uncachedInputTokens: 1000, outputTokens: 500, cacheReadTokens: 9000, cacheWriteTokens: 0 },
      pressure: { pressureTokens: 30000, projectedTokens: 32000, contextWindow: 128000 },
      breakdown: { systemTokens: 5000, toolsTokens: 3000, messageTokens: 24000 },
    },
    pending: [
      { id: 'q1', kind: 'question', questions: [{ id: 'approach', question: '选择方法', options: [{ label: 'A' }, { label: 'B' }] }] },
      {
        id: 'a1',
        kind: 'approval',
        toolName: 'bash',
        callId: 'call-review',
        reason: 'Auto review 拒绝了此调用：删除构建目录',
        createdAt: Date.now(),
        review: {
          protocol: 1,
          kind: 'review',
          sessionId: 'session-demo',
          callId: 'call-review',
          toolName: 'bash',
          reason: {
            raw: 'Auto review denied tool "bash": Deletes the build directory',
            displayReason: { en: 'Auto review denied this call: Deletes the build directory', zh: 'Auto review 拒绝了此调用：Deletes the build directory' },
            reviewer: 'Deletes the build directory',
          },
          command: 'rm -rf build/',
          translation: { status: 'ok', text: '删除构建目录', targetLanguage: 'zh-CN' },
          annotations: {
            status: 'ok',
            annotations: [{ start: 0, end: 12, quote: 'rm -rf build/', title: '删除目录', note: '这会删除构建目录' }],
            targetLanguage: 'zh-CN',
          },
          config: {
            protocol: 1, enabled: true, noteEnabled: true, noteForNonReviewApprovals: false,
            noteMaxChars: 2000, forwardMode: 'ask', defaultForward: true, maxForwardChars: 8000,
            targetLanguage: 'ui', resolvedTargetLanguage: 'zh-CN', showOriginal: true,
            translate: true, translateForForward: true, annotate: true, annotationTimeoutMs: 15000,
            maxAnnotations: 8, translationProvider: 'llm', translationTimeoutMs: 10000,
            reviewerReasonPattern: '^Auto review denied tool "(?<tool>[^"]+)"(?:: (?<reason>[\\s\\S]+))?$',
          },
        },
      },
    ],
    permission: {
      current: 'workspace-write',
      options: [
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'auto', name: 'auto' },
      ],
      defaultPreset: 'workspace-write',
    },
  }
  const pluginCalls = []
  const sessionCreateParams = []
  let pluginTooOld = false
  let plugin
  const pluginWss = new WebSocket(`ws://127.0.0.1:${port}/relay/_plugin/ws`)
  const pluginQueue = []
  const pluginNotifies = []
  const pluginWaiters = new Map()
  let pluginSeq = 0
  pluginWss.on('message', async (raw) => {
    const message = JSON.parse(raw.toString())
    if (message.type === 'challenge') {
      const signature = signInstanceChallenge(keyPair.privateKey, `dsh-relay:1:${message.challenge}`)
      pluginWss.send(JSON.stringify({ type: 'auth', instanceId: enrolled.instanceId, signature, pluginVersion: '0.3.0', dshVersion: 'test' }))
    } else if (message.type === 'ready') {
      pluginQueue.push(message)
    } else if (message.type === 'notify') {
      pluginNotifies.push(message)
    } else if (message.type === 'request') {
      pluginCalls.push(message)
      try {
        let result
        switch (message.method) {
          case 'session.attach': result = { view: attachedView }; break
          case 'session.answer': result = { ok: true, answer: message.params.payload }; break
          case 'session.permission': result = { currentValue: message.params.preset }; break
          case 'session.review.note':
            if (message.params.note === 'too long') {
              throw Object.assign(new Error('note exceeds 2000 characters'), { code: 'note-too-long' })
            }
            result = { ok: true }
            break
          case 'session.review.delivery': result = { state: 'delivered' }; break
          case 'session.review.annotations': result = {
            view: {
              status: 'ok',
              annotations: [{ start: 0, end: 12, quote: 'rm -rf build/', title: '删除目录', note: '这会删除构建目录' }],
              targetLanguage: 'zh-CN',
            },
          }; break
          case 'session.message': result = { accepted: true }; break
          case 'session.queue.steer': result = { ok: true }; break
          case 'upload.begin': result = { ok: true }; break
          case 'upload.chunk': result = { received: message.params.data.length }; break
          case 'upload.finish': result = { receiptId: 'receipt-1', attachment: { attachmentId: 'sha256:demo', name: 'note.txt', bytes: 5 }, kind: 'file', name: 'note.txt', mediaType: 'text/plain' }; break
          case 'session.history': result = { messages: [], hasMore: false }; break
          case 'catalog.list': if (pluginTooOld) throw Object.assign(new Error('未知方法：catalog.list'), { code: 'unknown_method' }); result = {
            workspaces: [{ id: 'ws-main', title: '主工作区', path: '/work/main', sessions: [
              { sessionId: 'session-demo', title: '测试会话', updatedAt: 2000, running: true, blank: false, agentAvailable: true },
              { sessionId: 'session-other', title: '', updatedAt: 1000, running: false, blank: false, agentAvailable: false },
            ] }, { id: 'ws-empty', title: '空工作区', path: '/work/empty', sessions: [] }],
            otherSessions: [],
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
                groups: [{
                  id: 'deepseek-account', name: 'DeepSeek Account',
                  models: [{
                    id: 'deepseek-chat', name: 'DeepSeek Chat', badge: { text: '推荐', tone: 'info' },
                    reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
                  }],
                }],
                failures: [],
              },
            },
          }; break
          case 'session.create': if (pluginTooOld) throw Object.assign(new Error('未知方法：session.create'), { code: 'unknown_method' }); sessionCreateParams.push(message.params); result = { sessionId: 'session-created', title: '新建会话' }; break
          case 'attachment.open': result = { streamId: 'stream-1', totalBytes: 5, kind: 'file', mediaType: 'application/octet-stream', name: 'note.txt', chunkSize: 4 }; break
          case 'attachment.read': {
            const offset = Number(message.params.offset) || 0
            const bytes = Buffer.from('hello').subarray(offset, offset + 2)
            const nextOffset = offset + bytes.length
            result = { dataBase64: bytes.toString('base64'), nextOffset, done: nextOffset >= 5 }
            break
          }
          case 'attachment.close': result = { ok: true }; break
          default: throw Object.assign(new Error(`unexpected ${message.method}`), { code: 'unexpected' })
        }
        pluginWss.send(JSON.stringify({ type: 'response', id: message.id, ok: true, result }))
      } catch (error) {
        pluginWss.send(JSON.stringify({ type: 'response', id: message.id, ok: false, error: { code: error.code ?? 'error', message: error.message } }))
      }
    } else if (message.type === 'response') {
      const waiter = pluginWaiters.get(message.id)
      if (waiter) { pluginWaiters.delete(message.id); waiter(message) }
    }
  })
  plugin = {
    ws: pluginWss,
    request(method, params = {}) {
      const id = `plugin-${++pluginSeq}`
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pluginWaiters.delete(id); reject(new Error('plugin response timeout')) }, 4000)
        pluginWaiters.set(id, (message) => { clearTimeout(timer); message.ok ? resolve(message.result) : reject(new Error(message.error?.message)) })
        pluginWss.send(JSON.stringify({ type: 'request', id, method, params }))
      })
    },
  }
  t.after(() => { try { pluginWss.close() } catch {} })
  const readyMessage = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('plugin ready timeout')), 4000)
    const poll = setInterval(() => { if (pluginQueue.length > 0) { clearInterval(poll); clearTimeout(timer); resolve(pluginQueue.shift()) } }, 10)
  })
  assert.equal(readyMessage.label, 'Test workstation')

  let overview = await adminGet('/admin/api/overview')
  assert.equal(overview.counts.instancesOnline, 1)
  assert.equal(overview.instances[0].label, 'Test workstation')

  // Issue a link through the authenticated plugin connection.
  const link = await plugin.request('link.ensure', { sessionId: 'session-demo', title: '测试会话' })
  assert.match(link.url, new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/s/[0-9A-HJKMNP-TV-Z]{26}$`))
  const token = link.token
  assert.match(token, /^[0-9A-HJKMNP-TV-Z]{26}$/)
  assert.match(token[0], /^[0-7]$/)
  assert.equal(link.url, `${base}/s/${token}`)

  // The session page renders the review snapshot with the relay's own web
  // card while notes still forward through the plugin's validation.
  response = await sessionPost(`/s/${token}/review/note`, {
    callId: 'call-review', note: '不要删 build/，改用 pnpm clean。', forward: true, locale: 'zh-CN',
  })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  const reviewNoteCall = pluginCalls.find(call => call.method === 'session.review.note')
  assert.equal(reviewNoteCall.params.sessionId, 'session-demo')
  assert.equal(reviewNoteCall.params.callId, 'call-review')
  assert.equal(reviewNoteCall.params.note, '不要删 build/，改用 pnpm clean。')
  assert.equal(reviewNoteCall.params.forward, true)
  response = await sessionPost(`/s/${token}/review/note`, {
    callId: 'call-review', note: 'too long', forward: false,
  })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).code, 'note-too-long')
  response = await sessionApi(`/s/${token}/review/delivery?callId=call-review`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { state: 'delivered' })
  response = await sessionApi(`/s/${token}/review/annotations?callId=call-review&locale=zh-CN`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    view: {
      status: 'ok',
      annotations: [{ start: 0, end: 12, quote: 'rm -rf build/', title: '删除目录', note: '这会删除构建目录' }],
      targetLanguage: 'zh-CN',
    },
  })
  const annotationsCall = pluginCalls.find(call => call.method === 'session.review.annotations')
  assert.equal(annotationsCall.params.sessionId, 'session-demo')
  assert.equal(annotationsCall.params.callId, 'call-review')
  assert.equal(annotationsCall.params.locale, 'zh-CN')

  res = await api(`/s/${token}/meta`)
  assert.equal(res.status, 401, 'session metadata requires a logged-in account')
  res = await api(`/s/${token}`, { redirect: 'manual' })
  assert.equal(res.status, 302)
  assert.match(res.headers.get('location') ?? '', /^\/\?next=%2Fs%2F/)
  await new Promise((resolve, reject) => {
    const unauthorized = new WebSocket(`ws://127.0.0.1:${port}/s/${token}/ws`)
    unauthorized.once('open', () => reject(new Error('unauthenticated session socket opened')))
    unauthorized.once('unexpected-response', (_request, response) => {
      assert.equal(response.statusCode, 401)
      response.resume()
      resolve()
    })
    unauthorized.once('error', () => resolve())
  })
  response = await sessionApi(`/s/${token}`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  const sessionShell = await response.text()
  assert.match(sessionShell, /id="sessionApp"/)
  assert.match(sessionShell, /id="sideSessions"/)
  assert.match(sessionShell, /id="sessionView"/)
  assert.doesNotMatch(sessionShell, /aggregateLayer/)
  const sessionBootMatch = /<script id="relayBoot" type="application\/json">([\s\S]*?)<\/script>/.exec(sessionShell)
  assert.ok(sessionBootMatch, 'the session shell must embed its auth state')
  const sessionBoot = JSON.parse(sessionBootMatch[1])
  assert.equal(sessionBoot.setupRequired, false)
  assert.equal(sessionBoot.authenticated, true)
  assert.equal(sessionBoot.csrf, setup.csrf)
  assert.equal(sessionBoot.username, adminUsername)
  assert.match(sessionBoot.assets.session, /^\/relay\/assets\/session\.js\?v=/)
  assert.match(sessionShell, /rel="modulepreload" href="\/relay\/assets\/session\.js\?v=[^"]+"/)
  assert.match(sessionShell, /href="\/admin\/assets\/admin\.css\?v=/)

  // Token lookup is normalized (case and Crockford confusables) on every
  // session route, while malformed values keep the invalid state.
  const normalizedVariant = token.toLowerCase().replace(/0/g, 'o').replace(/1/g, 'i')
  response = await sessionApi(`/s/${normalizedVariant}/meta`)
  assert.equal(response.status, 200, 'normalized token resolves the same session metadata')
  response = await sessionApi(`/s/${normalizedVariant}`)
  assert.equal(response.status, 200, 'normalized token resolves the same session page')
  response = await sessionApi('/s/not-a-token')
  assert.equal(response.status, 404)
  assert.match(await response.text(), /id="lockOverlay"/)
  response = await sessionApi('/s/not-a-token/meta')
  assert.equal(response.status, 404)
  assert.equal((await response.json()).code, 'invalid_token')
  response = await sessionApi(`/s/${'0'.repeat(26)}`)
  assert.equal(response.status, 404, 'unknown canonical tokens render the invalid state')
  response = await sessionApi(`/s/${'0'.repeat(26)}/meta`)
  assert.equal(response.status, 410, 'unknown canonical tokens stay invalid on subroutes')

  // The former `/relay/<token>` page/API/socket routes no longer resolve to a
  // session. The legacy page falls back to the unified shell with a 404.
  response = await api(`/relay/${token}`, { headers: { cookie: adminCookie }, redirect: 'manual' })
  assert.equal(response.status, 404, 'legacy /relay/<token> page must not serve a session')
  response = await sessionApi(`/relay/${token}/meta`)
  assert.equal(response.status, 404, 'legacy /relay/<token> API must not resolve')
  await new Promise((resolve, reject) => {
    const legacy = new WebSocket(`ws://127.0.0.1:${port}/relay/${token}/ws`, { headers: { cookie: adminCookie } })
    legacy.once('open', () => reject(new Error('legacy session socket opened')))
    legacy.once('unexpected-response', (_request, wsResponse) => {
      assert.equal(wsResponse.statusCode, 404)
      wsResponse.resume()
      resolve()
    })
    legacy.once('error', () => resolve())
  })

  response = await sessionApi('/instances')
  assert.equal(response.status, 200, 'management routes share the authenticated shell')
  assert.match(await response.text(), /id="sessionView"/)
  response = await api('/instances', { headers: { cookie: adminCookie } })
  assert.equal(response.status, 200)
  const normalized = await adminGet('/admin/api/links')

  // The passkey-protected remote controls list workspaces and sessions and can create a blank session.
  res = await api(`/admin/api/remote/catalog?instanceId=${enrolled.instanceId}`)
  assert.equal(res.status, 401)
  const remoteCatalog = await adminGet(`/admin/api/remote/catalog?instanceId=${enrolled.instanceId}`)
  assert.equal(remoteCatalog.instanceId, enrolled.instanceId)
  assert.equal(remoteCatalog.workspaces.length, 2)
  assert.equal(remoteCatalog.workspaces[0].id, 'ws-main')
  assert.deepEqual(remoteCatalog.workspaces[0].sessions.map(item => item.sessionId), ['session-demo', 'session-other'])
  assert.equal(remoteCatalog.workspaces[0].sessions[0].title, '测试会话')
  assert.equal(remoteCatalog.workspaces[0].sessions[0].running, true)
  assert.equal(remoteCatalog.workspaces[1].sessions.length, 0)
  assert.deepEqual(remoteCatalog.createOptions.permission, {
    options: [
      { value: 'read-only', name: 'read-only' },
      { value: 'workspace-write', name: 'workspace-write' },
      { value: 'danger-full-access', name: 'danger-full-access' },
      { value: 'auto', name: 'auto' },
    ],
    defaultPreset: 'workspace-write',
  })
  assert.deepEqual(remoteCatalog.createOptions.models, {
    default: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high' },
    groups: [{
      id: 'deepseek-account', name: 'DeepSeek Account',
      models: [{
        id: 'deepseek-chat', name: 'DeepSeek Chat', badge: { text: '推荐', tone: 'info' },
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
      }],
    }],
    failures: [],
  })
  const opened = await adminPost('/admin/api/remote/open', { instanceId: enrolled.instanceId, sessionId: 'session-demo', title: '测试会话' })
  assert.equal(opened.url, link.url)
  assert.equal(opened.token, token)
  const createdRemote = await adminPost('/admin/api/remote/create', { instanceId: enrolled.instanceId, workspaceId: 'ws-main' })
  assert.equal(createdRemote.sessionId, 'session-created')
  assert.match(createdRemote.url, /\/s\/[0-9A-HJKMNP-TV-Z]{26}$/)
  assert.notEqual(createdRemote.token, token)
  assert.ok(app.store.getLinkByPair(enrolled.instanceId, 'session-created'))
  assert.ok(pluginCalls.some(call => call.method === 'session.create' && call.params.workspaceId === 'ws-main'))
  assert.deepEqual(sessionCreateParams[0], { workspaceId: 'ws-main' })
  assert.ok(app.store.listAudit({ type: 'session.created', limit: 10 }).some(event => event.sessionId === 'session-created'))

  // Session creation can carry a permission preset and a complete model
  // selection; the relay normalizes the request and forwards it to dsh-relay.
  const createdConfigured = await adminPost('/admin/api/remote/create', {
    instanceId: enrolled.instanceId,
    workspaceId: 'ws-empty',
    permissionPreset: 'auto',
    model: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high' },
  })
  assert.equal(createdConfigured.sessionId, 'session-created')
  assert.deepEqual(sessionCreateParams.at(-1), {
    workspaceId: 'ws-empty',
    permissionPreset: 'auto',
    model: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high' },
  })
  assert.deepEqual(
    app.store.listAudit({ type: 'session.created', limit: 10 }).find(event => event.sessionId === 'session-created' && event.detail?.workspaceId === 'ws-empty')?.detail,
    {
      workspaceId: 'ws-empty',
      permissionPreset: 'auto',
      model: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high' },
    },
  )
  const createCountBeforeInvalid = sessionCreateParams.length
  response = await jsonPost('/admin/api/remote/create', {
    instanceId: enrolled.instanceId,
    workspaceId: 'ws-empty',
    model: { provider: 'deepseek-account', model: '' },
  }, adminHeaders)
  assert.equal(response.status, 400)
  assert.equal((await response.json()).code, 'bad_request')
  assert.equal(sessionCreateParams.length, createCountBeforeInvalid)
  response = await jsonPost('/admin/api/remote/create', {
    instanceId: enrolled.instanceId,
    workspaceId: 'ws-empty',
    model: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 7 },
  }, adminHeaders)
  assert.equal(response.status, 400)
  assert.equal(sessionCreateParams.length, createCountBeforeInvalid)

  // The authenticated app shell also serves the session-creation page; signed
  // out visitors return to it through the shared passkey login flow.
  response = await api('/new?instance=test&workspace=ws-empty', { redirect: 'manual' })
  assert.equal(response.status, 302)
  assert.match(response.headers.get('location') ?? '', /^\/\?next=%2Fnew%3F/)
  response = await api('/new?instance=test&workspace=ws-empty', { headers: { cookie: adminCookie } })
  assert.equal(response.status, 200)
  assert.match(await response.text(), /id="sideSessions"/)

  // A dsh-relay instance that predates the create options is still accepted:
  // legacy catalog responses simply expose no advanced creation controls.
  const legacyCatalog = { workspaces: [], otherSessions: [] }
  assert.equal((await import('../src/hub.js')).normalizeRemoteCatalog(legacyCatalog).createOptions, null)
  // Older plugins without the catalog methods produce clear upgrade guidance instead of a raw unknown-method error.
  pluginTooOld = true
  response = await api(`/admin/api/remote/catalog?instanceId=${enrolled.instanceId}`, { headers: { cookie: adminCookie } })
  assert.equal(response.status, 409)
  let outdatedBody = await response.json()
  assert.equal(outdatedBody.code, 'plugin_outdated')
  assert.match(outdatedBody.message, /0\.3\.0/)
  assert.match(outdatedBody.message, /0\.6\.3/)
  response = await jsonPost('/admin/api/remote/create', { instanceId: enrolled.instanceId, workspaceId: 'ws-main' }, adminHeaders)
  assert.equal(response.status, 409)
  outdatedBody = await response.json()
  assert.equal(outdatedBody.code, 'plugin_outdated')
  pluginTooOld = false
  // The new session link exists before any notification; opening it attaches through the same plugin.
  response = await sessionApi(`/s/${createdRemote.token}/meta`)
  assert.equal(response.status, 200)

  const browser = connectRaw(`ws://127.0.0.1:${port}/s/${token}/ws`, { headers: { cookie: adminCookie } })
  t.after(() => { try { browser.ws.close() } catch {} })
  const welcome = await browser.next()
  assert.equal(welcome.type, 'welcome')
  assert.equal(welcome.displayMode, 'compact')
  let initial = await browser.next()
  while (initial.type === 'presence' || initial.type === 'pong') initial = await browser.next()
  assert.equal(initial.type, 'view')
  assert.equal(initial.view.pending[0].id, 'q1')
  assert.equal(initial.view.pending[1].review.translation.text, '删除构建目录')
  assert.equal(initial.view.pending[1].review.annotations.annotations[0].quote, 'rm -rf build/')
  assert.equal(initial.view.stats.session.steps, 12)
  assert.equal(initial.view.stats.usage.cacheReadTokens, 9000)
  assert.equal(initial.view.stats.breakdown.messageTokens, 24000)
  await waitFor(() => pluginCalls.some(call => call.method === 'session.attach'), 'session.attach')

  // The work-steps display level is global and persisted in the relay.
  response = await sessionPost(`/s/${token}/preferences`, { displayMode: 'verbose' })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).displayMode, 'verbose')
  assert.deepEqual(await browser.next(), { type: 'settings', settings: { displayMode: 'verbose' } })
  assert.equal((await adminGet('/admin/api/settings')).settings.transcript_view, 'verbose')
  response = await sessionPost(`/s/${token}/preferences`, { displayMode: 'nope' })
  assert.equal(response.status, 422)

  // Answer submission is scoped to the browser's link/session.
  const answerRequest = 'req-answer-1'
  browser.send({ type: 'answer', requestId: answerRequest, pendingId: 'q1', payload: { answers: [{ id: 'approach', selected: ['A'] }] } })
  const answerResult = await browser.next()
  assert.equal(answerResult.type, 'action_result')
  assert.equal(answerResult.requestId, answerRequest)
  assert.equal(answerResult.ok, true)
  const answerCall = pluginCalls.find(call => call.method === 'session.answer')
  assert.equal(answerCall.params.sessionId, 'session-demo')
  assert.equal(answerCall.params.pendingId, 'q1')

  const messageRequest = 'req-message-1'
  browser.send({ type: 'send', requestId: messageRequest, text: '继续', uploadIds: [] })
  const messageResult = await browser.next()
  assert.equal(messageResult.type, 'action_result')
  assert.equal(messageResult.ok, true)
  const messageCall = pluginCalls.find(call => call.method === 'session.message')
  assert.equal(messageCall.params.text, '继续')
  assert.equal(messageCall.params.mode, 'queue')
  // A browser retry with the same request id reuses the cached result and
  // never invokes the plugin a second time.
  browser.send({ type: 'send', requestId: 'req-message-1', text: '继续', uploadIds: [] })
  const duplicateSend = await browser.next()
  assert.equal(duplicateSend.type, 'action_result')
  assert.equal(duplicateSend.ok, true)
  assert.equal(pluginCalls.filter(call => call.method === 'session.message' && call.params.text === '继续').length, 1)

  // Busy-session delivery can explicitly steer, and a queued item can be
  // promoted in place; invalid modes never reach the plugin.
  browser.send({ type: 'send', requestId: 'req-message-steer', text: '强制插队', uploadIds: [], mode: 'steer' })
  const steerSendResult = await browser.next()
  assert.equal(steerSendResult.type, 'action_result')
  assert.equal(steerSendResult.ok, true)
  const steerSendCall = pluginCalls.filter(call => call.method === 'session.message').at(-1)
  assert.equal(steerSendCall.params.mode, 'steer')
  browser.send({ type: 'send', requestId: 'req-message-bad-mode', text: 'x', uploadIds: [], mode: 'interrupt' })
  const badModeResult = await browser.next()
  assert.equal(badModeResult.type, 'action_result')
  assert.equal(badModeResult.ok, false)
  assert.equal(badModeResult.error.code, 'bad_mode')
  browser.send({ type: 'queue.steer', requestId: 'req-queue-steer', itemId: 'inbox-queue-1' })
  const queueSteerResult = await browser.next()
  assert.equal(queueSteerResult.type, 'action_result')
  assert.equal(queueSteerResult.ok, true)
  const queueSteerCall = pluginCalls.find(call => call.method === 'session.queue.steer')
  assert.equal(queueSteerCall.params.sessionId, 'session-demo')
  assert.equal(queueSteerCall.params.itemId, 'inbox-queue-1')
  browser.send({ type: 'queue.steer', requestId: 'req-queue-steer', itemId: 'inbox-queue-1' })
  const duplicateQueueSteer = await browser.next()
  assert.equal(duplicateQueueSteer.ok, true)
  assert.equal(pluginCalls.filter(call => call.method === 'session.queue.steer').length, 1)
  browser.send({ type: 'permission', requestId: 'req-permission', preset: 'auto' })
  const permissionResult = await browser.next()
  assert.equal(permissionResult.type, 'action_result')
  assert.equal(permissionResult.ok, true)
  assert.deepEqual(permissionResult.result, { currentValue: 'auto' })
  const permissionCall = pluginCalls.find(call => call.method === 'session.permission')
  assert.equal(permissionCall.params.sessionId, 'session-demo')
  assert.equal(permissionCall.params.preset, 'auto')
  assert.ok(app.store.listAudit({ type: 'session.permission_changed', limit: 10 }).some(event =>
    event.sessionId === 'session-demo' && event.detail?.preset === 'auto'))
  browser.send({ type: 'permission', requestId: 'req-permission-empty', preset: '  ' })
  const emptyPermission = await browser.next()
  assert.equal(emptyPermission.type, 'action_result')
  assert.equal(emptyPermission.ok, false)
  assert.equal(emptyPermission.error.code, 'bad_request')
  assert.equal(pluginCalls.filter(call => call.method === 'session.permission').length, 1)

  // Upload via raw chunks and send with the returned backend upload ID.
  response = await sessionPost(`/s/${token}/uploads/init`, { name: 'note.txt', size: 5, kind: 'file', mediaType: 'text/plain' })
  assert.equal(response.status, 200)
  const uploadInit = await response.json()
  response = await sessionApi(`/s/${token}/uploads/${uploadInit.id}?offset=0`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from('hello') })
  assert.equal(response.status, 200)
  response = await sessionPost(`/s/${token}/uploads/${uploadInit.id}/finish`, {})
  assert.equal(response.status, 200)
  assert.equal((await response.json()).id, uploadInit.id)
  browser.send({ type: 'send', requestId: 'req-message-2', text: '', uploadIds: [uploadInit.id] })
  const attachmentSendResult = await browser.next()
  assert.equal(attachmentSendResult.type, 'action_result')
  assert.equal(attachmentSendResult.ok, true)
  const attachmentMessage = pluginCalls.filter(call => call.method === 'session.message').at(-1)
  assert.equal(attachmentMessage.params.attachments[0].receiptId, 'receipt-1')

  // Download is also scoped through the session link.
  response = await sessionApi(`/s/${token}/attachments/${encodeURIComponent('sha256:demo')}?kind=file`)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'hello')
  assert.match(response.headers.get('content-disposition') ?? '', /attachment/)

  // Live view notifications are broadcast to all browsers on the link.
  const browser2 = connectRaw(`ws://127.0.0.1:${port}/s/${token}/ws`, { headers: { cookie: adminCookie } })
  t.after(() => { try { browser2.ws.close() } catch {} })
  await browser2.next()
  let secondInitial = await browser2.next()
  while (secondInitial.type !== 'view') secondInitial = await browser2.next()
  attachedView = { ...attachedView, revision: 2, title: '新标题' }
  pluginWss.send(JSON.stringify({ type: 'notify', method: 'session.view', params: { sessionId: 'session-demo', view: attachedView } }))
  let live = await browser2.next()
  while (live.type !== 'view' || live.view.title !== '新标题') live = await browser2.next()
  assert.equal(live.type, 'view')
  assert.equal(live.view.title, '新标题')
  await waitFor(() => {
    const row = app.store.getSessionSnapshot(enrolled.instanceId, 'session-demo')
    if (!row) return false
    try { return JSON.parse(row.view_json).title === '新标题' } catch { return false }
  }, 'debounced session snapshot save')
  const storage = await adminGet('/admin/api/storage')
  assert.ok(storage.total.bytes > 0)
  assert.ok(storage.total.messages >= 1)
  const storageInstance = storage.instances.find(item => item.id === enrolled.instanceId)
  assert.ok(storageInstance.sessionCount >= 1)
  assert.equal(storageInstance.bytes, storageInstance.sessions.reduce((sum, item) => sum + item.bytes, 0))
  assert.ok(storageInstance.sessions.some(item => item.title === '新标题'))
  assert.equal((await api('/admin/api/storage')).status, 401)
  overview = await adminGet('/admin/api/overview')
  assert.ok(overview.counts.browserConnections >= 2)
  assert.ok(overview.counts.sessionsOnline >= 1)
  assert.ok(overview.activeRooms.length >= 1)
  assert.ok(overview.activeRooms.every(room => room.url === `${base}/s/${room.token}`))
  assert.equal(normalized.links.length, 1)

  // Reset invalidates the old token immediately, closes pages, and keeps the mapping.
  const firstCount = pluginCalls.filter(call => call.method === 'session.attach').length
  const rotated = await plugin.request('link.rotate', { sessionId: 'session-demo', title: '新标题' })
  assert.notEqual(rotated.token, token)
  assert.match(rotated.token, /^[0-9A-HJKMNP-TV-Z]{26}$/)
  assert.equal(rotated.generation, 2)
  await waitFor(() => browser.ws.readyState === WebSocket.CLOSED, 'old browser socket closed')
  response = await sessionApi(`/s/${token}/meta`)
  assert.equal(response.status, 410)
  response = await sessionApi(`/s/${rotated.token}/meta`)
  assert.equal(response.status, 200)
  assert.ok(firstCount >= 1)

  // Admin link reset/disable and session revocation endpoints.
  const reset = await adminPost('/admin/api/links/reset', { token: rotated.token })
  assert.match(reset.url, /\/s\//)
  assert.match(reset.link.token, /^[0-9A-HJKMNP-TV-Z]{26}$/)
  assert.notEqual(reset.url, rotated.url)
  const disabled = await adminPost('/admin/api/links/disable', { token: reset.link.token })
  assert.equal(disabled.ok, true)
  response = await sessionApi(`/s/${reset.link.token}/meta`)
  assert.equal(response.status, 410)
  response = await sessionApi(`/s/${reset.link.token}`)
  assert.equal(response.status, 410, 'disabled links keep the HTTP status but render inside the unified shell')
  const disabledShell = await response.text()
  assert.match(disabledShell, /id="sessionApp"/)
  assert.match(disabledShell, /id="lockOverlay"/)
  assert.match(disabledShell, /id="sideSessions"/)

  await adminPost('/admin/api/instances/rename', { id: enrolled.instanceId, label: 'Renamed workstation' })
  const instances = await adminGet('/admin/api/instances')
  assert.equal(instances.instances[0].label, 'Renamed workstation')
  await waitFor(() => pluginNotifies.some(message => message.method === 'instance.updated' && message.params?.label === 'Renamed workstation'),
    'instance rename notification')

  // Settings, password, admin sessions, and audit endpoints.
  const settings = await adminPost('/admin/api/settings', { public_url: base, enrollment_ttl_minutes: 20, upload_ttl_seconds: 120, transcript_view: 'compact' })
  assert.equal(settings.settings.enrollment_ttl_minutes, 20)
  assert.equal(settings.settings.transcript_view, 'compact')
  const sessions = await adminGet('/admin/api/sessions')
  assert.ok(sessions.sessions.length >= 2)
  await adminPost('/admin/api/sessions/revoke', { others: true })
  const afterRevoke = await adminGet('/admin/api/sessions')
  assert.equal(afterRevoke.sessions.length, 1)
  let audit = await adminGet('/admin/api/audit?search=link&limit=100')
  assert.ok(audit.events.length > 0)
  assert.ok(audit.events.some(event => event.type === 'link.rotated'))
  assert.ok(audit.events.every(event => typeof event.detail === 'object'))

  // The per-instance storage view and its scoped clearing actions cover all cache.
  const beforeClear = await adminGet('/admin/api/storage')
  assert.ok(beforeClear.total.bytes > 0)
  const cleared = await adminPost('/admin/api/storage/clear', { all: true })
  assert.ok(cleared.removed >= 1)
  const afterClear = await adminGet('/admin/api/storage')
  assert.equal(afterClear.total.bytes, 0)
  assert.equal(afterClear.total.sessions, 0)
  audit = await adminGet('/admin/api/audit?search=session_cache&limit=100')
  assert.ok(audit.events.some(event => event.type === 'session_cache.cleared'))
  audit = await adminGet('/admin/api/audit?type=admin.logged_in&limit=100')
  assert.ok(audit.events.length > 0)
  assert.ok(audit.events.every(event => typeof event.detail === 'object'))

  // Deleting from the instance page removes the instance, its used enrollment key,
  // its links and snapshots, and closes the live plugin and browser connections.
  const browser3 = connectRaw(`ws://127.0.0.1:${port}/s/${createdRemote.token}/ws`, { headers: { cookie: adminCookie } })
  t.after(() => { try { browser3.ws.close() } catch {} })
  const thirdWelcome = await browser3.next()
  assert.equal(thirdWelcome.type, 'welcome')
  let thirdInitial = await browser3.next()
  while (thirdInitial.type !== 'view') thirdInitial = await browser3.next()
  await waitFor(() => Boolean(app.store.getSessionSnapshot(enrolled.instanceId, 'session-created')), 'session snapshot before instance deletion')
  const pluginClosed = new Promise(resolve => pluginWss.once('close', (code, reason) => resolve({ code, reason: String(reason) })))
  const browser3Closed = new Promise(resolve => browser3.ws.once('close', (code, reason) => resolve({ code, reason: String(reason) })))
  response = await jsonPost('/admin/api/instances/delete', { id: enrolled.instanceId }, { cookie: adminCookie })
  assert.equal(response.status, 403, 'deleting an instance requires CSRF')
  await adminPost('/admin/api/instances/delete', { id: enrolled.instanceId })
  assert.deepEqual(await pluginClosed, { code: 4005, reason: 'deleted' })
  assert.deepEqual(await browser3Closed, { code: 4001, reason: 'instance_deleted' })
  assert.equal(app.store.getInstance(enrolled.instanceId), undefined)
  assert.equal(app.store.listEnrollmentKeys().some(key => key.id === createdKey.key.id), false)
  assert.equal(app.store.listLinks().some(link => link.instance_id === enrolled.instanceId), false)
  assert.equal(app.store.getSessionSnapshot(enrolled.instanceId, 'session-created'), undefined)
  overview = await adminGet('/admin/api/overview')
  assert.equal(overview.counts.instances, 0)
  const deletedAudit = await adminGet('/admin/api/audit?type=instance.deleted&limit=10')
  assert.ok(deletedAudit.events.some(event => event.instanceId === enrolled.instanceId))
  response = await jsonPost('/admin/api/instances/delete', { id: enrolled.instanceId }, adminHeaders)
  assert.equal(response.status, 404)
  response = await api(`/admin/api/remote/catalog?instanceId=${enrolled.instanceId}`, { headers: { cookie: adminCookie } })
  assert.equal(response.status, 404)
})

test('passkey registration follows the browser origin for local first-run setup', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'dsh-relay-origin-test-'))
  const app = createRelayServer({ dataDir })
  const { port } = await app.listen(0, 'localhost')
  const base = `http://localhost:${port}`
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const post = (path, body) => fetch(`${base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body),
  })
  let response = await post('/admin/api/setup/passkey/options', { code: app.store.getMeta('bootstrap_code') })
  assert.equal(response.status, 200)
  const options = await response.json()
  assert.equal(options.options.rp.id, 'localhost', 'default public_url must not force the production RP ID for local setup')
  const authenticator = new VirtualAuthenticator({ rpID: 'localhost', origin: base })
  response = await post('/admin/api/setup/passkey/verify', {
    flowId: options.flowId, response: await authenticator.create(options.options),
  })
  assert.equal(response.status, 200)
  assert.equal(app.store.countAdminPasskeys(), 1)
})

test('store preserves a renamed admin account across reopen and reset', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'dsh-relay-rename-test-'))
  try {
    const store = new Store(dataDir)
    store.addAdminPasskey({ id: 'renamed-credential', publicKey: 'public-key' })
    store.setAdminUsername('自定义管理员')
    store.close()
    const reopened = new Store(dataDir)
    try {
      assert.equal(reopened.getSetting('public_url'), 'https://dsh.ryohai.fun')
      assert.equal(reopened.getAdminAccount()?.username, '自定义管理员')
      assert.equal(reopened.getAccount('chofu'), undefined)
      assert.equal(reopened.listAccounts().length, 1)
      assert.ok(reopened.resetAdminForBootstrap())
      assert.equal(reopened.getAdminAccount()?.username, '自定义管理员')
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})
