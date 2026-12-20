import http from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Algorithm, hash as argonHash, verify as argonVerify } from '@node-rs/argon2'
import QRCode from 'qrcode'
import { WebSocketServer } from 'ws'
import {
  decryptText, digest, encryptText, ensureDataDir, generateInstanceKeyPair, generateRecoveryCodes,
  generateTotpSecret, loadMasterKey, normalizeCode, randomToken, randomUUID, safeEqual, totpUri, verifyTotp, verifyTotpCounter,
} from './crypto.js'
import { Store } from './db.js'
import { RelayHub } from './hub.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const DEFAULT_PUBLIC_DIR = resolve(__dirname, '..', 'public')
const VERSION = '0.1.0'
const ADMIN_COOKIE = 'dsh_relay_admin'
const ADMIN_IDLE_MS = 2 * 60 * 60 * 1000
const ADMIN_ABSOLUTE_MS = 12 * 60 * 60 * 1000
const JSON_LIMIT = 1024 * 1024

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
}

function logAccess(req, status, started) {
  const forwarded = req.headers['x-forwarded-for']
  const ip = Array.isArray(forwarded) ? forwarded[0] : String(forwarded ?? req.socket.remoteAddress ?? '').split(',')[0].trim()
  console.log(JSON.stringify({
    at: new Date().toISOString(), kind: 'access', method: req.method, path: req.url ?? '/',
    status, durationMs: Date.now() - started, ip, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 180),
  }))
}

function json(res, status, body, headers = {}) {
  if (res.writableEnded) return
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload), ...headers,
  })
  res.end(payload)
}

function html(res, status, body, headers = {}) {
  if (res.writableEnded) return
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', ...headers,
  })
  res.end(body)
}

function redirect(res, location, status = 302, headers = {}) {
  res.writeHead(status, { location, 'cache-control': 'no-store', ...headers })
  res.end()
}

function parseCookies(header) {
  const result = {}
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    const key = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (!key) continue
    try { result[key] = decodeURIComponent(value) } catch { result[key] = value }
  }
  return result
}

function adminCookie(req) {
  return parseCookies(req.headers.cookie)[ADMIN_COOKIE]
}

function makeCookie(token, secure = true) {
  return `${ADMIN_COOKIE}=${encodeURIComponent(token)}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(ADMIN_ABSOLUTE_MS / 1000)}${secure ? '; Secure' : ''}`
}

function clearCookie(secure = true) {
  return `${ADMIN_COOKIE}=; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`
}

function readBody(req, limit = JSON_LIMIT) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('Request body is too large'), { status: 413, code: 'too_large' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req, limit = JSON_LIMIT) {
  const raw = await readBody(req, limit)
  if (raw.length === 0) return {}
  try {
    const value = JSON.parse(raw.toString('utf8'))
    return value !== null && typeof value === 'object' ? value : {}
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON'), { status: 400, code: 'bad_json' })
  }
}

function bodyErrorStatus(error) {
  if (Number.isInteger(error?.status)) return error.status
  switch (error?.code) {
    case 'bad_request': case 'bad_answer': case 'invalid_size': case 'empty': case 'too_long': return 400
    case 'not_found': return 404
    case 'pending': case 'invalid_state': case 'offset_mismatch': return 409
    case 'revoked': case 'link_disabled': return 410
    case 'too_large': case 'chunk_too_large': return 413
    case 'offline': return 503
    case 'timeout': return 504
    default: return 500
  }
}

function errorPayload(error) {
  return { code: error?.code ?? 'internal', message: error?.message ?? String(error) }
}

function contentDisposition(kind, name) {
  const clean = String(name ?? 'download').replace(/[\r\n"]/g, '_').slice(0, 180)
  if (kind === 'image') return `inline; filename*=UTF-8''${encodeURIComponent(clean)}`
  return `attachment; filename*=UTF-8''${encodeURIComponent(clean)}`
}

function socketUpgradeError(socket, status, message) {
  try {
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  } catch {}
  socket.destroy()
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 12) return '密码至少需要 12 个字符'
  if (password.length > 256) return '密码过长'
  return null
}

function normalizePublicUrl(value) {
  let url
  try { url = new URL(String(value).trim()) } catch { return null }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password || url.search || url.hash) return null
  return url.toString().replace(/\/+$/, '')
}

function cleanLabel(value, max = 80) {
  const label = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!label) return null
  return label.slice(0, max)
}

/**
 * Create the HTTP/WebSocket relay application.
 * @param {{dataDir:string, publicDir?:string, port?:number, host?:string}} options
 */
export function createRelayServer(options) {
  const dataDir = resolve(options.dataDir)
  ensureDataDir(dataDir)
  const publicDir = resolve(options.publicDir ?? DEFAULT_PUBLIC_DIR)
  const masterKey = loadMasterKey(dataDir)
  const store = new Store(dataDir)
  const startedAt = Date.now()
  const loginAttempts = new Map()
  const enrollAttempts = new Map()
  const adminWss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 })
  const browserWss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 })
  const pluginWss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 })

  function secureCookies() {
    try { return new URL(store.getSetting('public_url')).protocol === 'https:' } catch { return true }
  }

  function clientIp(req) {
    const forwarded = req.headers['x-forwarded-for']
    if (Array.isArray(forwarded)) return forwarded[0]
    return String(forwarded ?? req.socket.remoteAddress ?? '').split(',')[0].trim()
  }

  function adminOverview(hub) {
    const runtime = hub.snapshotRuntime()
    const onlineSet = new Set(runtime.onlineInstances)
    const instances = store.listInstances().map(row => ({
      ...row,
      online: onlineSet.has(row.id) && row.status === 'active',
      browserClients: runtime.activeRooms.filter(room => room.instanceId === row.id).reduce((sum, room) => sum + room.browserClients, 0),
      activeSessions: runtime.activeRooms.filter(room => room.instanceId === row.id).length,
    }))
    const links = store.listLinks().map(link => ({
      ...link,
      browsers: runtime.activeRooms.find(room => room.token === link.token)?.browserClients ?? 0,
      instanceOnline: onlineSet.has(link.instance_id),
    }))
    const active = links.filter(link => link.disabled_at === null && link.instanceOnline)
    let db = { path: '', bytes: 0, exists: false }
    try { db = store.databaseInfo() } catch {}
    const mem = process.memoryUsage()
    const cpu = process.cpuUsage()
    const overview = {
      serverTime: Date.now(), startedAt, uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000), version: VERSION,
      publicUrl: hub.publicBase(),
      system: {
        node: process.version, platform: process.platform, arch: process.arch,
        rssBytes: mem.rss, heapUsedBytes: mem.heapUsed, heapTotalBytes: mem.heapTotal,
        cpuUserMs: Math.floor(cpu.user / 1000), cpuSystemMs: Math.floor(cpu.system / 1000),
        database: db, pid: process.pid,
      },
      counts: {
        instances: instances.length, instancesOnline: instances.filter(item => item.online).length,
        links: links.length, linksActive: links.filter(link => link.disabled_at === null).length,
        sessionsOnline: active.length,
        browserConnections: runtime.browserConnections,
        browserPages: runtime.activeRooms.reduce((sum, room) => sum + room.browserClients, 0),
        uploadsActive: runtime.uploads.filter(item => item.status === 'uploading').length,
        pluginsOnline: instances.filter(item => item.online).length,
        adminSessions: store.listAdminSessions().length,
      },
      instances, links,
      activeRooms: runtime.activeRooms.map(room => ({ ...room, url: `${hub.publicBase()}/relay/${room.token}` })),
      uploads: runtime.uploads,
      admin: { totpEnabled: store.getAdmin()?.totp_enabled === 1 },
    }
    return overview
  }

  const hub = new RelayHub({ store, getAdminOverview: adminOverview })
  if (hub.snapshotRuntime().onlinePlugins === undefined) {
    // Kept for clarity: online counts are computed from activeRooms below.
  }

  function adminSessionFromRequest(req, { touch = true } = {}) {
    const token = adminCookie(req)
    const session = store.getAdminSession(token)
    if (!session) return undefined
    if (touch) store.touchAdminSession(session.token_hash, Date.now(), ADMIN_IDLE_MS)
    return session
  }

  function checkOrigin(req) {
    const origin = req.headers.origin
    if (!origin) return true
    try {
      const originUrl = new URL(origin)
      const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim()
      if (originUrl.host === host) return true
      const publicHost = new URL(store.getSetting('public_url')).host
      return originUrl.host === publicHost
    } catch { return false }
  }

  function requireAdmin(req, res, { csrf = false } = {}) {
    const session = adminSessionFromRequest(req)
    if (!session) {
      json(res, 401, { code: 'unauthorized', message: '请先登录管理员账号' })
      return null
    }
    if (csrf) {
      const header = req.headers['x-csrf-token']
      if (typeof header !== 'string' || !safeEqual(header, session.csrf) || !checkOrigin(req)) {
        json(res, 403, { code: 'csrf', message: '请求校验失败，请刷新页面后重试' })
        return null
      }
    }
    return session
  }

  async function handleAdminApi(req, res, url) {
    const path = url.pathname
    const method = req.method ?? 'GET'

    if (path === '/admin/api/bootstrap-state' && method === 'GET') {
      const admin = store.getAdmin()
      const session = adminSessionFromRequest(req, { touch: false })
      return json(res, 200, {
        setupRequired: !admin, authenticated: Boolean(session),
        publicUrl: hub.publicBase(), version: VERSION,
      })
    }

    if (path === '/admin/api/setup' && method === 'POST') {
      if (store.getAdmin()) return json(res, 409, { code: 'already-setup', message: '管理员已经初始化' })
      if (!checkOrigin(req)) return json(res, 403, { code: 'origin', message: '来源校验失败' })
      const body = await readJson(req)
      const code = normalizeCode(body.code)
      const expected = normalizeCode(store.getMeta('bootstrap_code'))
      if (!expected || !safeEqual(code, expected)) {
        store.audit('admin.setup_failed', { actor: 'anonymous', detail: { ip: clientIp(req) } })
        return json(res, 403, { code: 'invalid-code', message: '初始化码不正确' })
      }
      const problem = validatePassword(body.password)
      if (problem) return json(res, 422, { code: 'invalid-password', message: problem })
      const passwordHash = await argonHash(String(body.password), { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 })
      store.createAdmin(passwordHash)
      const csrf = randomToken(24)
      const session = store.createAdminSession({ csrf, ip: clientIp(req), userAgent: req.headers['user-agent'], idleMs: ADMIN_IDLE_MS, absoluteMs: ADMIN_ABSOLUTE_MS })
      store.audit('admin.created', { actor: 'admin', detail: { ip: clientIp(req) } })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true, csrf: session.csrf, totpEnabled: false }, { 'set-cookie': makeCookie(session.token, secureCookies()) })
    }

    if (path === '/admin/api/login' && method === 'POST') {
      const ip = clientIp(req)
      const attempt = loginAttempts.get(ip) ?? { count: 0, resetAt: Date.now() + 15 * 60_000 }
      if (Date.now() > attempt.resetAt) { attempt.count = 0; attempt.resetAt = Date.now() + 15 * 60_000 }
      if (attempt.count >= 12) return json(res, 429, { code: 'rate_limited', message: '尝试过于频繁，请稍后再试' })
      if (!checkOrigin(req)) return json(res, 403, { code: 'origin', message: '来源校验失败' })
      const admin = store.getAdmin()
      if (!admin) return json(res, 409, { code: 'setup-required', message: '请先完成初始化' })
      const body = await readJson(req)
      let valid = false
      try { valid = await argonVerify(admin.password_hash, String(body.password ?? '')) } catch { valid = false }
      let secondFactor = valid
      if (valid && admin.totp_enabled === 1) {
        const secret = decryptText(masterKey, admin.totp_secret)
        const counter = secret ? verifyTotpCounter(secret, body.totp) : null
        if (counter !== null) {
          const lastStep = Number(store.getMeta('totp_last_step') ?? '-1')
          if (counter > lastStep) {
            store.setMeta('totp_last_step', String(counter))
            secondFactor = true
          } else {
            secondFactor = false
          }
        } else {
          const codeHash = digest(normalizeCode(body.totp))
          secondFactor = store.consumeRecoveryCode(codeHash)
        }
      }
      if (!valid || !secondFactor) {
        attempt.count += 1
        loginAttempts.set(ip, attempt)
        store.audit('admin.login_failed', { actor: 'anonymous', detail: { ip, reason: valid ? 'totp' : 'password' } })
        return json(res, 401, { code: 'invalid-credentials', message: admin.totp_enabled ? '密码或二次验证码不正确' : '密码不正确' })
      }
      loginAttempts.delete(ip)
      const csrf = randomToken(24)
      const session = store.createAdminSession({ csrf, ip, userAgent: req.headers['user-agent'], idleMs: ADMIN_IDLE_MS, absoluteMs: ADMIN_ABSOLUTE_MS })
      store.audit('admin.logged_in', { actor: 'admin', detail: { ip } })
      return json(res, 200, { ok: true, csrf: session.csrf, totpEnabled: admin.totp_enabled === 1 }, { 'set-cookie': makeCookie(session.token, secureCookies()) })
    }

    if (path === '/admin/api/logout' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true })
      if (!session) return
      store.deleteAdminSession(adminCookie(req))
      store.audit('admin.logged_out', { actor: 'admin' })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true }, { 'set-cookie': clearCookie(secureCookies()) })
    }

    if (path === '/admin/api/me' && method === 'GET') {
      const session = requireAdmin(req, res)
      if (!session) return
      const admin = store.getAdmin()
      return json(res, 200, { authenticated: true, csrf: session.csrf, totpEnabled: admin?.totp_enabled === 1 })
    }

    if (path === '/admin/api/overview' && method === 'GET') {
      if (!requireAdmin(req, res)) return
      return json(res, 200, hub.adminOverview())
    }

    if (path === '/admin/api/instances' && method === 'GET') {
      if (!requireAdmin(req, res)) return
      const overview = hub.adminOverview()
      return json(res, 200, { instances: overview.instances })
    }

    if (path === '/admin/api/instances/rename' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const label = cleanLabel(body.label)
      if (!label) return json(res, 422, { code: 'invalid-label', message: '名称不能为空' })
      if (!store.getInstance(String(body.id ?? ''))) return json(res, 404, { code: 'not_found', message: '实例不存在' })
      store.renameInstance(String(body.id), label)
      hub.notifyInstance(String(body.id), 'instance.updated', { label })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true, label })
    }

    if (path === '/admin/api/instances/status' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const id = String(body.id ?? '')
      if (body.status !== 'active' && body.status !== 'revoked') return json(res, 422, { code: 'invalid-status', message: '状态不正确' })
      if (!store.getInstance(id)) return json(res, 404, { code: 'not_found', message: '实例不存在' })
      store.setInstanceStatus(id, body.status)
      if (body.status === 'revoked') {
        hub.closeInstance(id, 4005, 'revoked')
        for (const link of store.listLinks().filter(item => item.instance_id === id)) hub.closeRoom(link.token, 4001, 'instance_revoked')
      }
      hub.broadcastAdmin()
      return json(res, 200, { ok: true })
    }

    if (path === '/admin/api/keys' && method === 'GET') {
      if (!requireAdmin(req, res)) return
      return json(res, 200, { keys: store.listEnrollmentKeys() })
    }
    if (path === '/admin/api/keys' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const label = cleanLabel(body.label)
      if (!label) return json(res, 422, { code: 'invalid-label', message: '请填写实例名称' })
      let ttlMinutes = Number(body.ttlMinutes ?? store.getSetting('enrollment_ttl_minutes') ?? 15)
      if (!Number.isFinite(ttlMinutes)) ttlMinutes = 15
      ttlMinutes = Math.max(1, Math.min(1440, Math.round(ttlMinutes)))
      const created = store.createEnrollmentKey({ label, ttlMs: ttlMinutes * 60_000 })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true, key: created })
    }
    if (path === '/admin/api/keys/revoke' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const ok = store.revokeEnrollmentKey(String(body.id ?? ''))
      hub.broadcastAdmin()
      return json(res, ok ? 200 : 404, ok ? { ok: true } : { code: 'not_found', message: '密钥不存在或已使用' })
    }

    if (path === '/admin/api/links' && method === 'GET') {
      if (!requireAdmin(req, res)) return
      const overview = hub.adminOverview()
      return json(res, 200, { links: overview.links })
    }
    if (path === '/admin/api/links/reset' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const row = store.getLinkByToken(String(body.token ?? ''))
      if (!row) return json(res, 404, { code: 'not_found', message: '链接不存在' })
      const result = store.rotateLink(row.instance_id, row.session_id, row.title, 'admin')
      hub.closeRoom(row.token, 4001, 'link_rotated')
      hub.notifyInstance(row.instance_id, 'link.changed', {
        sessionId: row.session_id, url: hub.linkUrl(result.link.token), token: result.link.token,
        generation: result.link.generation, disabled: false,
      })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true, url: hub.linkUrl(result.link.token), link: { ...result.link } })
    }
    if (path === '/admin/api/links/disable' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const token = String(body.token ?? '')
      const row = store.getLinkByToken(token)
      const ok = store.disableLinkByToken(token, 'admin')
      if (ok) {
        hub.closeRoom(token, 4001, 'link_disabled')
        if (row) hub.notifyInstance(row.instance_id, 'link.changed', { sessionId: row.session_id, disabled: true })
      }
      hub.broadcastAdmin()
      return json(res, ok ? 200 : 404, ok ? { ok: true } : { code: 'not_found', message: '链接不存在或已停用' })
    }

    if (path === '/admin/api/audit' && method === 'GET') {
      if (!requireAdmin(req, res)) return
      const search = String(url.searchParams.get('search') ?? '').slice(0, 120)
      const type = String(url.searchParams.get('type') ?? '').slice(0, 80)
      const limit = Number(url.searchParams.get('limit') ?? 150)
      return json(res, 200, { events: store.listAudit({ search, type, limit }), total: store.countAudit() })
    }

    if (path === '/admin/api/sessions' && method === 'GET') {
      if (!requireAdmin(req, res)) return
      return json(res, 200, { sessions: store.listAdminSessions().map(row => ({
        id: row.token_hash.slice(0, 12), current: row.token_hash === adminSessionFromRequest(req, { touch: false })?.token_hash,
        createdAt: row.created_at, lastSeenAt: row.last_seen_at, expiresAt: row.expires_at,
        absoluteExpiresAt: row.absolute_expires_at, ip: row.ip, userAgent: row.user_agent,
      })) })
    }
    if (path === '/admin/api/sessions/revoke' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      if (body.others === true) { store.deleteOtherAdminSessions(session.token_hash); hub.broadcastAdmin(); return json(res, 200, { ok: true }) }
      const prefix = String(body.id ?? '')
      if (!/^[a-f0-9]{6,64}$/.test(prefix)) return json(res, 422, { code: 'invalid-id', message: '会话标识不正确' })
      const candidates = store.listAdminSessions().filter(row => row.token_hash.startsWith(prefix))
      if (candidates.length !== 1) return json(res, 404, { code: 'not_found', message: '会话不存在' })
      const removedSelf = candidates[0].token_hash === session.token_hash
      store.deleteAdminSessionByHash(candidates[0].token_hash)
      hub.broadcastAdmin()
      return json(res, 200, { ok: true, removedSelf }, removedSelf ? { 'set-cookie': clearCookie(secureCookies()) } : {})
    }

    if (path === '/admin/api/settings' && method === 'GET') {
      if (!requireAdmin(req, res)) return
      return json(res, 200, { settings: {
        public_url: hub.publicBase(), enrollment_ttl_minutes: Number(store.getSetting('enrollment_ttl_minutes')) || 15,
        upload_ttl_seconds: Number(store.getSetting('upload_ttl_seconds')) || 300,
        tool_display: store.getSetting('tool_display') === 'detailed' ? 'detailed' : 'compact',
      } })
    }
    if (path === '/admin/api/settings' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const updates = {}
      if (body.public_url !== undefined) {
        const normalized = normalizePublicUrl(body.public_url)
        if (!normalized) return json(res, 422, { code: 'invalid-url', message: '公开地址必须是有效的 http(s) URL，不能包含账号、查询串或片段' })
        updates.public_url = normalized
      }
      if (body.enrollment_ttl_minutes !== undefined) {
        const value = Number(body.enrollment_ttl_minutes)
        if (!Number.isFinite(value) || value < 1 || value > 1440) return json(res, 422, { code: 'invalid-ttl', message: '连接密钥有效期必须在 1 到 1440 分钟之间' })
        updates.enrollment_ttl_minutes = String(Math.round(value))
      }
      if (body.upload_ttl_seconds !== undefined) {
        const value = Number(body.upload_ttl_seconds)
        if (!Number.isFinite(value) || value < 30 || value > 3600) return json(res, 422, { code: 'invalid-ttl', message: '上传临时数据保留时间必须在 30 到 3600 秒之间' })
        updates.upload_ttl_seconds = String(Math.round(value))
      }
      if (body.tool_display !== undefined) {
        if (body.tool_display !== 'compact' && body.tool_display !== 'detailed') {
          return json(res, 422, { code: 'invalid-tool-display', message: '工具调用显示方式无效' })
        }
        updates.tool_display = body.tool_display
      }
      for (const [key, value] of Object.entries(updates)) store.setSetting(key, value)
      store.audit('settings.updated', { actor: 'admin', detail: { keys: Object.keys(updates) } })
      hub.broadcastAdmin()
      hub.broadcastSettings()
      return json(res, 200, { ok: true, settings: {
        public_url: hub.publicBase(), enrollment_ttl_minutes: Number(store.getSetting('enrollment_ttl_minutes')),
        upload_ttl_seconds: Number(store.getSetting('upload_ttl_seconds')),
        tool_display: store.getSetting('tool_display') === 'detailed' ? 'detailed' : 'compact',
      } })
    }

    if (path === '/admin/api/password' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const admin = store.getAdmin()
      let valid = false
      try { valid = await argonVerify(admin.password_hash, String(body.currentPassword ?? '')) } catch {}
      if (!valid) return json(res, 401, { code: 'invalid-password', message: '当前密码不正确' })
      const problem = validatePassword(body.newPassword)
      if (problem) return json(res, 422, { code: 'invalid-password', message: problem })
      const passwordHash = await argonHash(String(body.newPassword), { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 })
      store.updateAdmin({ password_hash: passwordHash })
      store.deleteOtherAdminSessions(session.token_hash)
      store.audit('admin.password_changed', { actor: 'admin' })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true })
    }

    if (path === '/admin/api/totp/setup' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const admin = store.getAdmin(); if (!admin) return
      if (admin.totp_enabled === 1) return json(res, 409, { code: 'already-enabled', message: '二次验证已经启用，如需更换请先关闭' })
      const secret = generateTotpSecret()
      store.setMeta('totp_pending', encryptText(masterKey, secret))
      const uri = totpUri(secret, 'admin', 'DSH Relay')
      const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240, color: { dark: '#0f172a', light: '#ffffff' } })
      return json(res, 200, { secret, uri, qr })
    }
    if (path === '/admin/api/totp/enable' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const secret = decryptText(masterKey, store.getMeta('totp_pending'))
      if (!secret) return json(res, 409, { code: 'no-pending', message: '请先开始设置二次验证' })
      if (!verifyTotp(secret, body.code)) return json(res, 422, { code: 'invalid-code', message: '验证码不正确，请校准时间后重试' })
      const codes = generateRecoveryCodes(10)
      store.updateAdmin({ totp_secret: encryptText(masterKey, secret), totp_enabled: 1, totp_recovery: JSON.stringify(codes.map(code => digest(normalizeCode(code)))) })
      const usedStep = verifyTotpCounter(secret, body.code)
      if (usedStep !== null) store.setMeta('totp_last_step', String(usedStep))
      store.deleteMeta('totp_pending')
      store.audit('admin.totp_enabled', { actor: 'admin' })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true, recoveryCodes: codes })
    }
    if (path === '/admin/api/totp/disable' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const admin = store.getAdmin()
      let valid = false
      try { valid = await argonVerify(admin.password_hash, String(body.password ?? '')) } catch {}
      const secret = decryptText(masterKey, admin.totp_secret)
      const second = valid && secret ? verifyTotp(secret, body.code) : false
      if (!valid || !second) return json(res, 401, { code: 'invalid-credentials', message: '密码或验证码不正确' })
      store.updateAdmin({ totp_secret: null, totp_enabled: 0, totp_recovery: null })
      store.deleteMeta('totp_last_step')
      store.audit('admin.totp_disabled', { actor: 'admin' })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true })
    }

    return json(res, 404, { code: 'not_found', message: 'API 不存在' })
  }

  async function handleEnroll(req, res) {
    if (req.method !== 'POST') return json(res, 405, { code: 'method_not_allowed', message: 'Method not allowed' })
    const ip = clientIp(req)
    const gate = enrollAttempts.get(ip) ?? { count: 0, resetAt: Date.now() + 10 * 60_000 }
    if (Date.now() > gate.resetAt) { gate.count = 0; gate.resetAt = Date.now() + 10 * 60_000 }
    if (gate.count >= 25) return json(res, 429, { code: 'rate_limited', message: 'Too many enrollment attempts' })
    const body = await readJson(req, 64 * 1024)
    const secret = typeof body.code === 'string' ? body.code.trim() : ''
    const publicKey = typeof body.publicKey === 'string' ? body.publicKey : ''
    if (!secret || !publicKey) return json(res, 400, { code: 'bad_request', message: 'code and publicKey are required' })
    try {
      const { createPublicKey } = await import('node:crypto')
      createPublicKey({ key: Buffer.from(publicKey, 'base64url'), type: 'spki', format: 'der' })
    } catch {
      gate.count += 1; enrollAttempts.set(ip, gate)
      return json(res, 400, { code: 'invalid-public-key', message: 'publicKey must be an Ed25519 SPKI key' })
    }
    const instanceId = `inst_${randomUUID()}`
    const result = store.consumeEnrollmentKey(secret, {
      instanceId, publicKey, ip,
    })
    if (!result.ok) {
      gate.count += 1; enrollAttempts.set(ip, gate)
      store.audit('instance.enroll_failed', { actor: 'anonymous', detail: { ip } })
      return json(res, result.error === 'invalid-key' ? 401 : 500, { code: result.error, message: result.error === 'invalid-key' ? '连接密钥无效、已使用、已过期或已撤销' : (result.message ?? 'Enrollment failed') })
    }
    hub.broadcastAdmin()
    return json(res, 200, {
      ok: true, instanceId: result.instance.id, label: result.instance.label,
      protocol: 1, baseUrl: hub.publicBase(), pluginVersionReported: String(body.pluginVersion ?? '').slice(0, 80),
    })
  }

  function serveStatic(req, res, relPath, { cache = false } = {}) {
    const base = publicDir
    const full = resolve(base, relPath.replace(/^\/+/, ''))
    if (!full.startsWith(base + sep) && full !== base) { res.writeHead(404); res.end('Not found'); return }
    try {
      const stat = statSync(full)
      if (!stat.isFile()) throw new Error('not file')
      const mime = MIME[extname(full).toLowerCase()] ?? 'application/octet-stream'
      res.writeHead(200, {
        'content-type': mime, 'content-length': stat.size,
        'cache-control': cache ? 'public, max-age=300' : 'no-cache',
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      })
      if (req.method === 'HEAD') { res.end(); return }
      createReadStream(full).pipe(res)
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Not found')
    }
  }

  async function handleRelayHttp(req, res, url) {
    const path = url.pathname
    if (path === '/relay/_api/enroll') { await handleEnroll(req, res); return true }
    if (path === '/relay/' || path === '/relay') {
      const file = join(publicDir, 'relay', 'status.html')
      if (existsSync(file)) html(res, 200, (await import('node:fs')).readFileSync(file, 'utf8'))
      else html(res, 200, '<!doctype html><meta charset="utf-8"><title>DSH Relay</title><p>DSH relay is online.</p>')
      return true
    }
    if (path.startsWith('/relay/assets/')) {
      // The session page's scripts/styles are unhashed and updated together;
      // revalidate every load so a deployed keyboard/rendering fix is not
      // hidden behind a five-minute stale bundle.
      serveStatic(req, res, path.slice(1), { cache: false })
      return true
    }
    const match = /^\/relay\/([A-Za-z0-9_-]{16,128})(\/.*)?$/.exec(path)
    if (!match) return false
    const token = match[1]
    const rest = match[2] ?? ''
    const link = store.getLinkByToken(token)
    const instance = link ? store.getInstance(link.instance_id) : undefined
    const invalid = !link || link.disabled_at !== null || !instance || instance.status !== 'active'
    if (rest === '') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return false
      if (invalid) {
        const file = join(publicDir, 'relay', 'invalid.html')
        const body = existsSync(file) ? (await import('node:fs')).readFileSync(file, 'utf8') : '<!doctype html><meta charset="utf-8"><title>已失效</title><h1>链接已失效</h1>'
        html(res, link ? 410 : 404, body)
      } else {
        const file = join(publicDir, 'relay', 'index.html')
        html(res, 200, (await import('node:fs')).readFileSync(file, 'utf8'))
      }
      return true
    }
    if (invalid) { json(res, 410, { code: 'revoked', message: 'This session link is no longer active.' }); return true }
    if (rest === '/preferences' && req.method === 'POST') {
      const body = await readJson(req, 8 * 1024)
      if (body.toolDisplay !== 'compact' && body.toolDisplay !== 'detailed') {
        json(res, 422, { code: 'invalid-tool-display', message: '工具调用显示方式无效' })
        return true
      }
      store.setSetting('tool_display', body.toolDisplay)
      store.audit('settings.updated', { actor: 'link', instanceId: link.instance_id, sessionId: link.session_id, detail: { keys: ['tool_display'] } })
      hub.broadcastSettings()
      json(res, 200, { ok: true, toolDisplay: body.toolDisplay })
      return true
    }
    if (rest === '/uploads/init' && req.method === 'POST') {
      try {
        const body = await readJson(req, 64 * 1024)
        const result = await hub.beginUpload(token, body)
        json(res, 200, { ok: true, ...result })
        return true
      } catch (error) { json(res, bodyErrorStatus(error), errorPayload(error)); return true }
    }
    const uploadMatch = /^\/uploads\/([0-9a-f-]{36})(?:\/(finish|cancel))?$/.exec(rest)
    if (uploadMatch) {
      const id = uploadMatch[1]
      try {
        if (req.method === 'POST' && !uploadMatch[2]) {
          const offset = Number(url.searchParams.get('offset') ?? '0')
          const data = await readBody(req, 1024 * 1024)
          if (data.length === 0) { json(res, 400, { code: 'empty_chunk', message: 'Empty chunk' }); return true }
          const result = await hub.uploadChunk(token, id, offset, data)
          json(res, 200, { ok: true, ...result })
        } else if (req.method === 'POST' && uploadMatch[2] === 'finish') {
          const result = await hub.finishUpload(token, id)
          json(res, 200, { ok: true, ...result })
        } else if (req.method === 'POST' && uploadMatch[2] === 'cancel') {
          await hub.cancelUpload(token, id)
          json(res, 200, { ok: true })
        } else if (req.method === 'DELETE') {
          await hub.cancelUpload(token, id)
          json(res, 200, { ok: true })
        } else json(res, 405, { code: 'method_not_allowed', message: 'Method not allowed' })
      } catch (error) { json(res, bodyErrorStatus(error), errorPayload(error)) }
      return true
    }
    const attachMatch = /^\/attachments\/(.+)$/.exec(rest)
    if (attachMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      let streamId
      let headersStarted = false
      try {
        const attachmentId = decodeURIComponent(attachMatch[1])
        const kindHint = url.searchParams.get('kind') === 'image' ? 'image' : 'file'
        const meta = await hub.openAttachment(token, attachmentId, kindHint)
        if (!meta || typeof meta.streamId !== 'string') { json(res, 404, { code: 'not_found', message: 'Attachment not found' }); return true }
        streamId = meta.streamId
        const kind = meta.kind === 'image' && meta.mediaType?.startsWith('image/') ? 'image' : 'file'
        res.writeHead(200, {
          'content-type': kind === 'image' ? meta.mediaType : 'application/octet-stream',
          'content-length': Number(meta.totalBytes) || 0, 'content-disposition': contentDisposition(kind, meta.name ?? 'attachment'),
          'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
        })
        headersStarted = true
        if (req.method === 'HEAD') {
          res.end()
        } else {
          let offset = 0
          while (true) {
            const chunk = await hub.readAttachmentChunk(token, streamId, offset)
            if (!chunk || typeof chunk.dataBase64 !== 'string') throw Object.assign(new Error('Attachment stream ended unexpectedly'), { code: 'stream_error' })
            const data = Buffer.from(chunk.dataBase64, 'base64')
            if (data.length > 0) {
              if (!res.write(data)) await new Promise(resolveDrain => res.once('drain', resolveDrain))
            }
            offset = Number(chunk.nextOffset ?? offset + data.length)
            if (chunk.done === true) break
            if (data.length === 0) throw Object.assign(new Error('Attachment stream stalled'), { code: 'stream_error' })
          }
          res.end()
        }
      } catch (error) {
        if (!headersStarted) json(res, bodyErrorStatus(error), errorPayload(error))
        else try { res.destroy() } catch {}
      } finally {
        if (streamId) await hub.closeAttachment(token, streamId)
      }
      return true
    }
    if (req.method === 'GET' && rest === '/meta') {
      const online = hub.instanceOnline(link.instance_id)
      json(res, 200, { ok: true, sessionId: link.session_id, title: link.title, online, generation: link.generation })
      return true
    }
    return false
  }

  async function handler(req, res) {
    const started = Date.now()
    const url = new URL(req.url ?? '/', 'http://relay.local')
    res.on('finish', () => logAccess(req, res.statusCode, started))
    try {
      if (url.pathname === '/healthz') {
        json(res, 200, { ok: true, service: 'dsh-bark-reminder-relay' })
        return
      }
      if (url.pathname === '/' || url.pathname === '/admin' || url.pathname === '/admin/') {
        if (req.method !== 'GET' && req.method !== 'HEAD') { json(res, 405, { code: 'method_not_allowed' }); return }
        if (url.pathname === '/' && adminSessionFromRequest(req, { touch: false })) { redirect(res, '/admin/', 302); return }
        if (url.pathname === '/' && req.method === 'GET') {
          const file = join(publicDir, 'admin', 'index.html')
          html(res, 200, (await import('node:fs')).readFileSync(file, 'utf8'))
          return
        }
        if (url.pathname === '/admin') { redirect(res, '/admin/', 301); return }
        const file = join(publicDir, 'admin', 'index.html')
        html(res, 200, (await import('node:fs')).readFileSync(file, 'utf8'))
        return
      }
      if (url.pathname.startsWith('/admin/assets/')) {
        serveStatic(req, res, url.pathname.slice(1), { cache: true })
        return
      }
      if (url.pathname === '/admin/favicon.svg') { serveStatic(req, res, 'admin/assets/favicon.svg', { cache: true }); return }
      if (url.pathname.startsWith('/admin/api/')) { await handleAdminApi(req, res, url); return }
      if (url.pathname.startsWith('/relay/')) {
        if (await handleRelayHttp(req, res, url)) return
        // Do not reflect arbitrary relay paths. A known session page path is handled above.
        if (/^\/relay\/[A-Za-z0-9_-]+$/.test(url.pathname)) {
          const file = join(publicDir, 'relay', 'invalid.html')
          html(res, 404, (await import('node:fs')).readFileSync(file, 'utf8'))
          return
        }
        json(res, 404, { code: 'not_found', message: 'Not found' })
        return
      }
      // Tiny inline favicon without touching the filesystem.
      if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return }
      json(res, 404, { code: 'not_found', message: 'Not found' })
    } catch (error) {
      console.error(JSON.stringify({ at: new Date().toISOString(), kind: 'error', path: url.pathname, message: error?.message ?? String(error) }))
      if (!res.headersSent) json(res, bodyErrorStatus(error), errorPayload(error))
      else try { res.end() } catch {}
    }
  }

  const server = http.createServer((req, res) => { void handler(req, res) })

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://relay.local')
    let pathMatch
    if (url.pathname === '/relay/_plugin/ws') {
      pluginWss.handleUpgrade(req, socket, head, (ws) => hub.handlePluginConnection(ws, req))
      return
    }
    if (url.pathname === '/admin/api/live') {
      if (!checkOrigin(req)) { socketUpgradeError(socket, 403, 'Forbidden'); return }
      const session = adminSessionFromRequest(req)
      if (!session) { socketUpgradeError(socket, 401, 'Unauthorized'); return }
      adminWss.handleUpgrade(req, socket, head, (ws) => {
        ws.isAlive = true
        ws.on('pong', () => { ws.isAlive = true })
        hub.attachAdmin(ws, session)
      })
      return
    }
    pathMatch = /^\/relay\/([A-Za-z0-9_-]{16,128})\/ws$/.exec(url.pathname)
    if (pathMatch) {
      const token = pathMatch[1]
      const link = store.getLinkByToken(token)
      const instance = link ? store.getInstance(link.instance_id) : undefined
      if (!link || link.disabled_at !== null || !instance || instance.status !== 'active') {
        socketUpgradeError(socket, 410, 'Gone')
        return
      }
      browserWss.handleUpgrade(req, socket, head, (ws) => hub.attachBrowser(ws, token, req))
      return
    }
    socketUpgradeError(socket, 404, 'Not Found')
  })

  const heartbeat = setInterval(() => {
    hub.heartbeat()
    for (const ws of adminWss.clients) {
      if (ws.isAlive === false) { try { ws.terminate() } catch {}; continue }
      ws.isAlive = false; try { ws.ping() } catch {}
    }
  }, 25_000)
  heartbeat.unref?.()

  const statsTimer = setInterval(() => hub.broadcastAdmin(), 5000)
  statsTimer.unref?.()

  async function close() {
    clearInterval(heartbeat)
    clearInterval(statsTimer)
    if (hub._adminTimer) clearTimeout(hub._adminTimer)
    for (const upload of hub.uploads.values()) { clearTimeout(upload.timer); hub.uploads.delete(upload.id) }
    for (const wss of [adminWss, browserWss, pluginWss]) {
      for (const ws of wss.clients) { try { ws.terminate() } catch {} }
      wss.close()
    }
    await new Promise(resolveClose => server.close(() => resolveClose()))
    store.close()
  }

  function listen(port = options.port ?? 8787, host = options.host ?? '0.0.0.0') {
    return new Promise((resolveListen, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        const address = server.address()
        resolveListen({ port: typeof address === 'object' ? address.port : port, host })
      })
    })
  }

  return { server, hub, store, masterKey, close, listen, publicDir, adminWss, browserWss, pluginWss }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const app = createRelayServer({
    dataDir: process.env.DATA_DIR || join(process.cwd(), 'data'),
    port: Number(process.env.PORT || 8787),
    host: process.env.HOST || '0.0.0.0',
  })
  app.listen().then(({ port }) => {
    console.log(JSON.stringify({ at: new Date().toISOString(), kind: 'startup', port, version: VERSION }))
    if (!app.store.getAdmin()) {
      console.log(JSON.stringify({ at: new Date().toISOString(), kind: 'bootstrap', message: 'Administrator not initialized. Run `npm run cli -- bootstrap` inside the relay container to obtain the one-time setup code.' }))
    }
  }).catch((error) => { console.error(error); process.exitCode = 1 })
  const shutdown = () => { app.close().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref() }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}
