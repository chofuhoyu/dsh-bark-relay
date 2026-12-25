/**
 * A relay-protocol DSH stand-in for the preview.
 *
 * It enrolls with a real preview enrollment key, signs the real WebSocket
 * challenge, and answers the RPC methods the relay server sends. Only this
 * process is fake; the server, authentication, SQLite cache and browser page
 * are the real relay implementation.
 */

import { WebSocket } from 'ws'
import { generateInstanceKeyPair, signInstanceChallenge } from '../src/crypto.js'

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))

const DEFAULT_CATALOG = {
  workspaces: [],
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
        id: 'deepseek-account',
        name: 'DeepSeek Account',
        models: [{
          id: 'deepseek-chat',
          name: 'DeepSeek Chat',
          badge: { text: '推荐', tone: 'info' },
          reasoning: {
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High' },
            ],
            defaultEffort: 'high',
          },
        }],
      }],
      failures: [],
    },
  },
}

export class FakeDsh {
  constructor({ origin, enrollmentCode, label = 'Preview DSH', pluginVersion = '0.8.0', dshVersion = 'preview' }) {
    this.origin = origin.replace(/\/+$/, '')
    this.enrollmentCode = enrollmentCode
    this.label = label
    this.pluginVersion = pluginVersion
    this.dshVersion = dshVersion
    this.instanceId = ''
    this.keyPair = generateInstanceKeyPair()
    this.view = undefined
    this.history = []
    this.catalog = clone(DEFAULT_CATALOG)
    this.handlers = new Map()
    this.pending = new Map()
    this.seq = 0
    this.ws = undefined
    this.ready = undefined
    this.readyPromise = undefined
    this.calls = []
    this.notifications = []
  }

  /** Register a preview-only override for one relay RPC method. */
  on(method, handler) {
    this.handlers.set(method, handler)
  }

  setView(view) {
    this.view = clone(view)
    return this.view
  }

  setCatalog(catalog) {
    this.catalog = clone(catalog)
    return this.catalog
  }

  /** Push the current session view to any attached relay pages. */
  pushView(sessionId = this.view?.sessionId) {
    if (!sessionId || !this.view) return
    this.notify('session.view', { sessionId, view: clone(this.view) })
  }

  async enroll() {
    const response = await fetch(`${this.origin}/relay/_api/enroll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: this.enrollmentCode,
        publicKey: this.keyPair.publicKey,
        label: this.label,
        pluginVersion: this.pluginVersion,
        dshVersion: this.dshVersion,
      }),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(`preview DSH could not enroll (${response.status}): ${body.message ?? body.code ?? 'unknown error'}`)
    }
    this.instanceId = body.instanceId
    return body
  }

  async connect() {
    if (!this.instanceId) await this.enroll()
    const ws = new WebSocket(`${this.origin.replace(/^http/, 'ws')}/relay/_plugin/ws`)
    this.ws = ws
    this.readyPromise = new Promise((resolveReady, rejectReady) => {
      let settled = false
      const fail = (error) => {
        if (settled) return
        settled = true
        rejectReady(error)
      }
      ws.on('error', fail)
      ws.on('close', (code, reason) => fail(new Error(`preview DSH connection closed before ready (${code} ${reason.toString()})`)))
      ws.on('message', async (raw) => {
        let message
        try { message = JSON.parse(raw.toString()) } catch { return }
        try {
          if (message.type === 'challenge') {
            const signature = signInstanceChallenge(this.keyPair.privateKey, `dsh-relay:1:${message.challenge}`)
            ws.send(JSON.stringify({
              type: 'auth',
              instanceId: this.instanceId,
              signature,
              pluginVersion: this.pluginVersion,
              dshVersion: this.dshVersion,
            }))
          } else if (message.type === 'ready') {
            this.ready = message
            if (!settled) {
              settled = true
              resolveReady(message)
            }
          } else if (message.type === 'request') {
            await this.handleRequest(message)
          } else if (message.type === 'response') {
            const pending = this.pending.get(message.id)
            if (!pending) return
            this.pending.delete(message.id)
            clearTimeout(pending.timer)
            if (message.ok) pending.resolve(message.result)
            else pending.reject(Object.assign(new Error(message.error?.message ?? 'request failed'), {
              code: message.error?.code ?? 'error',
            }))
          }
        } catch (error) {
          if (message.type === 'request') {
            this.respond(message.id, false, undefined, error)
          }
        }
      })
    })
    await this.readyPromise
    ws.on('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('preview DSH disconnected'))
      }
      this.pending.clear()
    })
    return this.ready
  }

  respond(id, ok, result, error) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    const payload = { type: 'response', id, ok }
    if (ok) payload.result = result
    else {
      payload.error = {
        code: typeof error?.code === 'string' ? error.code : 'error',
        message: error instanceof Error ? error.message : String(error ?? 'error'),
      }
    }
    this.ws.send(JSON.stringify(payload))
  }

  async handleRequest(message) {
    this.calls.push(message)
    const { id, method, params = {} } = message
    try {
      const handler = this.handlers.get(method)
      if (handler) {
        const result = await handler(params, this)
        this.respond(id, true, result)
        return
      }
      const result = await this.defaultHandler(method, params)
      this.respond(id, true, result)
    } catch (error) {
      this.respond(id, false, undefined, error)
    }
  }

  async defaultHandler(method, params) {
    switch (method) {
      case 'session.attach':
        return { view: clone(this.view) }
      case 'session.answer': {
        const id = String(params.pendingId ?? '')
        if (this.view?.pending) {
          this.view.pending = this.view.pending.filter(item => item.id !== id)
          this.pushView(this.view.sessionId)
        }
        return { ok: true, answer: params.payload }
      }
      case 'session.message':
        return { accepted: true }
      case 'session.queue.steer':
        return { ok: true }
      case 'session.review.annotations':
        return { view: { status: 'ok', annotations: [], targetLanguage: 'zh-CN' } }
      case 'session.review.note':
        return { ok: true }
      case 'session.review.delivery':
        return { state: 'delivered' }
      case 'session.history':
        return { messages: clone(this.history), hasMore: false }
      case 'upload.begin':
        return { ok: true }
      case 'upload.chunk':
        return { received: Array.isArray(params.data) ? params.data.length : 0 }
      case 'upload.finish':
        return {
          receiptId: 'preview-receipt-1',
          attachment: { attachmentId: 'sha256:preview', name: 'preview.txt', bytes: 7 },
          kind: 'file',
          name: 'preview.txt',
          mediaType: 'text/plain',
        }
      case 'attachment.open':
        return { streamId: 'preview-stream-1', totalBytes: 7, kind: 'file', mediaType: 'text/plain', name: 'preview.txt', chunkSize: 64 }
      case 'attachment.read':
        return { dataBase64: Buffer.from('preview').toString('base64'), nextOffset: 7, done: true }
      case 'catalog.list':
        return clone(this.catalog)
      case 'session.permission': {
        const preset = String(params.preset ?? '')
        const permission = this.view?.permission
        if (!permission || !Array.isArray(permission.options)
          || !permission.options.some(option => option.value === preset)) {
          throw Object.assign(new Error(`preview DSH has no permission preset ${preset}`), { code: 'bad_request' })
        }
        this.view = { ...this.view, permission: { ...permission, current: preset } }
        this.notify('session.view', { sessionId: this.view.sessionId, view: clone(this.view) })
        return { currentValue: preset, permission: clone(this.view.permission) }
      }
      case 'session.create': {
        const sessionId = 'session-preview-created'
        return { sessionId, title: '新建预览会话' }
      }
      default:
        throw Object.assign(new Error(`preview DSH does not implement ${method}`), { code: 'unknown_method' })
    }
  }

  request(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('preview DSH is not connected'))
    }
    const id = `preview-${++this.seq}`
    return new Promise((resolveRequest, rejectRequest) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectRequest(new Error(`preview DSH request timed out: ${method}`))
      }, 30_000)
      this.pending.set(id, { resolve: resolveRequest, reject: rejectRequest, timer })
      this.ws.send(JSON.stringify({ type: 'request', id, method, params }))
    })
  }

  notify(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.ws.send(JSON.stringify({ type: 'notify', method, params }))
  }

  async ensureLink(sessionId, title = '') {
    const link = await this.request('link.ensure', { sessionId, title })
    return link
  }

  async close() {
    const ws = this.ws
    this.ws = undefined
    if (!ws) return
    await new Promise((resolveClose) => {
      if (ws.readyState === WebSocket.CLOSED) { resolveClose(); return }
      ws.once('close', resolveClose)
      try { ws.close() } catch { resolveClose() }
      setTimeout(resolveClose, 1000)
    })
  }
}
