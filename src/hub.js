import { WebSocket } from 'ws'
import { digest, randomToken, randomUUID, verifyInstanceChallenge } from './crypto.js'
import { cachedHistoryFromRow, cachedViewFromRow } from './session-cache.js'

const OPEN = WebSocket.OPEN
const PROTOCOL = 1
const UPSTREAM_TIMEOUT_MS = 30_000
export const DISPLAY_MODES = Object.freeze(['compact', 'standard', 'detailed', 'verbose'])

export function normalizeDisplayMode(value) {
  return DISPLAY_MODES.includes(value) ? value : 'compact'
}

function safeSend(ws, value) {
  if (ws.readyState !== OPEN) return false
  try {
    ws.send(JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

function cleanError(error) {
  if (!error) return { code: 'internal', message: 'Unknown error' }
  if (typeof error === 'string') return { code: 'error', message: error }
  return { code: error.code ?? 'error', message: error.message ?? String(error) }
}

function textField(value, max = 300) {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function normalizeRemoteSession(value) {
  if (!value || typeof value !== 'object') return null
  const sessionId = textField(value.sessionId, 200)
  if (!sessionId) return null
  return {
    sessionId,
    title: textField(value.title, 300),
    updatedAt: Number.isFinite(Number(value.updatedAt)) ? Number(value.updatedAt) : 0,
    running: value.running === true,
    blank: value.blank === true,
    agentAvailable: value.agentAvailable === true,
  }
}

function normalizeCreateOptions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const result = {}
  if (value.permission && typeof value.permission === 'object') {
    const options = []
    const seen = new Set()
    for (const raw of Array.isArray(value.permission.options) ? value.permission.options : []) {
      if (options.length >= 20) break
      const optionValue = textField(raw?.value ?? raw?.id, 80).trim()
      if (!optionValue || optionValue === 'custom' || seen.has(optionValue)) continue
      seen.add(optionValue)
      const name = textField(raw?.name, 120).trim() || optionValue
      const description = textField(raw?.description, 500).trim()
      options.push({ value: optionValue, name, ...(description ? { description } : {}) })
    }
    const rawDefault = textField(value.permission.defaultPreset, 80).trim()
    result.permission = {
      options,
      defaultPreset: options.some(item => item.value === rawDefault) ? rawDefault : (options[0]?.value ?? ''),
    }
  }
  if (value.models && typeof value.models === 'object') {
    const groups = []
    let modelCount = 0
    for (const rawGroup of Array.isArray(value.models.groups) ? value.models.groups : []) {
      if (groups.length >= 30 || modelCount >= 500) break
      const id = textField(rawGroup?.id, 160).trim()
      if (!id) continue
      const models = []
      for (const rawModel of Array.isArray(rawGroup.models) ? rawGroup.models : []) {
        if (models.length >= 200 || modelCount >= 500) break
        const modelId = textField(rawModel?.id, 200).trim()
        if (!modelId || models.some(item => item.id === modelId)) continue
        const model = { id: modelId, name: textField(rawModel?.name, 200).trim() || modelId }
        const description = textField(rawModel?.description, 500).trim()
        if (description) model.description = description
        if (rawModel?.badge && typeof rawModel.badge === 'object') {
          const badgeText = textField(rawModel.badge.text, 80).trim()
          if (badgeText) {
            model.badge = {
              text: badgeText,
              tone: ['neutral', 'info', 'success', 'warning'].includes(rawModel.badge.tone) ? rawModel.badge.tone : 'neutral',
            }
          }
        }
        if (rawModel?.reasoning && typeof rawModel.reasoning === 'object' && Array.isArray(rawModel.reasoning.efforts)) {
          const efforts = []
          const effortSeen = new Set()
          for (const rawEffort of rawModel.reasoning.efforts) {
            if (efforts.length >= 20) break
            const effortId = textField(rawEffort?.id, 80).trim()
            if (!effortId || effortSeen.has(effortId)) continue
            effortSeen.add(effortId)
            const effort = { id: effortId, name: textField(rawEffort?.name, 120).trim() || effortId }
            const effortDescription = textField(rawEffort?.description, 300).trim()
            if (effortDescription) effort.description = effortDescription
            efforts.push(effort)
          }
          if (efforts.length > 0) {
            const defaultEffort = textField(rawModel.reasoning.defaultEffort, 80).trim()
            model.reasoning = {
              efforts,
              ...(efforts.some(item => item.id === defaultEffort) ? { defaultEffort } : {}),
            }
          }
        }
        models.push(model)
        modelCount += 1
      }
      if (models.length > 0) groups.push({ id, name: textField(rawGroup.name, 160).trim() || id, models })
    }
    const failures = []
    for (const rawFailure of Array.isArray(value.models.failures) ? value.models.failures : []) {
      if (failures.length >= 20) break
      const id = textField(rawFailure?.id, 160).trim()
      if (!id) continue
      failures.push({
        id,
        name: textField(rawFailure?.name, 160).trim() || id,
        message: textField(rawFailure?.message, 500).trim(),
      })
    }
    const rawDefault = value.models.default
    let defaultSelection = null
    if (rawDefault && typeof rawDefault === 'object') {
      const provider = textField(rawDefault.provider, 160).trim()
      const model = textField(rawDefault.model, 200).trim()
      const reasoningEffort = textField(rawDefault.reasoningEffort, 80).trim()
      if (provider && model) {
        defaultSelection = { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
      }
    }
    result.models = { ...(defaultSelection ? { default: defaultSelection } : {}), groups, failures }
  }
  return Object.keys(result).length > 0 ? result : {}
}

export function normalizeRemoteCatalog(value) {
  const workspaces = []
  for (const workspace of Array.isArray(value?.workspaces) ? value.workspaces : []) {
    if (workspaces.length >= 200) break
    if (!workspace || typeof workspace !== 'object') continue
    const id = textField(workspace.id, 200)
    if (!id) continue
    const sessions = []
    for (const session of Array.isArray(workspace.sessions) ? workspace.sessions : []) {
      if (sessions.length >= 300) break
      const normalized = normalizeRemoteSession(session)
      if (normalized) sessions.push(normalized)
    }
    workspaces.push({
      id,
      title: textField(workspace.title, 300) || textField(workspace.path, 300),
      path: textField(workspace.path, 2000),
      sessions,
    })
  }
  const otherSessions = []
  for (const session of Array.isArray(value?.otherSessions) ? value.otherSessions : []) {
    if (otherSessions.length >= 200) break
    const normalized = normalizeRemoteSession(session)
    if (normalized) otherSessions.push(normalized)
  }
  return {
    workspaces,
    otherSessions,
    createOptions: normalizeCreateOptions(value?.createOptions),
  }
}

function normalizeRemoteModelSelection(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('模型选择格式不正确'), { code: 'bad_request' })
  }
  const provider = textField(value.provider, 160).trim()
  const model = textField(value.model, 200).trim()
  if (!provider || !model) throw Object.assign(new Error('请选择完整的模型'), { code: 'bad_request' })
  if (value.reasoningEffort !== undefined && value.reasoningEffort !== null && typeof value.reasoningEffort !== 'string') {
    throw Object.assign(new Error('推理强度格式不正确'), { code: 'bad_request' })
  }
  const reasoningEffort = textField(value.reasoningEffort, 80).trim()
  return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
}

/**
 * Live relay state. DSH instances own outbound WebSockets, browsers attach to
 * sessions through bearer links, and HTTP operations are translated into RPC
 * requests over the authenticated plugin socket. Durable state remains in Store.
 */
export class RelayHub {
  constructor({ store, protocolVersion = 1, getAdminOverview = () => ({}) }) {
    this.store = store
    this.protocolVersion = protocolVersion
    this.getAdminOverview = getAdminOverview
    this.instances = new Map()
    this.rooms = new Map()
    this.adminClients = new Set()
    this.uploads = new Map()
    this.browserResults = new Map()
    this.reviewCards = new Map()
    this._adminTimer = null
    this._roomPrepare = new Map()
    this.snapshotTimers = new Map()
  }

  snapshotKey(instanceId, sessionId) {
    return `${instanceId}\u0000${sessionId}`
  }

  scheduleSnapshotSave(instanceId, sessionId, view) {
    if (!view) return
    const key = this.snapshotKey(instanceId, sessionId)
    const pending = this.snapshotTimers.get(key)
    if (pending) clearTimeout(pending.timer)
    const timer = setTimeout(() => {
      this.snapshotTimers.delete(key)
      try { this.store.saveSessionView(instanceId, sessionId, view) } catch {}
    }, 250)
    timer.unref?.()
    this.snapshotTimers.set(key, { timer, view, instanceId, sessionId })
  }

  saveSnapshotNow(instanceId, sessionId, view) {
    if (!view) return
    const key = this.snapshotKey(instanceId, sessionId)
    const pending = this.snapshotTimers.get(key)
    if (pending) { clearTimeout(pending.timer); this.snapshotTimers.delete(key) }
    try { this.store.saveSessionView(instanceId, sessionId, view) } catch {}
  }

  flushSnapshots(instanceId = null) {
    for (const [key, pending] of [...this.snapshotTimers.entries()]) {
      if (instanceId !== null && pending.instanceId !== instanceId) continue
      clearTimeout(pending.timer)
      this.snapshotTimers.delete(key)
      if (this.store && this.store.db) {
        try { this.store.saveSessionView(pending.instanceId, pending.sessionId, pending.view) } catch {}
      }
    }
  }

  publicBase() {
    return (this.store.getSetting('public_url') || 'https://bark.ryohai.fun').replace(/\/+$/, '')
  }

  linkUrl(token) {
    return `${this.publicBase()}/relay/${token}`
  }

  instanceOnline(instanceId) {
    return this.instances.get(instanceId)?.ws?.readyState === OPEN
  }

  snapshotRuntime() {
    const activeRooms = []
    for (const [token, clients] of this.rooms.entries()) {
      const link = this.store.getLinkByToken(token)
      if (!link) continue
      activeRooms.push({
        token, instanceId: link.instance_id, sessionId: link.session_id,
        browserClients: clients.size, title: link.title,
      })
    }
    return {
      onlineInstances: [...this.instances.values()].filter(entry => entry.ws.readyState === OPEN).map(entry => entry.instanceId),
      browserConnections: [...this.rooms.values()].reduce((sum, set) => sum + set.size, 0),
      activeRooms,
      browserRooms: [...this.rooms.entries()].map(([token, set]) => ({ token, clients: set.size })),
      uploads: [...this.uploads.values()].map(item => ({
        id: item.id, name: item.name, bytes: item.bytes, received: item.received, status: item.status,
        instanceId: item.instanceId, sessionId: item.sessionId, token: item.token,
      })),
    }
  }

  adminOverview() {
    return this.getAdminOverview(this)
  }

  broadcastAdmin() {
    if (this._adminTimer) return
    this._adminTimer = setTimeout(() => {
      this._adminTimer = null
      for (const ws of [...this.adminClients]) {
        if (!ws.adminSessionHash || !this.store.isAdminSessionActive(ws.adminSessionHash)) {
          this.adminClients.delete(ws)
          try { ws.close(4001, 'admin session expired') } catch {}
        }
      }
      let data
      try { data = this.adminOverview() } catch { return }
      for (const ws of this.adminClients) safeSend(ws, { type: 'overview', data })
    }, 80)
    this._adminTimer.unref?.()
  }

  attachAdmin(ws, adminSession) {
    this.adminClients.add(ws)
    ws.adminSessionHash = adminSession.token_hash
    ws.on('close', () => this.adminClients.delete(ws))
    ws.on('error', () => this.adminClients.delete(ws))
    ws.on('message', (raw) => {
      try {
        const message = JSON.parse(raw.toString())
        if (message.type === 'ping') safeSend(ws, { type: 'pong', at: Date.now() })
        if (message.type === 'refresh') safeSend(ws, { type: 'overview', data: this.adminOverview() })
      } catch {}
    })
    safeSend(ws, { type: 'overview', data: this.adminOverview(), admin: { csrf: adminSession.csrf } })
  }

  getInstanceConnection(instanceId) {
    return this.instances.get(instanceId)
  }

  async remoteCatalog(instanceId) {
    const instance = this.store.getInstance(instanceId)
    if (!instance) throw Object.assign(new Error('实例不存在'), { code: 'not_found' })
    if (!this.instanceOnline(instanceId)) throw Object.assign(new Error('DSH 实例当前离线'), { code: 'offline' })
    let raw
    try {
      raw = await this.sendRequest(instanceId, 'catalog.list', {}, { timeoutMs: 30_000 })
    } catch (error) {
      if (error?.code === 'unknown_method') throw this.outdatedPluginError(instance)
      throw error
    }
    return { instanceId, label: instance.label, ...normalizeRemoteCatalog(raw) }
  }

  outdatedPluginError(instance) {
    const version = instance.plugin_version ? `当前 ${instance.plugin_version}，` : ''
    return Object.assign(new Error(
      `DSH 实例「${instance.label}」的 dsh-bark 插件不支持这个操作（${version}需要 0.6.3 或更高版本）。请在 DSH 中更新 dsh-bark 插件后重试。`,
    ), { code: 'plugin_outdated' })
  }

  async remoteSessionLink(instanceId, sessionId, title = '') {
    const instance = this.store.getInstance(instanceId)
    if (!instance) throw Object.assign(new Error('实例不存在'), { code: 'not_found' })
    const sid = String(sessionId ?? '')
    if (!sid) throw Object.assign(new Error('缺少会话 ID'), { code: 'bad_request' })
    const link = this.store.ensureLink(instanceId, sid, textField(title, 300))
    if (link.disabled_at !== null) {
      throw Object.assign(new Error('这个会话的链接已被停用；请先在会话链接中重置它'), { code: 'link_disabled' })
    }
    const payload = this.linkPayload(link)
    this.notifyInstance(instanceId, 'link.changed', {
      sessionId: sid, url: payload.url, token: payload.token, generation: payload.generation, disabled: false,
    })
    this.broadcastAdmin()
    return payload
  }

  async createRemoteSession(instanceId, workspaceId, options = {}) {
    const instance = this.store.getInstance(instanceId)
    if (!instance) throw Object.assign(new Error('实例不存在'), { code: 'not_found' })
    if (!workspaceId) throw Object.assign(new Error('请选择工作区'), { code: 'bad_request' })
    if (!this.instanceOnline(instanceId)) throw Object.assign(new Error('DSH 实例当前离线'), { code: 'offline' })
    const createOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
    const permissionPreset = textField(createOptions.permissionPreset, 80).trim()
    const model = normalizeRemoteModelSelection(createOptions.model)
    const request = {
      workspaceId,
      ...(permissionPreset ? { permissionPreset } : {}),
      ...(model ? { model } : {}),
    }
    let created
    try {
      created = await this.sendRequest(instanceId, 'session.create', request, { timeoutMs: 60_000 })
    } catch (error) {
      if (error?.code === 'unknown_method') throw this.outdatedPluginError(instance)
      throw error
    }
    const sessionId = String(created?.sessionId ?? '')
    if (!sessionId) throw Object.assign(new Error('DSH 没有返回新会话的 ID'), { code: 'bad_response' })
    this.store.audit('session.created', {
      actor: 'admin', instanceId, sessionId,
      detail: {
        workspaceId,
        ...(permissionPreset ? { permissionPreset } : {}),
        ...(model ? { model } : {}),
      },
    })
    const link = await this.remoteSessionLink(instanceId, sessionId, created?.title ?? '')
    return { sessionId, title: created?.title ?? '', ...link }
  }

  notifyInstance(instanceId, method, params) {
    const entry = this.instances.get(instanceId)
    if (entry?.ws?.readyState === OPEN) safeSend(entry.ws, { type: 'notify', method, params })
  }

  displayMode() {
    return normalizeDisplayMode(this.store.getSetting('transcript_view'))
  }

  broadcastSettings() {
    const settings = { displayMode: this.displayMode() }
    for (const clients of this.rooms.values()) {
      for (const client of clients) safeSend(client, { type: 'settings', settings })
    }
  }

  abortUploadsForToken(token) {
    for (const [id, upload] of [...this.uploads.entries()]) {
      if (upload.token !== token) continue
      clearTimeout(upload.timer)
      this.uploads.delete(id)
      if (upload.status === 'uploading' || upload.status === 'finishing') {
        this.sendRequest(upload.instanceId, 'upload.cancel', { sessionId: upload.sessionId, uploadId: id }).catch(() => {})
      }
    }
    for (const key of [...this.browserResults.keys()]) {
      if (key.startsWith(`${token}:`)) this.browserResults.delete(key)
    }
  }

  async sendRequest(instanceId, method, params, { timeoutMs = UPSTREAM_TIMEOUT_MS } = {}) {
    const entry = this.instances.get(instanceId)
    if (!entry || entry.ws.readyState !== OPEN) {
      const error = new Error('DSH instance is offline')
      error.code = 'offline'
      throw error
    }
    if (entry.ws === undefined || entry.ws.readyState !== OPEN) {
      const error = new Error('DSH instance is offline')
      error.code = 'offline'
      throw error
    }
    if (!entry.pending) entry.pending = new Map()
    const id = randomToken(9)
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.pending.delete(id)
        const error = new Error(`${method} timed out`)
        error.code = 'timeout'
        reject(error)
      }, timeoutMs)
      timer.unref?.()
      entry.pending.set(id, { resolve, reject, timer, method })
      const sent = safeSend(entry.ws, { type: 'request', id, method, params })
      if (!sent) {
        clearTimeout(timer)
        entry.pending.delete(id)
        const error = new Error('DSH instance is offline')
        error.code = 'offline'
        reject(error)
      }
    })
  }

  handlePluginConnection(ws, request) {
    const ip = request.headers['x-forwarded-for']?.split(',')[0]?.trim() || request.socket.remoteAddress || ''
    ws.isAlive = true
    const state = {
      stage: 'challenge', instanceId: null, challenge: randomToken(24),
      nonce: randomToken(8), ip, connectedAt: Date.now(), pending: new Map(), plugins: null,
    }
    state.ws = ws
    ws.on('pong', () => { ws.isAlive = true })
    ws.on('error', () => {})
    const timeout = setTimeout(() => { if (state.stage !== 'ready') ws.close(4008, 'auth timeout') }, 10_000)
    timeout.unref?.()
    ws.on('close', () => { clearTimeout(timeout); this.dropPluginConnection(ws, state) })
    ws.on('message', (raw) => {
      let message
      try { message = JSON.parse(raw.toString()) } catch { return }
      if (state.stage === 'challenge') {
        if (message.type !== 'auth' || typeof message.instanceId !== 'string' || typeof message.signature !== 'string') {
          ws.close(4002, 'authentication required')
          return
        }
        const instance = this.store.getInstance(message.instanceId)
        const challengePayload = `dsh-bark-relay:${this.protocolVersion}:${state.challenge}`
        if (!instance || instance.status !== 'active'
          || !verifyInstanceChallenge(instance.public_key, challengePayload, message.signature)) {
          this.store.audit('instance.auth_failed', { actor: 'instance', instanceId: message.instanceId, detail: { ip: state.ip } })
          ws.close(4003, 'unauthorized')
          return
        }
        clearTimeout(timeout)
        state.stage = 'ready'
        state.instanceId = instance.id
        state.challenge = null
        state.pluginVersion = String(message.pluginVersion ?? '').slice(0, 80)
        state.dshVersion = String(message.dshVersion ?? '').slice(0, 80)
        const previous = this.instances.get(instance.id)
        if (previous && previous.ws !== ws) {
          try { previous.ws.close(4004, 'replaced') } catch {}
        }
        this.instances.set(instance.id, state)
        this.store.markInstanceSeen(instance.id, {
          ip: state.ip, pluginVersion: state.pluginVersion, dshVersion: state.dshVersion,
        })
        this.store.audit('instance.connected', { actor: 'instance', instanceId: instance.id, detail: { ip: state.ip } })
        safeSend(ws, { type: 'ready', instanceId: instance.id, label: instance.label, protocol: this.protocolVersion, serverTime: Date.now() })
        this.onInstanceConnected(instance.id).catch(() => {})
        this.broadcastAdmin()
        return
      }
      if (state.stage !== 'ready') return
      if (message.type === 'response') {
        const pending = state.pending.get(message.id)
        if (!pending) return
        state.pending.delete(message.id)
        clearTimeout(pending.timer)
        if (message.ok) pending.resolve(message.result)
        else {
          const error = new Error(message.error?.message ?? 'Plugin request failed')
          error.code = message.error?.code ?? 'plugin_error'
          pending.reject(error)
        }
        return
      }
      if (message.type === 'request') {
        this.handlePluginRequest(state, ws, message).catch((error) => {
          safeSend(ws, { type: 'response', id: message.id, ok: false, error: cleanError(error) })
        })
        return
      }
      if (message.type === 'notify') {
        this.handlePluginNotify(state, message.method, message.params ?? {}).catch(() => {})
      }
    })
    safeSend(ws, { type: 'challenge', protocol: this.protocolVersion, challenge: state.challenge })
  }

  async onInstanceConnected(instanceId) {
    // Resume rooms that already have browsers waiting when a DSH instance reconnects.
    const tokens = new Set()
    for (const [token, clients] of this.rooms.entries()) {
      if (clients.size === 0) continue
      const link = this.store.getLinkByToken(token)
      if (link && link.instance_id === instanceId && link.disabled_at === null) tokens.add(token)
    }
    for (const token of tokens) this.prepareRoom(token).catch(() => {})
  }

  dropPluginConnection(ws, state) {
    if (state.stage !== 'ready' || !state.instanceId) return
    const current = this.instances.get(state.instanceId)
    if (current?.ws !== ws) return
    this.flushSnapshots(state.instanceId)
    this.instances.delete(state.instanceId)
    this.reviewCards.delete(state.instanceId)
    for (const pending of state.pending.values()) {
      clearTimeout(pending.timer)
      const error = new Error('DSH instance disconnected')
      error.code = 'offline'
      pending.reject(error)
    }
    state.pending.clear()
    for (const [id, upload] of this.uploads.entries()) {
      if (upload.instanceId === state.instanceId) {
        clearTimeout(upload.timer)
        this.uploads.delete(id)
      }
    }
    this.store.audit('instance.disconnected', { actor: 'instance', instanceId: state.instanceId })
    for (const [token, clients] of this.rooms.entries()) {
      const link = this.store.getLinkByToken(token)
      if (!link || link.instance_id !== state.instanceId) continue
      for (const client of clients) safeSend(client, { type: 'presence', online: false })
    }
    this.broadcastAdmin()
  }

  async handlePluginRequest(state, ws, message) {
    const { id, method, params = {} } = message
    try {
      let result
      if (method === 'link.ensure') {
        const sessionId = String(params.sessionId ?? '')
        if (!sessionId) throw Object.assign(new Error('sessionId is required'), { code: 'bad_request' })
        const link = this.store.ensureLink(state.instanceId, sessionId, String(params.title ?? '').slice(0, 300))
        if (link.disabled_at !== null) throw Object.assign(new Error('This session link has been disabled'), { code: 'link_disabled' })
        result = this.linkPayload(link)
      } else if (method === 'link.rotate') {
        const sessionId = String(params.sessionId ?? '')
        if (!sessionId) throw Object.assign(new Error('sessionId is required'), { code: 'bad_request' })
        this.assertInstanceOwnsSession(state.instanceId, sessionId)
        const { previousToken, link } = this.store.rotateLink(state.instanceId, sessionId, String(params.title ?? '').slice(0, 300), 'plugin')
        if (previousToken) this.closeRoom(previousToken, 4001, 'link_rotated')
        result = { ...this.linkPayload(link), previousRevoked: Boolean(previousToken) }
        this.broadcastAdmin()
      } else if (method === 'instance.unpairSelf') {
        const links = this.store.listLinks().filter(link => link.instance_id === state.instanceId && link.disabled_at === null)
        this.store.setInstanceStatus(state.instanceId, 'revoked')
        this.reviewCards.delete(state.instanceId)
        for (const link of links) this.closeRoom(link.token, 4001, 'instance_revoked')
        result = { ok: true }
        await this.respond(ws, id, true, result)
        ws.close(4005, 'unpaired')
        return
      } else if (method === 'review.card.put') {
        const source = typeof params.source === 'string' ? params.source : ''
        if (source === '' || source.length > 2_000_000) {
          throw Object.assign(new Error('Review card source is missing or too large'), { code: 'bad_request' })
        }
        const hash = digest(source)
        if (typeof params.hash === 'string' && params.hash !== '' && params.hash !== hash) {
          throw Object.assign(new Error('Review card hash does not match its source'), { code: 'bad_request' })
        }
        this.reviewCards.set(state.instanceId, { source, hash, updatedAt: Date.now() })
        result = { ok: true, hash }
      } else {
        throw Object.assign(new Error(`Unknown plugin method: ${method}`), { code: 'unknown_method' })
      }
      await this.respond(ws, id, true, result)
    } catch (error) {
      await this.respond(ws, id, false, undefined, cleanError(error))
    }
  }

  respond(ws, id, ok, result, error) {
    safeSend(ws, { type: 'response', id, ok, ...(ok ? { result } : { error }) })
  }

  /** Installed auto-review-feedback client bundle for one instance, if any. */
  getReviewCard(instanceId) {
    return this.reviewCards.get(instanceId)
  }

  assertInstanceOwnsSession(instanceId, sessionId) {
    const existing = this.store.getLinkByPair(instanceId, sessionId)
    if (!existing) {
      // A reset through the panel is also allowed before the first link was issued.
      return
    }
    if (existing.instance_id !== instanceId) throw Object.assign(new Error('Session belongs to another instance'), { code: 'forbidden' })
  }

  linkPayload(link) {
    return {
      url: this.linkUrl(link.token), token: link.token, sessionId: link.session_id,
      instanceId: link.instance_id, generation: link.generation, title: link.title,
    }
  }

  async handlePluginNotify(state, method, params) {
    if (method === 'session.view' || method === 'session.streaming' || method === 'session.history_error') {
      const sessionId = String(params.sessionId ?? '')
      if (!sessionId) return
      if (method === 'session.view' && params.view) {
        this.scheduleSnapshotSave(state.instanceId, sessionId, params.view)
      }
      const link = this.store.getLinkByPair(state.instanceId, sessionId)
      if (!link || link.disabled_at !== null) return
      const clients = this.rooms.get(link.token)
      if (!clients || clients.size === 0) {
        if (method === 'session.view' && params.view?.title) {
          this.store.markLinkAccess(link.token, String(params.view.title), Date.now())
        }
        return
      }
      if (method === 'session.view') {
        if (params.view?.title) this.store.markLinkAccess(link.token, String(params.view.title), Date.now())
        for (const client of clients) safeSend(client, { type: 'view', view: params.view })
      } else if (method === 'session.streaming') {
        for (const client of clients) safeSend(client, { type: 'streaming', streaming: params.streaming ?? null })
      } else {
        for (const client of clients) safeSend(client, { type: 'error', code: 'history_error', message: params.message ?? 'History error' })
      }
    }
  }

  attachBrowser(ws, token, request) {
    const link = this.store.getLinkByToken(token)
    let clients = this.rooms.get(token)
    if (!clients) {
      clients = new Set()
      this.rooms.set(token, clients)
    }
    clients.add(ws)
    ws.isAlive = true
    ws.on('pong', () => { ws.isAlive = true })
    ws.on('error', () => {})
    ws.on('close', () => {
      clients.delete(ws)
      if (clients.size === 0) this.rooms.delete(token)
      this.broadcastAdmin()
    })
    const online = this.instanceOnline(link.instance_id)
    const instance = this.store.getInstance(link.instance_id)
    safeSend(ws, {
      type: 'welcome', protocol: this.protocolVersion, sessionId: link.session_id,
      title: link.title, online, generation: link.generation, displayMode: this.displayMode(),
      instanceId: link.instance_id, instanceLabel: instance?.label ?? '',
    })
    if (!online) {
      safeSend(ws, { type: 'presence', online: false })
    } else {
      this.prepareRoom(token).catch(error => safeSend(ws, { type: 'error', code: error.code ?? 'attach_failed', message: error.message }))
    }
    const snapshot = this.store.getSessionSnapshot(link.instance_id, link.session_id)
    const cached = cachedViewFromRow(snapshot)
    if (cached) safeSend(ws, { type: 'view', view: cached })
    ws.on('message', (raw) => {
      this.handleBrowserMessage(ws, token, raw).catch((error) => {
        safeSend(ws, { type: 'error', code: error.code ?? 'error', message: error.message })
      })
    })
    this.store.audit('session_page.opened', { actor: 'link', instanceId: link.instance_id, sessionId: link.session_id, detail: { ip: request.headers['x-forwarded-for']?.split(',')[0]?.trim() || request.socket.remoteAddress || '' } })
    this.broadcastAdmin()
  }

  async prepareRoom(token) {
    const link = this.store.getLinkByToken(token)
    if (!link || link.disabled_at !== null) return
    const already = this._roomPrepare.get(token)
    if (already) return already
    const task = (async () => {
      const result = await this.sendRequest(link.instance_id, 'session.attach', { sessionId: link.session_id })
      const view = result?.view
      if (view) {
        if (view.title) this.store.markLinkAccess(token, String(view.title), Date.now())
        this.saveSnapshotNow(link.instance_id, link.session_id, view)
        for (const client of this.rooms.get(token) ?? []) {
          safeSend(client, { type: 'presence', online: true })
          safeSend(client, { type: 'view', view })
        }
      }
    })().finally(() => this._roomPrepare.delete(token))
    this._roomPrepare.set(token, task)
    return task
  }

  browserAction(token, kind, requestId, work) {
    const key = `${token}:${kind}:${requestId}`
    const existing = this.browserResults.get(key)
    if (existing) return existing.promise
    const entry = { at: Date.now(), promise: undefined }
    entry.promise = (async () => {
      try { return { ok: true, result: await work() } }
      catch (error) { return { ok: false, error: cleanError(error) } }
    })()
    this.browserResults.set(key, entry)
    entry.promise.then(() => {
      entry.at = Date.now()
      const timer = setTimeout(() => {
        if (this.browserResults.get(key) === entry) this.browserResults.delete(key)
      }, 10 * 60_000)
      timer.unref?.()
    })
    return entry.promise
  }

  async handleBrowserMessage(ws, token, raw) {
    let message
    try { message = JSON.parse(raw.toString()) } catch { return }
    if (message.type === 'ping') { safeSend(ws, { type: 'pong', at: Date.now() }); return }
    const link = this.store.getLinkByToken(token)
    if (!link || link.disabled_at !== null) { ws.close(4001, 'revoked'); return }
    const browserRequestId = typeof message.requestId === 'string' && message.requestId.length <= 160 && message.requestId !== ''
      ? message.requestId : randomUUID()
    if (message.type === 'history.more') {
      try {
        const cached = cachedHistoryFromRow(
          this.store.getSessionSnapshot(link.instance_id, link.session_id),
          Number(message.beforeSeq) || undefined,
          60,
        )
        if (cached) {
          safeSend(ws, { type: 'history', requestId: browserRequestId, ...cached })
          return
        }
        const page = await this.sendRequest(link.instance_id, 'session.history', {
          sessionId: link.session_id, beforeSeq: Number(message.beforeSeq) || undefined, limit: 60,
        })
        this.store.saveSessionHistory(link.instance_id, link.session_id, page)
        safeSend(ws, { type: 'history', requestId: browserRequestId, ...page })
      } catch (error) {
        safeSend(ws, { type: 'action_result', requestId: browserRequestId, ok: false, error: cleanError(error) })
      }
      return
    }
    if (message.type === 'answer') {
      const outcome = await this.browserAction(token, 'answer', browserRequestId, () => this.sendRequest(link.instance_id, 'session.answer', {
        sessionId: link.session_id, pendingId: String(message.pendingId ?? ''), payload: message.payload ?? {},
      }))
      safeSend(ws, { type: 'action_result', requestId: browserRequestId, ...outcome })
      return
    }
    if (message.type === 'queue.steer') {
      const outcome = await this.browserAction(token, 'queue.steer', browserRequestId, () => this.sendRequest(link.instance_id, 'session.queue.steer', {
        sessionId: link.session_id, itemId: String(message.itemId ?? ''),
      }))
      safeSend(ws, { type: 'action_result', requestId: browserRequestId, ...outcome })
      return
    }
    if (message.type === 'send') {
      const outcome = await this.browserAction(token, 'send', browserRequestId, async () => {
        const text = typeof message.text === 'string' ? message.text : ''
        const uploadIds = Array.isArray(message.uploadIds) ? message.uploadIds.slice(0, 30).map(String) : []
        if (text.trim() === '' && uploadIds.length === 0) throw Object.assign(new Error('Message is empty'), { code: 'empty' })
        const mode = message.mode === undefined || message.mode === null ? 'queue' : message.mode
        if (mode !== 'queue' && mode !== 'steer') throw Object.assign(new Error('Invalid delivery mode'), { code: 'bad_mode' })
        const selected = uploadIds.map(id => {
          const upload = this.uploads.get(id)
          if (!upload || upload.token !== token || upload.status !== 'ready' || upload.consumed
            || upload.instanceId !== link.instance_id || upload.sessionId !== link.session_id) {
            throw Object.assign(new Error('Attachment is not ready or does not belong to this session'), { code: 'invalid_attachment' })
          }
          return upload
        })
        const receipts = selected.map(upload => ({ receiptId: upload.receiptId, kind: upload.kind, name: upload.name, mediaType: upload.mediaType }))
        const requestId = `relay-${digest(`${token}:send:${browserRequestId}`).slice(0, 32)}`
        const result = await this.sendRequest(link.instance_id, 'session.message', {
          sessionId: link.session_id, text, attachments: receipts, requestId, mode,
        })
        for (const upload of selected) upload.consumed = true
        this.broadcastAdmin()
        return result
      })
      safeSend(ws, { type: 'action_result', requestId: browserRequestId, ...outcome })
    }
  }

  closeRoom(token, code, reason) {
    this.abortUploadsForToken(token)
    const clients = this.rooms.get(token)
    if (!clients) return
    this.rooms.delete(token)
    for (const ws of clients) {
      safeSend(ws, { type: 'revoked', reason })
      try { ws.close(code, reason) } catch {}
    }
    this.broadcastAdmin()
  }

  closeInstance(instanceId, code, reason) {
    const entry = this.instances.get(instanceId)
    if (entry?.ws.readyState === OPEN) {
      try { entry.ws.close(code, reason) } catch {}
    }
  }

  async beginUpload(token, body) {
    const link = this.store.getLinkByToken(token)
    if (!link || link.disabled_at !== null) throw Object.assign(new Error('Link is not active'), { code: 'revoked' })
    if (!this.instanceOnline(link.instance_id)) throw Object.assign(new Error('DSH instance is offline'), { code: 'offline' })
    const name = String(body?.name ?? 'attachment').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180) || 'attachment'
    const size = Number(body?.size)
    if (!Number.isSafeInteger(size) || size < 0 || size > 128 * 1024 * 1024) {
      throw Object.assign(new Error('Attachment size is outside the accepted range'), { code: 'invalid_size' })
    }
    const activeForLink = [...this.uploads.values()].filter(item => item.token === token && !item.consumed)
    if (activeForLink.length >= 30 || activeForLink.reduce((sum, item) => sum + item.bytes, 0) + size > 256 * 1024 * 1024) {
      throw Object.assign(new Error('Too many pending attachments or the pending total is too large'), { code: 'too_large' })
    }
    const requestedKind = body?.kind === 'image' ? 'image' : 'file'
    const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
    const mediaType = requestedKind === 'image' && imageTypes.includes(body?.mediaType) ? body.mediaType : 'application/octet-stream'
    const kind = requestedKind === 'image' && imageTypes.includes(mediaType) ? 'image' : 'file'
    const id = randomUUID()
    await this.sendRequest(link.instance_id, 'upload.begin', {
      sessionId: link.session_id, uploadId: id, name, mediaType, size, kind,
    })
    const ttl = Math.max(30, Math.min(3600, Number(this.store.getSetting('upload_ttl_seconds')) || 300)) * 1000
    const record = {
      id, token, instanceId: link.instance_id, sessionId: link.session_id,
      name, mediaType, kind, bytes: size, received: 0, chunks: [],
      status: 'uploading', receiptId: null, createdAt: Date.now(),
      consumed: false, busy: false, finishing: false,
    }
    record.timer = setTimeout(() => {
      if (record.status !== 'ready' && !record.finishing) {
        this.sendRequest(record.instanceId, 'upload.cancel', { sessionId: record.sessionId, uploadId: id }).catch(() => {})
      }
      this.uploads.delete(id)
      this.broadcastAdmin()
    }, ttl)
    record.timer.unref?.()
    this.uploads.set(id, record)
    this.broadcastAdmin()
    return { id, chunkSize: 256 * 1024, expiresAt: record.createdAt + ttl }
  }

  async uploadChunk(token, id, offset, data) {
    const upload = this.uploads.get(id)
    if (!upload || upload.token !== token) throw Object.assign(new Error('Upload not found'), { code: 'not_found' })
    if (upload.status !== 'uploading') throw Object.assign(new Error('Upload is not accepting chunks'), { code: 'invalid_state' })
    if (Number(offset) !== upload.received) throw Object.assign(new Error('Chunk offset mismatch'), { code: 'offset_mismatch' })
    if (upload.received + data.length > upload.bytes) throw Object.assign(new Error('Upload exceeds declared size'), { code: 'too_large' })
    if (data.length > 1024 * 1024) throw Object.assign(new Error('Chunk is too large'), { code: 'chunk_too_large' })
    if (upload.busy) throw Object.assign(new Error('Another chunk is still being processed'), { code: 'invalid_state' })
    upload.busy = true
    try {
      await this.sendRequest(upload.instanceId, 'upload.chunk', {
        sessionId: upload.sessionId, uploadId: id, data: data.toString('base64'),
      }, { timeoutMs: 60_000 })
      if (this.uploads.get(id) !== upload) throw Object.assign(new Error('Upload was cancelled'), { code: 'revoked' })
      upload.received += data.length
    } finally {
      upload.busy = false
    }
    return { received: upload.received, bytes: upload.bytes }
  }

  async finishUpload(token, id) {
    const upload = this.uploads.get(id)
    if (!upload || upload.token !== token) throw Object.assign(new Error('Upload not found'), { code: 'not_found' })
    if (upload.status !== 'uploading') throw Object.assign(new Error('Upload is not in progress'), { code: 'invalid_state' })
    if (upload.busy) throw Object.assign(new Error('Upload is still receiving a chunk'), { code: 'invalid_state' })
    if (upload.received !== upload.bytes) throw Object.assign(new Error('Upload is incomplete'), { code: 'incomplete' })
    upload.finishing = true
    let result
    try {
      result = await this.sendRequest(upload.instanceId, 'upload.finish', {
        sessionId: upload.sessionId, uploadId: id,
      }, { timeoutMs: 120_000 })
    } catch (error) {
      upload.finishing = false
      throw error
    }
    if (this.uploads.get(id) !== upload) throw Object.assign(new Error('Upload was cancelled'), { code: 'revoked' })
    clearTimeout(upload.timer)
    upload.finishing = false
    upload.status = 'ready'
    upload.receiptId = result.receiptId
    upload.attachment = result.attachment
    this.broadcastAdmin()
    return { id, status: 'ready', name: upload.name, kind: upload.kind, mediaType: upload.mediaType, bytes: upload.bytes, attachment: result.attachment }
  }

  async cancelUpload(token, id) {
    const upload = this.uploads.get(id)
    if (!upload || upload.token !== token) return false
    if (upload.finishing) throw Object.assign(new Error('Upload is already being finalized'), { code: 'invalid_state' })
    clearTimeout(upload.timer)
    this.uploads.delete(id)
    if (upload.status === 'uploading') {
      await this.sendRequest(upload.instanceId, 'upload.cancel', { sessionId: upload.sessionId, uploadId: id }).catch(() => {})
    }
    this.broadcastAdmin()
    return true
  }

  async openAttachment(token, attachmentId, kindHint) {
    const link = this.store.getLinkByToken(token)
    if (!link || link.disabled_at !== null) throw Object.assign(new Error('Link is not active'), { code: 'revoked' })
    if (!this.instanceOnline(link.instance_id)) throw Object.assign(new Error('DSH instance is offline'), { code: 'offline' })
    return await this.sendRequest(link.instance_id, 'attachment.open', {
      sessionId: link.session_id, attachmentId, kind: kindHint === 'image' ? 'image' : 'file',
    }, { timeoutMs: 120_000 })
  }

  async readAttachmentChunk(token, streamId, offset) {
    const link = this.store.getLinkByToken(token)
    if (!link || link.disabled_at !== null) throw Object.assign(new Error('Link is not active'), { code: 'revoked' })
    return await this.sendRequest(link.instance_id, 'attachment.read', { streamId, offset }, { timeoutMs: 30_000 })
  }

  async closeAttachment(token, streamId) {
    const link = this.store.getLinkByToken(token)
    if (!link) return
    await this.sendRequest(link.instance_id, 'attachment.close', { streamId }, { timeoutMs: 5000 }).catch(() => {})
  }

  heartbeat() {
    for (const ws of this.adminClients) {
      if (ws.isAlive === false) { try { ws.terminate() } catch {}; this.adminClients.delete(ws); continue }
      ws.isAlive = false
      try { ws.ping() } catch {}
    }
    for (const clients of this.rooms.values()) {
      for (const ws of clients) {
        if (ws.isAlive === false) { try { ws.terminate() } catch {}; continue }
        ws.isAlive = false
        try { ws.ping() } catch {}
      }
    }
    for (const entry of this.instances.values()) {
      const ws = entry.ws
      if (ws.readyState !== OPEN) continue
      if (ws.isAlive === false) { try { ws.terminate() } catch {}; continue }
      ws.isAlive = false
      try { ws.ping() } catch {}
    }
  }
}
