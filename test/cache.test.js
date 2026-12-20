import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { createRelayServer } from '../src/server.js'
import { generateInstanceKeyPair, signInstanceChallenge } from '../src/crypto.js'
import { VirtualAuthenticator } from './webauthn.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(predicate, label = 'condition', timeout = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await predicate()) return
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
    send(value) { ws.send(JSON.stringify(value)) },
    next(timeout = 4000) {
      if (queue.length > 0) return Promise.resolve(queue.shift())
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.splice(listeners.indexOf(on), 1)
          reject(new Error('ws message timeout'))
        }, timeout)
        const on = (message) => {
          clearTimeout(timer)
          listeners.splice(listeners.indexOf(on), 1)
          resolve(message)
        }
        listeners.push(on)
      })
    },
    async until(type, timeout = 4000) {
      const until = Date.now() + timeout
      while (Date.now() < until) {
        const message = await this.next(Math.max(1, until - Date.now()))
        if (message.type === type) return message
      }
      throw new Error(`Timed out waiting for ws message ${type}`)
    },
  }
}

test('cached session snapshots serve fast views and offline history, and clear per scope', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'dsh-relay-cache-test-'))
  const app = createRelayServer({ dataDir })
  const { port } = await app.listen(0, '127.0.0.1')
  const base = `http://127.0.0.1:${port}`
  app.store.setSetting('public_url', base)
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const api = (path, options = {}) => fetch(`${base}${path}`, options)
  const jsonPost = (path, body, headers = {}) => api(path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  })
  const adminHeaders = (cookie, csrf) => ({ cookie, 'x-csrf-token': csrf })
  const adminGetJSON = async (path, cookie) => {
    const response = await api(path, { headers: { cookie } })
    assert.equal(response.status, 200, `${path} returned ${response.status}`)
    return response.json()
  }
  const adminPostJSON = async (path, body, cookie, csrf) => {
    const response = await jsonPost(path, body, adminHeaders(cookie, csrf))
    const data = await response.json()
    assert.equal(response.status, 200, `${path}: ${JSON.stringify(data)}`)
    return data
  }
  const cookiePair = (response) => String(response.headers.get('set-cookie') ?? '').split(';')[0]

  // First admin passkey bootstraps a normal admin session.
  const authenticator = new VirtualAuthenticator({ rpID: '127.0.0.1', origin: base })
  let response = await jsonPost('/admin/api/setup/passkey/options', { code: app.store.getMeta('bootstrap_code') })
  let payload = await response.json()
  response = await jsonPost('/admin/api/setup/passkey/verify', {
    flowId: payload.flowId, response: await authenticator.create(payload.options),
  })
  assert.equal(response.status, 200)
  const adminCookie = cookiePair(response)
  const setup = await response.json()
  const adminCsrf = setup.csrf

  const createdKey = await adminPostJSON('/admin/api/keys', { label: '缓存测试机', ttlMinutes: 15 }, adminCookie, adminCsrf)
  const keyPair = generateInstanceKeyPair()
  response = await jsonPost('/relay/_api/enroll', {
    code: createdKey.key.secret, publicKey: keyPair.publicKey, pluginVersion: '0.7.0',
  })
  const enrolled = await response.json()
  assert.equal(response.status, 200)

  const messages = Array.from({ length: 260 }, (_, index) => ({
    id: `m${index + 1}`, seq: index + 1, time: 1_000 + index, role: index % 2 === 0 ? 'user' : 'assistant',
    blocks: [{ type: 'text', text: `缓存消息 ${index + 1}` }],
  }))
  const viewFixture = {
    sessionId: 'cached-session', title: '缓存测试会话', revision: 1, running: false,
    streamingText: '', streamingReasoningText: '', messages,
    queue: [], todos: [], stats: {}, hasMore: false, oldestSeq: 1,
    pending: [{ id: 'stale-question', kind: 'question', questions: [{ id: 'q', question: '旧的待答' }] }],
  }

  const pluginCalls = []
  const plugin = new WebSocket(`ws://127.0.0.1:${port}/relay/_plugin/ws`)
  plugin.on('message', async (raw) => {
    const message = JSON.parse(raw.toString())
    if (message.type === 'challenge') {
      plugin.send(JSON.stringify({
        type: 'auth', instanceId: enrolled.instanceId,
        signature: signInstanceChallenge(keyPair.privateKey, `dsh-bark-relay:1:${message.challenge}`),
        pluginVersion: '0.7.0', dshVersion: 'test',
      }))
    } else if (message.type === 'request') {
      pluginCalls.push(message)
      let result
      if (message.method === 'session.attach') result = { view: viewFixture }
      else throw new Error(`unexpected ${message.method}`)
      plugin.send(JSON.stringify({ type: 'response', id: message.id, ok: true, result }))
    }
  })
  await new Promise((resolve, reject) => {
    plugin.once('open', resolve)
    plugin.once('error', reject)
  })
  await waitFor(() => app.hub.instanceOnline(enrolled.instanceId), 'plugin online')

  const opened = await adminPostJSON('/admin/api/remote/open', {
    instanceId: enrolled.instanceId, sessionId: 'cached-session', title: '缓存测试会话',
  }, adminCookie, adminCsrf)
  const token = opened.token

  let browser = connectRaw(`ws://127.0.0.1:${port}/relay/${token}/ws`, { headers: { cookie: adminCookie } })
  let welcome = await browser.next()
  assert.equal(welcome.type, 'welcome')
  assert.equal(welcome.online, true)
  const liveView = await browser.until('view')
  assert.equal(liveView.view.messages.length, 260)
  assert.equal(liveView.view.cached, undefined)
  await waitFor(() => app.store.getSessionSnapshot(enrolled.instanceId, 'cached-session'), 'snapshot saved')
  let row = app.store.getSessionSnapshot(enrolled.instanceId, 'cached-session')
  assert.equal(row.message_count, 260)
  assert.equal(row.reached_start, 1)
  browser.ws.close()

  // Losing the DSH connection must still leave the cached conversation readable.
  plugin.close()
  await waitFor(() => !app.hub.instanceOnline(enrolled.instanceId), 'plugin offline')

  browser = connectRaw(`ws://127.0.0.1:${port}/relay/${token}/ws`, { headers: { cookie: adminCookie } })
  welcome = await browser.next()
  assert.equal(welcome.type, 'welcome')
  assert.equal(welcome.online, false)
  const presence = await browser.until('presence')
  assert.equal(presence.online, false)
  const cachedView = await browser.until('view')
  assert.equal(cachedView.view.cached, true)
  assert.equal(cachedView.view.messages.length, 200)
  assert.equal(cachedView.view.messages[0].seq, 61)
  assert.equal(cachedView.view.oldestSeq, 61)
  assert.equal(cachedView.view.hasMore, true)
  assert.deepEqual(cachedView.view.pending, [], 'cached view must not expose stale pending requests')

  browser.send({ type: 'history.more', requestId: 'cached-history-1', beforeSeq: 61 })
  const history = await browser.until('history')
  assert.equal(history.requestId, 'cached-history-1')
  assert.equal(history.messages.length, 60)
  assert.equal(history.messages[0].seq, 1)
  assert.equal(history.oldestSeq, 1)
  assert.equal(history.hasMore, false)
  assert.ok(!pluginCalls.some(call => call.method === 'session.history'), 'cached history must not reach the offline instance')

  const storage = await adminGetJSON('/admin/api/storage', adminCookie)
  assert.ok(storage.total.bytes > 0)
  assert.equal(storage.total.sessions, 1)
  const instanceStorage = storage.instances.find(item => item.id === enrolled.instanceId)
  assert.equal(instanceStorage.sessionCount, 1)
  assert.equal(instanceStorage.sessions[0].sessionId, 'cached-session')
  assert.equal(instanceStorage.sessions[0].messageCount, 260)
  assert.ok(instanceStorage.sessions[0].bytes > 0)

  response = await jsonPost('/admin/api/storage/clear', {
    instanceId: enrolled.instanceId, sessionId: 'cached-session',
  }, adminHeaders(adminCookie, adminCsrf))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).removed, 1)
  assert.equal(app.store.getSessionSnapshot(enrolled.instanceId, 'cached-session'), undefined)
  assert.ok(app.store.getLinkByPair(enrolled.instanceId, 'cached-session'), 'clearing cache must keep the session link')

  // Once the cache is gone, an offline page has no synthetic view to show.
  const clearedBrowser = connectRaw(`ws://127.0.0.1:${port}/relay/${token}/ws`, { headers: { cookie: adminCookie } })
  await clearedBrowser.until('welcome')
  await clearedBrowser.until('presence')
  clearedBrowser.send({ type: 'ping' })
  const pong = await clearedBrowser.until('pong')
  assert.equal(pong.type, 'pong')
  clearedBrowser.ws.close()

  // Cached history still doesn't hide a missing instance: a live request must fail cleanly.
  browser.send({ type: 'history.more', requestId: 'offline-history-2', beforeSeq: 1 })
  const failed = await browser.until('action_result')
  assert.equal(failed.requestId, 'offline-history-2')
  assert.equal(failed.ok, false)
  assert.equal(failed.error.code, 'offline')
  browser.ws.close()
})
