import http from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server'
import { WebSocketServer } from 'ws'
import {
  ensureDataDir, normalizeCode, randomToken, safeEqual,
} from './crypto.js'
import { Store } from './db.js'
import { DISPLAY_MODES, RelayHub } from './hub.js'
import { generateInstanceId, isSessionToken, normalizeSessionToken } from './ids.js'
import { redactAccessPath } from './access-log.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const DEFAULT_PUBLIC_DIR = resolve(__dirname, '..', 'public')
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const ACCOUNT_COOKIE = 'dsh_relay_session'
const DEFAULT_ADMIN_USERNAME = 'chofu'
const ADMIN_USERNAME_MAX = 32
const ACCOUNT_IDLE_MS = 30 * 24 * 60 * 60 * 1000
const ACCOUNT_ABSOLUTE_MS = 90 * 24 * 60 * 60 * 1000
const JSON_LIMIT = 1024 * 1024
const PASSKEY_FLOW_TTL_MS = 5 * 60_000
const PASSKEY_FLOW_LIMIT = 200
const MAX_ADMIN_PASSKEYS = 20
const APP_VIEW_PATHS = new Set(['/new', '/instances', '/keys', '/links', '/storage', '/audit', '/settings'])
const SESSION_PRELOAD_PATHS = [
  '/relay/assets/session.js',
  '/relay/assets/local-cache.js',
  '/relay/assets/theme.js',
  '/relay/assets/viewport.js',
  '/relay/assets/stats.js',
  '/relay/assets/blockers.js',
  '/relay/assets/markdown.js',
  '/relay/assets/vendor/marked.esm.js',
  '/relay/assets/vendor/marked-cjk-friendly.esm.js',
]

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
    at: new Date().toISOString(), kind: 'access', method: req.method, path: redactAccessPath(req.url ?? '/'),
    status, durationMs: Date.now() - started, ip, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 180),
  }))
}

const compressionCache = new Map()

function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''))
}

function encodePayload(req, payload, { cache = false } = {}) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  if (!acceptsGzip(req) || body.length < 1024) return { body, encoding: null }
  if (!cache) return { body: gzipSync(body), encoding: 'gzip' }
  const key = createHash('sha256').update(body).digest('base64url')
  let compressed = compressionCache.get(key)
  if (!compressed) {
    compressed = gzipSync(body)
    if (compressionCache.size >= 200) compressionCache.delete(compressionCache.keys().next().value)
    compressionCache.set(key, compressed)
  }
  return { body: compressed, encoding: 'gzip' }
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

function html(req, res, status, body, headers = {}) {
  if (res.writableEnded) return
  const encoded = encodePayload(req, body)
  const responseHeaders = {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
    'content-length': encoded.body.length, vary: 'Accept-Encoding', ...headers,
  }
  if (encoded.encoding) responseHeaders['content-encoding'] = encoded.encoding
  res.writeHead(status, responseHeaders)
  if (req.method === 'HEAD') res.end()
  else res.end(encoded.body)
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
  return parseCookies(req.headers.cookie)[ACCOUNT_COOKIE]
}

function makeCookie(token, secure = true) {
  return `${ACCOUNT_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(ACCOUNT_ABSOLUTE_MS / 1000)}${secure ? '; Secure' : ''}`
}

function clearCookie(secure = true) {
  return `${ACCOUNT_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`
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
    case 'bad-request': case 'note-too-long': case 'note-disabled': return 400
    case 'approval-not-pending': return 404
    case 'not_found': return 404
    case 'pending': case 'invalid_state': case 'offset_mismatch': case 'apply_failed': return 409
    case 'plugin_outdated': return 409
    case 'revoked': case 'link_disabled': return 410
    case 'too_large': case 'chunk_too_large': return 413
    case 'offline': case 'unavailable': return 503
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

function parseAdminUsername(value) {
  const username = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!username) return { error: '管理员名称不能为空' }
  if ([...username].length > ADMIN_USERNAME_MAX) return { error: `管理员名称不能超过 ${ADMIN_USERNAME_MAX} 个字符` }
  return { username }
}

/**
 * Create the HTTP/WebSocket relay application.
 * @param {{dataDir:string, publicDir?:string, port?:number, host?:string}} options
 */
export function createRelayServer(options) {
  const dataDir = resolve(options.dataDir)
  ensureDataDir(dataDir)
  const publicDir = resolve(options.publicDir ?? DEFAULT_PUBLIC_DIR)
  const store = new Store(dataDir)
  const startedAt = Date.now()
  const loginAttempts = new Map()
  const enrollAttempts = new Map()
  const passkeyFlows = new Map()
  const adminWss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 })
  const browserWss = new WebSocketServer({
    noServer: true, maxPayload: 2 * 1024 * 1024, perMessageDeflate: { threshold: 1024 },
  })
  const pluginWss = new WebSocketServer({
    noServer: true, maxPayload: 4 * 1024 * 1024, perMessageDeflate: { threshold: 1024 },
  })

  function secureCookies() {
    try { return new URL(store.getSetting('public_url')).protocol === 'https:' } catch { return true }
  }

  function clientIp(req) {
    const forwarded = req.headers['x-forwarded-for']
    if (Array.isArray(forwarded)) return forwarded[0]
    return String(forwarded ?? req.socket.remoteAddress ?? '').split(',')[0].trim()
  }

  function currentAdminUsername() {
    return store.getAdminAccount()?.username ?? DEFAULT_ADMIN_USERNAME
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
    const cache = store.sessionCacheStats()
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
        cachedSessions: cache.sessions, cachedMessages: cache.messages, cachedBytes: cache.bytes,
      },
      instances, links,
      activeRooms: runtime.activeRooms.map(room => ({ ...room, url: `${hub.publicBase()}/s/${room.token}` })),
      uploads: runtime.uploads,
      admin: { passkeyCount: store.countAdminPasskeys(), username: currentAdminUsername() },
    }
    return overview
  }

  const hub = new RelayHub({ store, getAdminOverview: adminOverview })
  if (hub.snapshotRuntime().onlinePlugins === undefined) {
    // Kept for clarity: online counts are computed from activeRooms below.
  }

  const assetVersions = new Map()

  function assetVersion(full) {
    const stat = statSync(full)
    const cached = assetVersions.get(full)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.version
    const version = createHash('sha256').update(readFileSync(full)).digest('base64url').slice(0, 12)
    assetVersions.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, version })
    return version
  }

  function assetFile(pathOnly) {
    const full = resolve(publicDir, String(pathOnly).replace(/^\/+/, ''))
    if (!full.startsWith(publicDir + sep) && full !== publicDir) return null
    return full
  }

  function versionedAssetUrl(value) {
    const pathOnly = String(value).split('?')[0]
    if (!pathOnly.startsWith('/relay/assets/') && !pathOnly.startsWith('/admin/assets/')) return String(value)
    const full = assetFile(pathOnly)
    if (!full) return String(value)
    try { return `${pathOnly}?v=${assetVersion(full)}` } catch { return String(value) }
  }

  function versionedSpecifier(fromFile, specifier) {
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const target = resolve(dirname(fromFile), specifier)
      if (!target.startsWith(publicDir + sep)) return specifier
      try { return `${specifier}?v=${assetVersion(target)}` } catch { return specifier }
    }
    return versionedAssetUrl(specifier)
  }

  function rewriteModuleImports(source, fromFile) {
    const withSpecifiers = source.replace(
      /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]+)\2/g,
      (whole, prefix, quote, specifier) => {
        const versioned = versionedSpecifier(fromFile, specifier)
        return versioned === specifier ? whole : `${prefix}${quote}${versioned}${quote}`
      },
    )
    return withSpecifiers.replace(
      /(['"])(\/(?:relay|admin)\/assets\/[^'"?]+)(?:\?[^'"]*)?\1/g,
      (_whole, quote, pathOnly) => `${quote}${versionedAssetUrl(pathOnly)}${quote}`,
    )
  }

  function versionHtmlAssets(source) {
    return source.replace(
      /(\b(?:href|src)=")(\/(?:admin|relay)\/assets\/[^"?#]+)(?:\?[^"#]*)?"/g,
      (_whole, attribute, pathOnly) => `${attribute}${versionedAssetUrl(pathOnly)}"`,
    )
  }

  function appShellHtml({ session, preloadSession = false } = {}) {
    const boot = {
      setupRequired: !store.hasAdminPasskeys(),
      authenticated: Boolean(session),
      passkeyCount: store.countAdminPasskeys(),
      username: currentAdminUsername(),
      publicUrl: hub.publicBase(),
      version: VERSION,
      assets: { session: versionedAssetUrl('/relay/assets/session.js') },
    }
    if (session) {
      boot.csrf = session.csrf
      boot.role = store.getAdminAccount()?.role ?? 'admin'
    }
    let body = readFileSync(join(publicDir, 'admin', 'index.html'), 'utf8')
    body = versionHtmlAssets(body)
    const bootJson = JSON.stringify(boot)
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029')
    body = body.replace('<!--relay-boot-->', () => `<script id="relayBoot" type="application/json">${bootJson}</script>`)
    const preloads = preloadSession
      ? SESSION_PRELOAD_PATHS.map(path => `<link rel="modulepreload" href="${versionedAssetUrl(path)}">`).join('')
      : ''
    body = body.replace('<!--relay-preload-->', () => preloads)
    return body
  }

  function serveApp(req, res, status = 200, options = {}) {
    html(req, res, status, appShellHtml(options))
  }

  function storageOverview() {
    const rows = store.listSessionSnapshots()
    const grouped = new Map()
    for (const row of rows) {
      let group = grouped.get(row.instance_id)
      if (!group) {
        group = { sessions: [], bytes: 0, messageCount: 0, lastUpdatedAt: null }
        grouped.set(row.instance_id, group)
      }
      group.sessions.push({
        sessionId: row.session_id,
        title: row.title || 'DSH 会话',
        bytes: Number(row.bytes) || 0,
        messageCount: Number(row.message_count) || 0,
        oldestSeq: row.oldest_seq === null || row.oldest_seq === undefined ? null : Number(row.oldest_seq),
        reachedStart: row.reached_start === 1,
        updatedAt: row.updated_at,
      })
      group.bytes += Number(row.bytes) || 0
      group.messageCount += Number(row.message_count) || 0
      group.lastUpdatedAt = Math.max(group.lastUpdatedAt ?? 0, Number(row.updated_at) || 0) || null
    }
    const instances = store.listInstances().map(instance => {
      const group = grouped.get(instance.id) ?? { sessions: [], bytes: 0, messageCount: 0, lastUpdatedAt: null }
      return {
        id: instance.id,
        label: instance.label,
        status: instance.status,
        online: hub.instanceOnline(instance.id),
        sessionCount: group.sessions.length,
        messageCount: group.messageCount,
        bytes: group.bytes,
        lastUpdatedAt: group.lastUpdatedAt,
        sessions: group.sessions.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0)),
      }
    }).sort((left, right) => right.bytes - left.bytes || String(left.label).localeCompare(String(right.label)))
    let db = { path: '', bytes: 0, exists: false }
    try { db = store.databaseInfo() } catch {}
    return { total: store.sessionCacheStats(), database: db, instances }
  }

  function adminSessionFromRequest(req, { touch = true } = {}) {
    const token = adminCookie(req)
    const session = store.getAdminSession(token)
    if (!session) return undefined
    if (touch) store.touchAdminSession(session.token_hash, Date.now(), ACCOUNT_IDLE_MS)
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

  function passkeySite(req) {
    const originHeader = typeof req?.headers?.origin === 'string' ? req.headers.origin : ''
    if (originHeader && checkOrigin(req)) {
      try {
        const url = new URL(originHeader)
        if (url.protocol === 'https:' || url.protocol === 'http:') return { origin: url.origin, rpID: url.hostname }
      } catch {}
    }
    const value = normalizePublicUrl(store.getSetting('public_url'))
    if (!value) return null
    try {
      const url = new URL(value)
      return { origin: url.origin, rpID: url.hostname }
    } catch { return null }
  }

  function passkeyTransports(row) {
    try {
      const value = JSON.parse(row.transports)
      return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []
    } catch { return [] }
  }

  function publicPasskey(row) {
    return {
      id: row.id,
      name: row.name,
      transports: passkeyTransports(row),
      aaguid: row.aaguid,
      deviceType: row.device_type,
      backedUp: row.backed_up === 1,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    }
  }

  function rememberPasskeyFlow(kind, challenge, site, username) {
    const now = Date.now()
    for (const [id, flow] of passkeyFlows) if (flow.expiresAt <= now) passkeyFlows.delete(id)
    while (passkeyFlows.size >= PASSKEY_FLOW_LIMIT) passkeyFlows.delete(passkeyFlows.keys().next().value)
    const flowId = randomToken(18)
    passkeyFlows.set(flowId, { kind, challenge, expiresAt: now + PASSKEY_FLOW_TTL_MS, site, username })
    return flowId
  }

  function takePasskeyFlow(flowId, kind) {
    const id = String(flowId ?? '')
    const flow = passkeyFlows.get(id)
    passkeyFlows.delete(id)
    if (!flow || flow.kind !== kind || flow.expiresAt <= Date.now()) return undefined
    return flow
  }

  function authGate(ip) {
    let attempt = loginAttempts.get(ip)
    if (!attempt || Date.now() > attempt.resetAt) {
      attempt = { count: 0, resetAt: Date.now() + 15 * 60_000 }
      loginAttempts.set(ip, attempt)
    }
    return attempt
  }

  function noteLoginFailure(ip, reason) {
    authGate(ip).count += 1
    store.audit('admin.login_failed', { actor: 'anonymous', detail: { ip, reason } })
  }

  async function registrationOptions(site, username) {
    if (!site) throw Object.assign(new Error('无法确定当前访问地址，无法创建通行密钥'), { code: 'invalid_public_url' })
    return await generateRegistrationOptions({
      rpName: 'DSH Relay Server',
      rpID: site.rpID,
      userName: username,
      userDisplayName: username,
      userID: Buffer.from(store.getOrCreateAdminUserId(), 'utf8'),
      timeout: 120_000,
      attestationType: 'none',
      excludeCredentials: store.listAdminPasskeys().map(row => ({
        id: row.id, transports: passkeyTransports(row),
      })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    })
  }

  async function authenticationOptions(site) {
    if (!site) throw Object.assign(new Error('无法确定当前访问地址，无法使用通行密钥'), { code: 'invalid_public_url' })
    return await generateAuthenticationOptions({
      rpID: site.rpID,
      timeout: 120_000,
      allowCredentials: store.listAdminPasskeys().map(row => ({
        id: row.id, transports: passkeyTransports(row),
      })),
      userVerification: 'required',
    })
  }

  async function verifyRegistration(response, challenge, { name, site }) {
    if (!site) throw Object.assign(new Error('无法确定当前访问地址，无法验证通行密钥'), { code: 'invalid_public_url' })
    const verification = await verifyRegistrationResponse({
      response, expectedChallenge: challenge, expectedOrigin: site.origin, expectedRPID: site.rpID,
    })
    if (!verification.verified || !verification.registrationInfo) {
      throw Object.assign(new Error('通行密钥验证失败，请重试'), { code: 'verification_failed' })
    }
    const info = verification.registrationInfo
    const credential = info.credential
    if (!credential?.id || !credential.publicKey) {
      throw Object.assign(new Error('通行密钥数据不完整'), { code: 'verification_failed' })
    }
    const transports = Array.isArray(credential.transports)
      ? credential.transports
      : Array.isArray(response?.response?.transports) ? response.response.transports : []
    const saved = store.addAdminPasskey({
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports,
      aaguid: info.aaguid,
      name,
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
    })
    return { passkey: saved, deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp }
  }

  async function handleAdminApi(req, res, url) {
    const path = url.pathname
    const method = req.method ?? 'GET'

    if (path === '/admin/api/bootstrap-state' && method === 'GET') {
      const session = adminSessionFromRequest(req, { touch: false })
      return json(res, 200, {
        setupRequired: !store.hasAdminPasskeys(), authenticated: Boolean(session),
        passkeyCount: store.countAdminPasskeys(), username: currentAdminUsername(),
        publicUrl: hub.publicBase(), version: VERSION,
      })
    }

    if (path === '/admin/api/setup/passkey/options' && method === 'POST') {
      if (store.hasAdminPasskeys()) return json(res, 409, { code: 'already-setup', message: '管理员已经初始化' })
      if (!checkOrigin(req)) return json(res, 403, { code: 'origin', message: '来源校验失败' })
      const ip = clientIp(req)
      if (authGate(ip).count >= 12) return json(res, 429, { code: 'rate_limited', message: '尝试过于频繁，请稍后再试' })
      const body = await readJson(req)
      const code = normalizeCode(body.code)
      const expected = normalizeCode(store.getMeta('bootstrap_code'))
      if (!expected || !safeEqual(code, expected)) {
        authGate(ip).count += 1
        store.audit('admin.setup_failed', { actor: 'anonymous', detail: { ip } })
        return json(res, 403, { code: 'invalid-code', message: '初始化码不正确' })
      }
      const requested = body.username === undefined ? currentAdminUsername() : body.username
      const parsed = parseAdminUsername(requested)
      if (parsed.error) return json(res, 422, { code: 'invalid-username', message: parsed.error })
      try {
        const site = passkeySite(req)
        const options = await registrationOptions(site, parsed.username)
        const flowId = rememberPasskeyFlow('setup', options.challenge, site, parsed.username)
        return json(res, 200, { flowId, options })
      } catch (error) {
        return json(res, 500, errorPayload(error))
      }
    }

    if (path === '/admin/api/setup/passkey/verify' && method === 'POST') {
      if (store.hasAdminPasskeys()) return json(res, 409, { code: 'already-setup', message: '管理员已经初始化' })
      if (!checkOrigin(req)) return json(res, 403, { code: 'origin', message: '来源校验失败' })
      const body = await readJson(req)
      const flow = takePasskeyFlow(body.flowId, 'setup')
      if (!flow) return json(res, 400, { code: 'invalid-flow', message: '注册请求已过期，请重新开始' })
      const ip = clientIp(req)
      try {
        await verifyRegistration(body.response, flow.challenge, { name: '管理员通行密钥', site: flow.site })
      } catch (error) {
        store.audit('admin.setup_failed', { actor: 'anonymous', detail: { ip } })
        return json(res, 400, { code: error.code ?? 'verification_failed', message: error.message ?? '通行密钥验证失败，请重试' })
      }
      let account
      try {
        account = store.setAdminUsername(flow.username ?? currentAdminUsername())
      } catch (error) {
        return json(res, 409, { code: error.code ?? 'username-taken', message: error.message ?? '管理员名称无法使用' })
      }
      const csrf = randomToken(24)
      const session = store.createAdminSession({ csrf, ip, userAgent: req.headers['user-agent'], idleMs: ACCOUNT_IDLE_MS, absoluteMs: ACCOUNT_ABSOLUTE_MS })
      store.audit('admin.created', { actor: 'admin', detail: { ip, username: account.username } })
      loginAttempts.delete(ip)
      hub.broadcastAdmin()
      return json(res, 200, {
        ok: true, csrf: session.csrf, passkeyCount: store.countAdminPasskeys(),
        username: account.username, role: 'admin',
      }, { 'set-cookie': makeCookie(session.token, secureCookies()) })
    }

    if (path === '/admin/api/login/passkey/options' && method === 'POST') {
      const ip = clientIp(req)
      if (authGate(ip).count >= 12) return json(res, 429, { code: 'rate_limited', message: '尝试过于频繁，请稍后再试' })
      if (!checkOrigin(req)) return json(res, 403, { code: 'origin', message: '来源校验失败' })
      if (!store.hasAdminPasskeys()) return json(res, 409, { code: 'setup-required', message: '请先完成初始化' })
      const body = await readJson(req)
      const username = typeof body.username === 'string' ? body.username.trim() : ''
      const account = store.getAdminAccount()
      if (!username || !account || account.username !== username) {
        noteLoginFailure(ip, 'username')
        return json(res, 401, { code: 'invalid-credentials', message: '管理员名称不存在' })
      }
      try {
        const site = passkeySite(req)
        const options = await authenticationOptions(site)
        const flowId = rememberPasskeyFlow('login', options.challenge, site, account.username)
        return json(res, 200, { flowId, options })
      } catch (error) {
        return json(res, 500, errorPayload(error))
      }
    }

    if (path === '/admin/api/login/passkey/verify' && method === 'POST') {
      const ip = clientIp(req)
      if (authGate(ip).count >= 12) return json(res, 429, { code: 'rate_limited', message: '尝试过于频繁，请稍后再试' })
      if (!checkOrigin(req)) return json(res, 403, { code: 'origin', message: '来源校验失败' })
      if (!store.hasAdminPasskeys()) return json(res, 409, { code: 'setup-required', message: '请先完成初始化' })
      const body = await readJson(req)
      const flow = takePasskeyFlow(body.flowId, 'login')
      if (!flow) return json(res, 400, { code: 'invalid-flow', message: '登录请求已过期，请重新尝试' })
      const response = body.response
      const row = response && typeof response.id === 'string' ? store.getAdminPasskey(response.id) : undefined
      if (!row) {
        noteLoginFailure(ip, 'passkey')
        return json(res, 401, { code: 'invalid-credentials', message: '通行密钥无效或尚未注册' })
      }
      const site = flow.site
      let verification
      try {
        verification = await verifyAuthenticationResponse({
          response,
          expectedChallenge: flow.challenge,
          expectedOrigin: site?.origin ?? '',
          expectedRPID: site?.rpID ?? '',
          credential: {
            id: row.id,
            publicKey: Buffer.from(row.public_key, 'base64url'),
            counter: Number(row.counter) || 0,
            transports: passkeyTransports(row),
          },
        })
      } catch { verification = { verified: false } }
      if (!verification.verified) {
        noteLoginFailure(ip, 'passkey')
        return json(res, 401, { code: 'invalid-credentials', message: '通行密钥验证失败，请重试' })
      }
      store.updateAdminPasskeyUsage(row.id, { counter: verification.authenticationInfo.newCounter })
      loginAttempts.delete(ip)
      const csrf = randomToken(24)
      const account = store.getAdminAccount()
      const session = store.createAdminSession({ csrf, ip, userAgent: req.headers['user-agent'], idleMs: ACCOUNT_IDLE_MS, absoluteMs: ACCOUNT_ABSOLUTE_MS })
      store.audit('admin.logged_in', { actor: 'admin', detail: { ip, passkeyId: row.id } })
      return json(res, 200, {
        ok: true, csrf: session.csrf, passkeyCount: store.countAdminPasskeys(),
        username: account?.username ?? currentAdminUsername(), role: account?.role ?? 'admin',
      }, { 'set-cookie': makeCookie(session.token, secureCookies()) })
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
      const account = store.getAdminAccount()
      return json(res, 200, {
        authenticated: true, csrf: session.csrf, passkeyCount: store.countAdminPasskeys(),
        username: account?.username ?? currentAdminUsername(), role: account?.role ?? 'admin',
      })
    }

    if (path === '/admin/api/account/rename' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const parsed = parseAdminUsername(body.username)
      if (parsed.error) return json(res, 422, { code: 'invalid-username', message: parsed.error })
      const account = store.getAdminAccount()
      if (!account) return json(res, 409, { code: 'no-admin', message: '管理员账号尚未初始化' })
      if (account.username === parsed.username) return json(res, 200, { ok: true, username: parsed.username })
      try {
        store.setAdminUsername(parsed.username)
      } catch (error) {
        return json(res, 409, { code: error.code ?? 'username-taken', message: error.message ?? '管理员名称无法使用' })
      }
      store.audit('admin.renamed', { actor: 'admin', detail: { from: account.username, to: parsed.username } })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true, username: parsed.username })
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

    if (path === '/admin/api/instances/delete' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const id = String(body.id ?? '')
      const instance = store.getInstance(id)
      if (!instance) return json(res, 404, { code: 'not_found', message: '实例不存在' })
      const tokens = store.listLinks().filter(item => item.instance_id === id).map(item => item.token)
      store.deleteInstance(id)
      hub.closeInstance(id, 4005, 'deleted')
      for (const token of tokens) hub.closeRoom(token, 4001, 'instance_deleted')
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
    if (path === '/admin/api/keys/delete' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const result = store.deleteEnrollmentKey(String(body.id ?? ''))
      if (!result.ok) {
        return json(res, result.code === 'key_used' ? 409 : 404, result.code === 'key_used'
          ? { code: 'key_used', message: '已使用的连接密钥不能单独删除，请删除对应的 DSH 实例' }
          : { code: 'not_found', message: '密钥不存在' })
      }
      hub.broadcastAdmin()
      return json(res, 200, { ok: true })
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
        transcript_view: hub.displayMode(),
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
      if (body.transcript_view !== undefined) {
        if (!DISPLAY_MODES.includes(body.transcript_view)) {
          return json(res, 422, { code: 'invalid-transcript-view', message: '工作步骤展示方式无效' })
        }
        updates.transcript_view = body.transcript_view
      }
      for (const [key, value] of Object.entries(updates)) store.setSetting(key, value)
      store.audit('settings.updated', { actor: 'admin', detail: { keys: Object.keys(updates) } })
      hub.broadcastAdmin()
      hub.broadcastSettings()
      return json(res, 200, { ok: true, settings: {
        public_url: hub.publicBase(), enrollment_ttl_minutes: Number(store.getSetting('enrollment_ttl_minutes')),
        upload_ttl_seconds: Number(store.getSetting('upload_ttl_seconds')),
        transcript_view: hub.displayMode(),
      } })
    }

    if (path === '/admin/api/storage' && method === 'GET') {
      if (!requireAdmin(req, res)) return
      return json(res, 200, storageOverview())
    }

    if (path === '/admin/api/storage/clear' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const all = body.all === true
      const instanceId = body.instanceId === undefined || body.instanceId === null ? null : String(body.instanceId)
      const sessionId = body.sessionId === undefined || body.sessionId === null ? null : String(body.sessionId)
      if (!all && !instanceId) return json(res, 422, { code: 'invalid-scope', message: '请指定要清理的实例或会话缓存' })
      if (instanceId && !store.getInstance(instanceId)) return json(res, 404, { code: 'not_found', message: '实例不存在' })
      if (sessionId && !instanceId) return json(res, 422, { code: 'invalid-scope', message: '清理单个会话缓存时需要提供实例' })
      const result = store.clearSessionSnapshots(all ? {} : { instanceId, sessionId })
      store.audit('session_cache.cleared', {
        actor: 'admin', instanceId: all ? null : instanceId, sessionId: sessionId ?? null,
        detail: { all, removed: result.removed, bytes: result.bytes },
      })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true, removed: result.removed, bytes: result.bytes })
    }

    if (path === '/admin/api/remote/catalog' && method === 'GET') {
      if (!requireAdmin(req, res)) return
      const instanceId = String(url.searchParams.get('instanceId') ?? '')
      if (!instanceId) return json(res, 422, { code: 'bad_request', message: '请选择 DSH 实例' })
      try {
        return json(res, 200, { ok: true, ...await hub.remoteCatalog(instanceId) })
      } catch (error) {
        return json(res, bodyErrorStatus(error), errorPayload(error))
      }
    }

    if (path === '/admin/api/remote/open' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      try {
        const link = await hub.remoteSessionLink(String(body.instanceId ?? ''), String(body.sessionId ?? ''), String(body.title ?? ''))
        return json(res, 200, { ok: true, ...link })
      } catch (error) {
        return json(res, bodyErrorStatus(error), errorPayload(error))
      }
    }

    if (path === '/admin/api/remote/create' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      try {
        const result = await hub.createRemoteSession(String(body.instanceId ?? ''), String(body.workspaceId ?? ''), {
          permissionPreset: body.permissionPreset,
          model: body.model,
        })
        return json(res, 200, { ok: true, ...result })
      } catch (error) {
        return json(res, bodyErrorStatus(error), errorPayload(error))
      }
    }

    if (path === '/admin/api/passkeys' && method === 'GET') {
      if (!requireAdmin(req, res)) return
      return json(res, 200, { passkeys: store.listAdminPasskeys().map(publicPasskey) })
    }

    if (path === '/admin/api/passkeys/options' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      if (store.countAdminPasskeys() >= MAX_ADMIN_PASSKEYS) {
        return json(res, 409, { code: 'too-many-passkeys', message: '通行密钥数量已达上限' })
      }
      try {
        const site = passkeySite(req)
        const options = await registrationOptions(site, currentAdminUsername())
        const flowId = rememberPasskeyFlow('register', options.challenge, site)
        return json(res, 200, { flowId, options })
      } catch (error) {
        return json(res, 500, errorPayload(error))
      }
    }

    if (path === '/admin/api/passkeys' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const flow = takePasskeyFlow(body.flowId, 'register')
      if (!flow) return json(res, 400, { code: 'invalid-flow', message: '注册请求已过期，请重新开始' })
      const name = cleanLabel(body.name) ?? `通行密钥 ${store.countAdminPasskeys() + 1}`
      try {
        const { passkey } = await verifyRegistration(body.response, flow.challenge, { name, site: flow.site })
        store.audit('admin.passkey_added', { actor: 'admin', detail: { id: passkey.id, name } })
        hub.broadcastAdmin()
        return json(res, 200, { ok: true, passkeys: store.listAdminPasskeys().map(publicPasskey) })
      } catch (error) {
        return json(res, 400, { code: error.code ?? 'verification_failed', message: error.message ?? '通行密钥验证失败，请重试' })
      }
    }

    if (path === '/admin/api/passkeys/rename' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const name = cleanLabel(body.name, 80)
      if (!name) return json(res, 422, { code: 'invalid-name', message: '请输入通行密钥名称' })
      const row = store.getAdminPasskey(String(body.id ?? ''))
      if (!row) return json(res, 404, { code: 'not_found', message: '通行密钥不存在' })
      store.renameAdminPasskey(row.id, name)
      store.audit('admin.passkey_renamed', { actor: 'admin', detail: { id: row.id, name } })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true, passkeys: store.listAdminPasskeys().map(publicPasskey) })
    }

    if (path === '/admin/api/passkeys/delete' && method === 'POST') {
      const session = requireAdmin(req, res, { csrf: true }); if (!session) return
      const body = await readJson(req)
      const row = store.getAdminPasskey(String(body.id ?? ''))
      if (!row) return json(res, 404, { code: 'not_found', message: '通行密钥不存在' })
      if (store.countAdminPasskeys() <= 1) {
        return json(res, 409, { code: 'last-passkey', message: '至少保留一个登录通行密钥；全部丢失时请在服务器上执行 reset-admin' })
      }
      store.deleteAdminPasskey(row.id)
      store.audit('admin.passkey_removed', { actor: 'admin', detail: { id: row.id, name: row.name } })
      hub.broadcastAdmin()
      return json(res, 200, { ok: true, passkeys: store.listAdminPasskeys().map(publicPasskey) })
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
    const instanceId = generateInstanceId()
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

  function serveStatic(req, res, relPath, { cache = false, version = '' } = {}) {
    const base = publicDir
    const full = resolve(base, relPath.replace(/^\/+/, ''))
    if (!full.startsWith(base + sep) && full !== base) { res.writeHead(404); res.end('Not found'); return }
    try {
      const stat = statSync(full)
      if (!stat.isFile()) throw new Error('not file')
      const mime = MIME[extname(full).toLowerCase()] ?? 'application/octet-stream'
      const extension = extname(full).toLowerCase()
      const currentVersion = assetVersion(full)
      let payload = readFileSync(full)
      if (extension === '.js' || extension === '.mjs') {
        payload = Buffer.from(rewriteModuleImports(payload.toString('utf8'), full), 'utf8')
      }
      const encoded = encodePayload(req, payload, { cache })
      const immutable = cache && typeof version === 'string' && version !== '' && version === currentVersion
      const headers = {
        'content-type': mime, 'content-length': encoded.body.length,
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
        vary: 'Accept-Encoding',
      }
      if (encoded.encoding) headers['content-encoding'] = encoded.encoding
      res.writeHead(200, headers)
      if (req.method === 'HEAD') { res.end(); return }
      res.end(encoded.body)
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Not found')
    }
  }

  async function handleRelayHttp(req, res, url) {
    const path = url.pathname
    if (path === '/relay/_api/enroll') { await handleEnroll(req, res); return true }
    if (path === '/relay/' || path === '/relay') {
      const file = join(publicDir, 'relay', 'status.html')
      if (existsSync(file)) html(req, res, 200, (await import('node:fs')).readFileSync(file, 'utf8'))
      else html(req, res, 200, '<!doctype html><meta charset="utf-8"><title>DSH Relay Server</title><p>DSH Relay Server is online.</p>')
      return true
    }
    if (path.startsWith('/relay/assets/')) {
      // Versioned URLs are content-addressed by the server and can be cached
      // forever; an unversioned request (old page or direct fetch) still
      // revalidates so a deployment cannot be hidden behind stale files.
      serveStatic(req, res, path.slice(1), { cache: true, version: url.searchParams.get('v') ?? '' })
      return true
    }
    // Session deep links moved to `/s/<token>`. The old `/relay/<token>`
    // page/API/socket routes are intentionally gone: only the public status
    // page and the reserved `/relay/assets|_api|_plugin` endpoints stay here.
    if (path !== '/s' && !path.startsWith('/s/')) return false
    const match = path === '/s' ? null : /^\/s\/([^/]*)(\/.*)?$/.exec(path)
    let rawToken = ''
    if (match) {
      try { rawToken = decodeURIComponent(match[1]) } catch { rawToken = '\u0000' }
    }
    const token = normalizeSessionToken(rawToken)
    const canonical = isSessionToken(token)
    const rest = (match?.[2] ?? '').replace(/\/+$/, '')
    const adminSession = adminSessionFromRequest(req)
    if (!adminSession) {
      if (rest === '' && (req.method === 'GET' || req.method === 'HEAD')) {
        redirect(res, `/?next=${encodeURIComponent(path + url.search)}`, 302)
      } else {
        json(res, 401, { code: 'unauthorized', message: '请先使用管理员账号的通行密钥登录' })
      }
      return true
    }
    const link = canonical ? store.getLinkByToken(token) : undefined
    const instance = link ? store.getInstance(link.instance_id) : undefined
    const invalid = !link || link.disabled_at !== null || !instance || instance.status !== 'active'
    if (rest === '') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        json(res, 405, { code: 'method_not_allowed', message: 'Method not allowed' })
        return true
      }
      // The session view, its invalid-link state, and every management view
      // are rendered by the same authenticated application shell. The shell
      // is only HTML/CSS/JS; the client uses /meta and the WebSocket to learn
      // whether this token is still active, so keep the HTTP status accurate.
      serveApp(req, res, invalid ? (link ? 410 : 404) : 200, { session: adminSession, preloadSession: true })
      return true
    }
    if (!canonical) { json(res, 404, { code: 'invalid_token', message: 'This session link is invalid.' }); return true }
    if (invalid) { json(res, 410, { code: 'revoked', message: 'This session link is no longer active.' }); return true }
    if (rest === '/review/note' && req.method === 'POST') {
      if (!checkOrigin(req)) { json(res, 403, { code: 'origin', message: '来源校验失败' }); return true }
      try {
        const body = await readJson(req, 32 * 1024)
        const callId = typeof body.callId === 'string' ? body.callId : ''
        if (callId === '') {
          json(res, 400, { code: 'bad_request', message: 'callId is required' })
          return true
        }
        const result = await hub.sendRequest(link.instance_id, 'session.review.note', {
          sessionId: link.session_id,
          callId,
          note: typeof body.note === 'string' ? body.note : '',
          forward: body.forward === true,
          ...(typeof body.locale === 'string' && body.locale !== '' ? { locale: body.locale } : {}),
        })
        json(res, 200, result)
      } catch (error) { json(res, bodyErrorStatus(error), errorPayload(error)) }
      return true
    }
    if (rest === '/review/delivery' && req.method === 'GET') {
      const callId = url.searchParams.get('callId') ?? ''
      if (callId === '') { json(res, 400, { code: 'bad_request', message: 'callId is required' }); return true }
      try {
        const result = await hub.sendRequest(link.instance_id, 'session.review.delivery', {
          sessionId: link.session_id,
          callId,
        })
        json(res, 200, result)
      } catch (error) { json(res, bodyErrorStatus(error), errorPayload(error)) }
      return true
    }
    if (rest === '/review/annotations' && req.method === 'GET') {
      const callId = url.searchParams.get('callId') ?? ''
      if (callId === '') { json(res, 400, { code: 'bad_request', message: 'callId is required' }); return true }
      try {
        const locale = url.searchParams.get('locale') ?? undefined
        const result = await hub.sendRequest(link.instance_id, 'session.review.annotations', {
          sessionId: link.session_id,
          callId,
          ...(locale === undefined ? {} : { locale }),
        })
        json(res, 200, result)
      } catch (error) { json(res, bodyErrorStatus(error), errorPayload(error)) }
      return true
    }
    if (rest === '/preferences' && req.method === 'POST') {
      const body = await readJson(req, 8 * 1024)
      const requested = body.displayMode !== undefined ? body.displayMode : body.toolDisplay
      if (!DISPLAY_MODES.includes(requested)) {
        json(res, 422, { code: 'invalid-transcript-view', message: '工作步骤展示方式无效' })
        return true
      }
      store.setSetting('transcript_view', requested)
      store.audit('settings.updated', { actor: 'link', instanceId: link.instance_id, sessionId: link.session_id, detail: { keys: ['transcript_view'] } })
      hub.broadcastSettings()
      json(res, 200, { ok: true, displayMode: requested })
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
        json(res, 200, { ok: true, service: 'dsh-relay-server' })
        return
      }
      const isAppShell = url.pathname === '/' || url.pathname === '/admin' || url.pathname === '/admin/' || APP_VIEW_PATHS.has(url.pathname)
      if (isAppShell) {
        if (req.method !== 'GET' && req.method !== 'HEAD') { json(res, 405, { code: 'method_not_allowed' }); return }
        if (url.pathname === '/admin') { redirect(res, '/admin/', 301); return }
        // The login view is served by this same shell at `/`. Every other app
        // path, including a session deep link, is protected server-side by the
        // passkey-backed account session before any shell is sent.
        const session = adminSessionFromRequest(req, { touch: false })
        if (!session && url.pathname !== '/' && url.pathname !== '/admin/') {
          redirect(res, `/?next=${encodeURIComponent(url.pathname + url.search)}`, 302)
          return
        }
        serveApp(req, res, 200, { session })
        return
      }
      if (url.pathname.startsWith('/admin/assets/')) {
        serveStatic(req, res, url.pathname.slice(1), { cache: true, version: url.searchParams.get('v') ?? '' })
        return
      }
      if (url.pathname === '/admin/favicon.svg') { serveStatic(req, res, 'admin/assets/favicon.svg', { cache: false }); return }
      if (url.pathname.startsWith('/admin/api/')) { await handleAdminApi(req, res, url); return }
      if (url.pathname.startsWith('/relay/') || url.pathname === '/s' || url.pathname.startsWith('/s/')) {
        if (await handleRelayHttp(req, res, url)) return
        // A legacy `/relay/<token>` bookmark is no longer a session route. It
        // still goes through the same account check and renders the unified
        // shell with a 404 status, never the session it used to point at.
        if (/^\/relay\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) && (req.method === 'GET' || req.method === 'HEAD')) {
          const session = adminSessionFromRequest(req, { touch: false })
          if (!session) {
            redirect(res, `/?next=${encodeURIComponent(url.pathname)}`, 302)
            return
          }
          serveApp(req, res, 404, { session, preloadSession: true })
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
    if (url.pathname.startsWith('/s/')) {
      if (!adminSessionFromRequest(req)) {
        socketUpgradeError(socket, 401, 'Unauthorized')
        return
      }
      const match = /^\/s\/([^/]+)\/ws$/.exec(url.pathname)
      let token = ''
      if (match) {
        try { token = normalizeSessionToken(decodeURIComponent(match[1])) } catch { token = '' }
      }
      if (!match || !isSessionToken(token)) {
        socketUpgradeError(socket, 404, 'Not Found')
        return
      }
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
    const clients = [...new Set([...adminWss.clients, ...browserWss.clients, ...pluginWss.clients])]
    const clientClosures = clients.map(ws => new Promise((resolveClose) => {
      if (ws.readyState === 3) { resolveClose(); return }
      const timer = setTimeout(resolveClose, 300)
      timer.unref?.()
      ws.once('close', () => { clearTimeout(timer); resolveClose() })
      try { ws.terminate() } catch { clearTimeout(timer); resolveClose() }
    }))
    for (const wss of [adminWss, browserWss, pluginWss]) {
      wss.close()
    }
    await Promise.all(clientClosures)
    await new Promise(resolveClose => server.close(() => resolveClose()))
    hub.flushSnapshots()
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

  return { server, hub, store, close, listen, publicDir, adminWss, browserWss, pluginWss }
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
    if (!app.store.hasAdminPasskeys()) {
      console.log(JSON.stringify({ at: new Date().toISOString(), kind: 'bootstrap', message: 'Administrator has no passkey yet. Run `npm run cli -- bootstrap` inside the relay container to obtain the one-time setup code.' }))
    }
  }).catch((error) => { console.error(error); process.exitCode = 1 })
  const shutdown = () => { app.close().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref() }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}
