import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { createRelayServer } from '../src/server.js'
import {
  generateInstanceKeyPair, signInstanceChallenge, totpCode,
} from '../src/crypto.js'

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

  let res = await api('/healthz')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, service: 'dsh-bark-reminder-relay' })
  res = await api('/relay/assets/viewport.js')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-cache')
  assert.match(await res.text(), /computeViewportFrame/)
  res = await api('/relay/assets/session.js')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-cache')
  assert.match(await res.text(), /is-context/)

  res = await api('/admin/api/bootstrap-state')
  assert.equal((await res.json()).setupRequired, true)
  res = await jsonPost('/admin/api/setup', { code: 'WRONG-CODE', password: 'correct horse battery staple' })
  assert.equal(res.status, 403)

  const setupCode = app.store.getMeta('bootstrap_code')
  res = await jsonPost('/admin/api/setup', { code: setupCode, password: 'short' })
  assert.equal(res.status, 422)
  res = await jsonPost('/admin/api/setup', { code: setupCode, password: 'correct horse battery staple' })
  assert.equal(res.status, 200)
  const adminCookie = cookiePair(res)
  const setup = await res.json()
  assert.ok(setup.csrf)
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

  let me = await adminGet('/admin/api/me')
  assert.equal(me.authenticated, true)
  assert.equal(me.totpEnabled, false)
  await assert.rejects(() => fetch(`${base}/admin/api/keys`, { method: 'POST', headers: { cookie: adminCookie, 'content-type': 'application/json' }, body: '{}' }).then(r => { if (!r.ok) throw new Error('csrf'); return r }))

  // TOTP can be enabled then verified; recovery codes are returned once.
  let response = await jsonPost('/admin/api/totp/setup', {}, adminHeaders)
  assert.equal(response.status, 200)
  const totpSetup = await response.json()
  assert.ok(totpSetup.qr.startsWith('data:image/png;base64,'))
  response = await jsonPost('/admin/api/totp/enable', { code: '000000' }, adminHeaders)
  assert.equal(response.status, 422)
  response = await jsonPost('/admin/api/totp/enable', { code: totpCode(totpSetup.secret) }, adminHeaders)
  assert.equal(response.status, 200)
  const recovery = await response.json()
  assert.equal(recovery.recoveryCodes.length, 10)

  // A second login requires the second factor and uses a fresh session.
  res = await jsonPost('/admin/api/login', { password: 'correct horse battery staple' })
  assert.equal(res.status, 401)
  res = await jsonPost('/admin/api/login', { password: 'correct horse battery staple', totp: totpCode(totpSetup.secret, Date.now() + 30_000) })
  assert.equal(res.status, 200)
  const secondCookie = cookiePair(res)
  const second = await res.json()
  assert.notEqual(secondCookie, adminCookie)
  assert.ok(second.csrf)
  // The same TOTP counter cannot be replayed for a second login.
  res = await jsonPost('/admin/api/login', { password: 'correct horse battery staple', totp: totpCode(totpSetup.secret, Date.now() + 30_000) })
  assert.equal(res.status, 401)
  await adminPost('/admin/api/totp/disable', { password: 'correct horse battery staple', code: totpCode(totpSetup.secret) })

  const createdKey = await adminPost('/admin/api/keys', { label: 'Test workstation', ttlMinutes: 15 })
  assert.match(createdKey.key.secret, /^dshk_/)

  // Unauthenticated and replayed enrollment keys are rejected.
  const keyPair = generateInstanceKeyPair()
  response = await jsonPost('/relay/_api/enroll', { code: 'dshk_not-a-real-key', label: 'X', publicKey: keyPair.publicKey })
  assert.equal(response.status, 401)
  response = await jsonPost('/relay/_api/enroll', { code: createdKey.key.secret, label: 'ignored', publicKey: keyPair.publicKey, pluginVersion: '0.3.0' })
  assert.equal(response.status, 200)
  const enrolled = await response.json()
  assert.match(enrolled.instanceId, /^inst_/)
  assert.equal(enrolled.label, 'Test workstation', 'the enrollment key label names the instance')
  response = await jsonPost('/relay/_api/enroll', { code: createdKey.key.secret, label: 'Again', publicKey: keyPair.publicKey })
  assert.equal(response.status, 401)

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
    pending: [{ id: 'q1', kind: 'question', questions: [{ id: 'approach', question: '选择方法', options: [{ label: 'A' }, { label: 'B' }] }] }],
  }
  const pluginCalls = []
  let plugin
  const pluginWss = new WebSocket(`ws://127.0.0.1:${port}/relay/_plugin/ws`)
  const pluginQueue = []
  const pluginNotifies = []
  const pluginWaiters = new Map()
  let pluginSeq = 0
  pluginWss.on('message', async (raw) => {
    const message = JSON.parse(raw.toString())
    if (message.type === 'challenge') {
      const signature = signInstanceChallenge(keyPair.privateKey, `dsh-bark-relay:1:${message.challenge}`)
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
          case 'session.message': result = { accepted: true }; break
          case 'session.queue.steer': result = { ok: true }; break
          case 'upload.begin': result = { ok: true }; break
          case 'upload.chunk': result = { received: message.params.data.length }; break
          case 'upload.finish': result = { receiptId: 'receipt-1', attachment: { attachmentId: 'sha256:demo', name: 'note.txt', bytes: 5 }, kind: 'file', name: 'note.txt', mediaType: 'text/plain' }; break
          case 'session.history': result = { messages: [], hasMore: false }; break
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
  assert.match(link.url, new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/relay/[A-Za-z0-9_-]+$`))
  const token = link.token
  const normalized = await adminGet('/admin/api/links')

  const browser = connectRaw(`ws://127.0.0.1:${port}/relay/${token}/ws`)
  t.after(() => { try { browser.ws.close() } catch {} })
  const welcome = await browser.next()
  assert.equal(welcome.type, 'welcome')
  assert.equal(welcome.displayMode, 'compact')
  let initial = await browser.next()
  while (initial.type === 'presence' || initial.type === 'pong') initial = await browser.next()
  assert.equal(initial.type, 'view')
  assert.equal(initial.view.pending[0].id, 'q1')
  assert.equal(initial.view.stats.session.steps, 12)
  assert.equal(initial.view.stats.usage.cacheReadTokens, 9000)
  assert.equal(initial.view.stats.breakdown.messageTokens, 24000)
  await waitFor(() => pluginCalls.some(call => call.method === 'session.attach'), 'session.attach')

  // The work-steps display level is global and persisted in the relay.
  response = await jsonPost(`/relay/${token}/preferences`, { displayMode: 'verbose' })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).displayMode, 'verbose')
  assert.deepEqual(await browser.next(), { type: 'settings', settings: { displayMode: 'verbose' } })
  assert.equal((await adminGet('/admin/api/settings')).settings.transcript_view, 'verbose')
  response = await jsonPost(`/relay/${token}/preferences`, { displayMode: 'nope' })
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

  // Upload via raw chunks and send with the returned backend upload ID.
  response = await jsonPost(`/relay/${token}/uploads/init`, { name: 'note.txt', size: 5, kind: 'file', mediaType: 'text/plain' })
  assert.equal(response.status, 200)
  const uploadInit = await response.json()
  response = await api(`/relay/${token}/uploads/${uploadInit.id}?offset=0`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from('hello') })
  assert.equal(response.status, 200)
  response = await jsonPost(`/relay/${token}/uploads/${uploadInit.id}/finish`, {})
  assert.equal(response.status, 200)
  assert.equal((await response.json()).id, uploadInit.id)
  browser.send({ type: 'send', requestId: 'req-message-2', text: '', uploadIds: [uploadInit.id] })
  const attachmentSendResult = await browser.next()
  assert.equal(attachmentSendResult.type, 'action_result')
  assert.equal(attachmentSendResult.ok, true)
  const attachmentMessage = pluginCalls.filter(call => call.method === 'session.message').at(-1)
  assert.equal(attachmentMessage.params.attachments[0].receiptId, 'receipt-1')

  // Download is also scoped through the session link.
  response = await api(`/relay/${token}/attachments/${encodeURIComponent('sha256:demo')}?kind=file`)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'hello')
  assert.match(response.headers.get('content-disposition') ?? '', /attachment/)

  // Live view notifications are broadcast to all browsers on the link.
  const browser2 = connectRaw(`ws://127.0.0.1:${port}/relay/${token}/ws`)
  t.after(() => { try { browser2.ws.close() } catch {} })
  await browser2.next()
  let secondInitial = await browser2.next()
  while (secondInitial.type !== 'view') secondInitial = await browser2.next()
  attachedView = { ...attachedView, revision: 2, title: '新标题' }
  pluginWss.send(JSON.stringify({ type: 'notify', method: 'session.view', params: { sessionId: 'session-demo', view: attachedView } }))
  const live = await browser2.next()
  assert.equal(live.type, 'view')
  assert.equal(live.view.title, '新标题')
  overview = await adminGet('/admin/api/overview')
  assert.ok(overview.counts.browserConnections >= 2)
  assert.ok(overview.counts.sessionsOnline === 1)
  assert.equal(normalized.links.length, 1)

  // Reset invalidates the old token immediately, closes pages, and keeps the mapping.
  const firstCount = pluginCalls.filter(call => call.method === 'session.attach').length
  const rotated = await plugin.request('link.rotate', { sessionId: 'session-demo', title: '新标题' })
  assert.notEqual(rotated.token, token)
  assert.equal(rotated.generation, 2)
  await waitFor(() => browser.ws.readyState === WebSocket.CLOSED, 'old browser socket closed')
  response = await api(`/relay/${token}/meta`)
  assert.equal(response.status, 410)
  response = await api(`/relay/${rotated.token}/meta`)
  assert.equal(response.status, 200)
  assert.ok(firstCount >= 1)

  // Admin link reset/disable, instance status and session revocation endpoints.
  const reset = await adminPost('/admin/api/links/reset', { token: rotated.token })
  assert.match(reset.url, /\/relay\//)
  assert.notEqual(reset.url, rotated.url)
  const disabled = await adminPost('/admin/api/links/disable', { token: reset.link.token })
  assert.equal(disabled.ok, true)
  response = await api(`/relay/${reset.link.token}/meta`)
  assert.equal(response.status, 410)

  await adminPost('/admin/api/instances/rename', { id: enrolled.instanceId, label: 'Renamed workstation' })
  const instances = await adminGet('/admin/api/instances')
  assert.equal(instances.instances[0].label, 'Renamed workstation')
  await waitFor(() => pluginNotifies.some(message => message.method === 'instance.updated' && message.params?.label === 'Renamed workstation'),
    'instance rename notification')
  await adminPost('/admin/api/instances/status', { id: enrolled.instanceId, status: 'revoked' })
  await waitFor(() => pluginWss.readyState === WebSocket.CLOSED, 'revoked plugin socket closed')
  overview = await adminGet('/admin/api/overview')
  assert.equal(overview.counts.instancesOnline, 0)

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

  // A wrong current password fails and a valid change logs other sessions out.
  response = await jsonPost('/admin/api/password', { currentPassword: 'wrong', newPassword: 'another long password' }, adminHeaders)
  assert.equal(response.status, 401)
  response = await jsonPost('/admin/api/password', { currentPassword: 'correct horse battery staple', newPassword: 'another long password' }, adminHeaders)
  assert.equal(response.status, 200)
  res = await jsonPost('/admin/api/login', { password: 'another long password' })
  assert.equal(res.status, 200)
})
