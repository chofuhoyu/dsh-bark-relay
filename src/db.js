import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { digest, generateBootstrapCode, generateEnrollmentSecret, randomToken } from './crypto.js'
import { generateSessionToken } from './ids.js'
import { snapshotFromHistory, snapshotFromView } from './session-cache.js'

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_passkeys (
  id TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  aaguid TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  device_type TEXT NOT NULL DEFAULT '',
  backed_up INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE IF NOT EXISTS accounts (
  username TEXT PRIMARY KEY,
  role TEXT NOT NULL DEFAULT 'admin',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL,
  csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  absolute_expires_at INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS enrollment_keys (
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_by TEXT,
  revoked_at INTEGER,
  created_by TEXT NOT NULL DEFAULT 'admin'
);

CREATE TABLE IF NOT EXISTS instances (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  public_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  enrolled_ip TEXT NOT NULL DEFAULT '',
  last_seen_at INTEGER,
  last_ip TEXT NOT NULL DEFAULT '',
  plugin_version TEXT NOT NULL DEFAULT '',
  dsh_version TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS session_links (
  token TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  generation INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  rotated_at INTEGER,
  updated_at INTEGER NOT NULL,
  last_access_at INTEGER,
  disabled_at INTEGER,
  UNIQUE (instance_id, session_id)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'system',
  instance_id TEXT,
  session_id TEXT,
  detail TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_snapshots (
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  view_json TEXT NOT NULL,
  messages_json TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  oldest_seq INTEGER,
  reached_start INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (instance_id, session_id)
);

CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_events(at DESC);
CREATE INDEX IF NOT EXISTS idx_session_links_instance ON session_links(instance_id);
CREATE INDEX IF NOT EXISTS idx_session_snapshots_instance ON session_snapshots(instance_id);
`

export class Store {
  constructor(dataDir) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    this.dataDir = dataDir
    this.dbPath = join(dataDir, 'relay.sqlite')
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec(SCHEMA)
    this.migrateAuthStorage()
    if (this.hasAdminPasskeys() && !this.getAdminAccount()) this.ensureAdminAccount('chofu')
    if (this.getMeta('bootstrap_code') === undefined && !this.hasAdminPasskeys()) {
      this.setMeta('bootstrap_code', generateBootstrapCode())
    }
    // Carry a user who picked the old two-state "detailed" card before the
    // display preference grew into the four transcript-view modes.
    if (this.getSetting('transcript_view') === undefined && this.getSetting('tool_display') === 'detailed') {
      this.setSetting('transcript_view', 'detailed')
    }
    const defaults = {
      public_url: 'https://dsh.ryohai.fun',
      enrollment_ttl_minutes: '15',
      upload_ttl_seconds: '300',
      transcript_view: 'compact',
    }
    for (const [key, value] of Object.entries(defaults)) {
      this.db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)').run(key, value)
    }
  }

  close() {
    this.db.close()
  }

  getMeta(key) {
    return this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value
  }

  setMeta(key, value) {
    this.db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
  }

  deleteMeta(key) {
    this.db.prepare('DELETE FROM meta WHERE key = ?').run(key)
  }

  getAccount(username) {
    return this.db.prepare('SELECT * FROM accounts WHERE username = ?').get(String(username ?? ''))
  }

  getAdminAccount() {
    return this.db.prepare("SELECT * FROM accounts WHERE role = 'admin' ORDER BY created_at ASC, username ASC LIMIT 1").get()
  }

  listAccounts() {
    return this.db.prepare('SELECT * FROM accounts ORDER BY username').all()
  }

  ensureAdminAccount(username = 'chofu', now = Date.now()) {
    this.db.prepare(`INSERT INTO accounts(username, role, created_at, updated_at)
      VALUES (?, 'admin', ?, ?) ON CONFLICT(username) DO NOTHING`).run(String(username), now, now)
    return this.getAccount(username)
  }

  setAdminUsername(username, now = Date.now()) {
    const current = this.getAdminAccount()
    if (!current) return this.ensureAdminAccount(username, now)
    if (current.username === username) return current
    if (this.getAccount(username)) {
      throw Object.assign(new Error('管理员名称已被占用'), { code: 'username-taken' })
    }
    this.db.prepare('UPDATE accounts SET username = ?, updated_at = ? WHERE username = ?')
      .run(String(username), now, current.username)
    return this.getAccount(username)
  }

  migrateAuthStorage() {
    const legacy = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admins'").get()
    if (legacy) {
      this.db.exec('DROP TABLE admins')
      this.db.exec('DELETE FROM admin_sessions')
      this.db.prepare("DELETE FROM meta WHERE key IN ('totp_pending','totp_last_step')").run()
    }
    if (this.hasAdminPasskeys() && this.getMeta('bootstrap_code') !== undefined) this.deleteMeta('bootstrap_code')
  }

  hasAdminPasskeys() {
    return this.db.prepare('SELECT 1 AS ok FROM admin_passkeys LIMIT 1').get()?.ok === 1
  }

  countAdminPasskeys() {
    return Number(this.db.prepare('SELECT COUNT(*) AS count FROM admin_passkeys').get().count)
  }

  listAdminPasskeys() {
    return this.db.prepare('SELECT * FROM admin_passkeys ORDER BY created_at ASC, id ASC').all()
  }

  getAdminPasskey(id) {
    return this.db.prepare('SELECT * FROM admin_passkeys WHERE id = ?').get(String(id ?? ''))
  }

  addAdminPasskey({ id, publicKey, counter = 0, transports = [], aaguid = '', name = '通行密钥', deviceType = '', backedUp = false, now = Date.now() }) {
    this.db.prepare(`INSERT INTO admin_passkeys(id, public_key, counter, transports, aaguid, name, device_type, backed_up, created_at, last_used_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`)
      .run(String(id), String(publicKey), Number(counter) || 0, JSON.stringify(Array.isArray(transports) ? transports : []),
        String(aaguid ?? ''), String(name), String(deviceType ?? ''), backedUp ? 1 : 0, now)
    this.deleteMeta('bootstrap_code')
    return this.getAdminPasskey(id)
  }

  updateAdminPasskeyUsage(id, { counter = 0, now = Date.now() } = {}) {
    const result = this.db.prepare('UPDATE admin_passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(Number(counter) || 0, now, String(id))
    return result.changes > 0
  }

  renameAdminPasskey(id, name) {
    const result = this.db.prepare('UPDATE admin_passkeys SET name = ? WHERE id = ?').run(String(name), String(id))
    return result.changes > 0
  }

  deleteAdminPasskey(id) {
    const result = this.db.prepare('DELETE FROM admin_passkeys WHERE id = ?').run(String(id))
    return result.changes > 0
  }

  getOrCreateAdminUserId() {
    let userId = this.getMeta('admin_user_id')
    if (!userId) {
      userId = randomToken(18)
      this.setMeta('admin_user_id', userId)
    }
    return userId
  }

  resetAdminForBootstrap() {
    this.db.exec('DELETE FROM admin_passkeys; DELETE FROM admin_sessions;')
    this.db.prepare("DELETE FROM meta WHERE key IN ('admin_user_id','bootstrap_code','totp_pending','totp_last_step')").run()
    const code = generateBootstrapCode()
    this.setMeta('bootstrap_code', code)
    return code
  }

  createAdminSession({ csrf, ip, userAgent, now = Date.now(), idleMs = 2 * 60 * 60 * 1000, absoluteMs = 12 * 60 * 60 * 1000 }) {
    const token = randomToken(32)
    const hash = digest(token)
    this.db.prepare(`INSERT INTO admin_sessions(token_hash, admin_id, csrf, created_at, last_seen_at, expires_at, absolute_expires_at, ip, user_agent)
      VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)`).run(hash, csrf, now, now, now + idleMs, now + absoluteMs, ip ?? '', (userAgent ?? '').slice(0, 300))
    return { token, csrf, expiresAt: now + idleMs }
  }

  getAdminSession(token, now = Date.now()) {
    if (!token) return undefined
    const hash = digest(token)
    const row = this.db.prepare('SELECT * FROM admin_sessions WHERE token_hash = ?').get(hash)
    if (!row) return undefined
    if (row.expires_at <= now || row.absolute_expires_at <= now) {
      this.db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(hash)
      return undefined
    }
    return { ...row, rawToken: token }
  }

  touchAdminSession(tokenHash, now = Date.now(), idleMs = 2 * 60 * 60 * 1000) {
    const row = this.db.prepare('SELECT * FROM admin_sessions WHERE token_hash = ?').get(tokenHash)
    if (!row) return
    const expiry = Math.min(now + idleMs, row.absolute_expires_at)
    this.db.prepare('UPDATE admin_sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?').run(now, expiry, tokenHash)
  }

  isAdminSessionActive(tokenHash, now = Date.now()) {
    const row = this.db.prepare('SELECT 1 AS ok FROM admin_sessions WHERE token_hash = ? AND expires_at > ? AND absolute_expires_at > ?').get(tokenHash, now, now)
    return row?.ok === 1
  }

  deleteAdminSession(token) {
    if (!token) return
    this.db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(digest(token))
  }

  deleteAllAdminSessions() {
    this.db.exec('DELETE FROM admin_sessions')
  }

  deleteOtherAdminSessions(currentTokenHash) {
    this.db.prepare('DELETE FROM admin_sessions WHERE token_hash != ?').run(currentTokenHash)
  }

  deleteAdminSessionByHash(tokenHash) {
    const result = this.db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash)
    if (result.changes > 0) this.audit('admin.session_revoked', { actor: 'admin' })
    return result.changes > 0
  }

  listAdminSessions() {
    return this.db.prepare('SELECT token_hash, created_at, last_seen_at, expires_at, absolute_expires_at, ip, user_agent FROM admin_sessions ORDER BY last_seen_at DESC').all()
  }

  createEnrollmentKey({ label, ttlMs, now = Date.now() }) {
    const secret = generateEnrollmentSecret()
    const id = randomUUID()
    const expiresAt = now + ttlMs
    this.db.prepare(`INSERT INTO enrollment_keys(id, secret_hash, label, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?)`).run(id, digest(secret), label, now, expiresAt)
    this.audit('enrollment_key.created', { actor: 'admin', detail: { id, label, expiresAt } })
    return { id, secret, label, createdAt: now, expiresAt }
  }

  listEnrollmentKeys(now = Date.now()) {
    const rows = this.db.prepare(`SELECT k.*, i.label AS instance_label FROM enrollment_keys k
      LEFT JOIN instances i ON i.id = k.used_by ORDER BY k.created_at DESC`).all()
    return rows.map(row => ({
      id: row.id,
      label: row.label,
      status: row.revoked_at ? 'revoked' : row.used_at ? 'used' : row.expires_at <= now ? 'expired' : 'unused',
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      usedAt: row.used_at,
      usedBy: row.used_by,
      instanceLabel: row.instance_label,
      revokedAt: row.revoked_at,
    }))
  }

  revokeEnrollmentKey(id, now = Date.now()) {
    const result = this.db.prepare('UPDATE enrollment_keys SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL').run(now, id)
    if (result.changes > 0) this.audit('enrollment_key.revoked', { actor: 'admin', detail: { id } })
    return result.changes > 0
  }

  deleteEnrollmentKey(id) {
    const row = this.db.prepare('SELECT id, label, used_at FROM enrollment_keys WHERE id = ?').get(id)
    if (!row) return { ok: false, code: 'not_found' }
    if (row.used_at !== null) return { ok: false, code: 'key_used' }
    this.db.prepare('DELETE FROM enrollment_keys WHERE id = ?').run(id)
    this.audit('enrollment_key.deleted', { actor: 'admin', detail: { id: row.id, label: row.label } })
    return { ok: true }
  }

  consumeEnrollmentKey(secret, { instanceId, label = '', publicKey, now = Date.now(), ip = '' }) {
    const hash = digest(secret)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.db.prepare('SELECT * FROM enrollment_keys WHERE secret_hash = ?').get(hash)
      if (!row || row.revoked_at !== null || row.used_at !== null || row.expires_at <= now) {
        this.db.exec('ROLLBACK')
        return { ok: false, error: 'invalid-key' }
      }
      const normalizedLabel = row.label || label
      this.db.prepare(`INSERT INTO instances(id, label, public_key, status, created_at, updated_at, enrolled_ip)
        VALUES (?, ?, ?, 'active', ?, ?, ?)`).run(instanceId, normalizedLabel, publicKey, now, now, ip)
      this.db.prepare('UPDATE enrollment_keys SET used_at = ?, used_by = ? WHERE id = ?').run(now, instanceId, row.id)
      this.db.exec('COMMIT')
      this.audit('instance.enrolled', { actor: 'instance', instanceId, detail: { keyId: row.id, label: normalizedLabel } })
      return { ok: true, instance: this.getInstance(instanceId) }
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      return { ok: false, error: 'enroll-failed', message: String(error) }
    }
  }

  getInstance(id) {
    return this.db.prepare('SELECT * FROM instances WHERE id = ?').get(id)
  }

  listInstances() {
    return this.db.prepare(`SELECT i.*,
        (SELECT COUNT(*) FROM session_links l WHERE l.instance_id = i.id AND l.disabled_at IS NULL) AS session_count
      FROM instances i ORDER BY i.created_at DESC`).all()
  }

  renameInstance(id, label) {
    const result = this.db.prepare('UPDATE instances SET label = ?, updated_at = ? WHERE id = ?').run(label, Date.now(), id)
    if (result.changes > 0) this.audit('instance.renamed', { actor: 'admin', instanceId: id, detail: { label } })
    return result.changes > 0
  }

  markInstanceSeen(id, { ip, pluginVersion, dshVersion, now = Date.now() }) {
    this.db.prepare('UPDATE instances SET last_seen_at = ?, last_ip = ?, plugin_version = ?, dsh_version = ? WHERE id = ?')
      .run(now, ip ?? '', pluginVersion ?? '', dshVersion ?? '', id)
  }

  setInstanceStatus(id, status) {
    const result = this.db.prepare('UPDATE instances SET status = ?, updated_at = ? WHERE id = ?').run(status, Date.now(), id)
    if (result.changes > 0) {
      this.audit(status === 'revoked' ? 'instance.revoked' : 'instance.restored', { actor: 'admin', instanceId: id })
      if (status === 'revoked') this.disableLinksForInstance(id)
    }
    return result.changes > 0
  }

  deleteInstance(id) {
    const instance = this.getInstance(id)
    if (!instance) return false
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM enrollment_keys WHERE used_by = ?').run(id)
      this.db.prepare('DELETE FROM instances WHERE id = ?').run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    this.audit('instance.deleted', { actor: 'admin', instanceId: id, detail: { label: instance.label } })
    return true
  }

  getLinkByToken(token) {
    return this.db.prepare('SELECT * FROM session_links WHERE token = ?').get(token)
  }

  getLinkByPair(instanceId, sessionId) {
    return this.db.prepare('SELECT * FROM session_links WHERE instance_id = ? AND session_id = ?').get(instanceId, sessionId)
  }

  ensureLink(instanceId, sessionId, title = '', now = Date.now()) {
    let row = this.getLinkByPair(instanceId, sessionId)
    if (row === undefined) {
      const token = generateSessionToken()
      try {
        this.db.prepare(`INSERT INTO session_links(token, instance_id, session_id, title, generation, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, ?, ?)`).run(token, instanceId, sessionId, title ?? '', now, now)
        this.audit('link.created', { actor: 'instance', instanceId, sessionId })
      } catch (error) {
        row = this.getLinkByPair(instanceId, sessionId)
        if (row === undefined) throw error
      }
      row = this.getLinkByPair(instanceId, sessionId)
    } else if (row.disabled_at !== null) {
      return { ...row, disabled: true }
    } else if (title && title !== row.title) {
      this.db.prepare('UPDATE session_links SET title = ?, updated_at = ? WHERE token = ?').run(title, now, row.token)
      row = this.getLinkByToken(row.token)
    }
    return row
  }

  rotateLink(instanceId, sessionId, title = '', actor = 'plugin', now = Date.now()) {
    const row = this.getLinkByPair(instanceId, sessionId)
    if (row === undefined) {
      const created = this.ensureLink(instanceId, sessionId, title, now)
      return { previousToken: null, link: created }
    }
    if (row.disabled_at !== null && actor === 'plugin') {
      throw Object.assign(new Error('This session link was disabled by an administrator; it cannot be re-enabled from the DSH panel'), { code: 'link_disabled' })
    }
    const token = generateSessionToken()
    const generation = row.generation + 1
    this.db.prepare(`UPDATE session_links SET token = ?, generation = ?, title = ?, rotated_at = ?, updated_at = ?, disabled_at = NULL
      WHERE token = ?`).run(token, generation, title || row.title, now, now, row.token)
    this.audit('link.rotated', { actor, instanceId, sessionId, detail: { generation } })
    return { previousToken: row.token, link: this.getLinkByToken(token) }
  }

  disableLinkByToken(token, actor = 'admin', now = Date.now()) {
    const row = this.getLinkByToken(token)
    if (!row || row.disabled_at !== null) return false
    this.db.prepare('UPDATE session_links SET disabled_at = ?, updated_at = ? WHERE token = ?').run(now, now, token)
    this.audit('link.disabled', { actor, instanceId: row.instance_id, sessionId: row.session_id })
    return true
  }

  disableLinkByPair(instanceId, sessionId, actor = 'admin', now = Date.now()) {
    const row = this.getLinkByPair(instanceId, sessionId)
    if (!row) return false
    return this.disableLinkByToken(row.token, actor, now)
  }

  disableLinksForInstance(instanceId) {
    this.db.prepare('UPDATE session_links SET disabled_at = ?, updated_at = ? WHERE instance_id = ? AND disabled_at IS NULL').run(Date.now(), Date.now(), instanceId)
    this.audit('link.disabled_for_instance', { actor: 'admin', instanceId })
  }

  listLinks() {
    return this.db.prepare(`SELECT l.*, i.label AS instance_label, i.status AS instance_status
      FROM session_links l JOIN instances i ON i.id = l.instance_id ORDER BY l.updated_at DESC`).all()
  }

  markLinkAccess(token, title, now = Date.now()) {
    const row = this.getLinkByToken(token)
    if (!row || row.disabled_at !== null) return
    if (title && title !== row.title) this.db.prepare('UPDATE session_links SET title = ?, last_access_at = ? WHERE token = ?').run(title, now, token)
    else this.db.prepare('UPDATE session_links SET last_access_at = ? WHERE token = ?').run(now, token)
  }

  getSessionSnapshot(instanceId, sessionId) {
    return this.db.prepare('SELECT * FROM session_snapshots WHERE instance_id = ? AND session_id = ?').get(String(instanceId), String(sessionId))
  }

  saveSessionView(instanceId, sessionId, view, now = Date.now()) {
    const id = String(instanceId ?? '')
    const sid = String(sessionId ?? '')
    if (!id || !sid || !view || typeof view !== 'object') return false
    const previous = this.getSessionSnapshot(id, sid)
    const snapshot = snapshotFromView(previous, view, now)
    this.db.prepare(`INSERT INTO session_snapshots(
        instance_id, session_id, title, view_json, messages_json, message_count, oldest_seq, reached_start, bytes, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(instance_id, session_id) DO UPDATE SET
        title = excluded.title, view_json = excluded.view_json, messages_json = excluded.messages_json,
        message_count = excluded.message_count, oldest_seq = excluded.oldest_seq,
        reached_start = excluded.reached_start, bytes = excluded.bytes, updated_at = excluded.updated_at`)
      .run(id, sid, snapshot.title, snapshot.viewJson, snapshot.messagesJson, snapshot.messageCount,
        snapshot.oldestSeq, snapshot.reachedStart ? 1 : 0, snapshot.bytes, snapshot.updatedAt)
    return true
  }

  saveSessionHistory(instanceId, sessionId, page, now = Date.now()) {
    const previous = this.getSessionSnapshot(instanceId, sessionId)
    if (!previous) return false
    const snapshot = snapshotFromHistory(previous, page, now)
    if (!snapshot) return false
    this.db.prepare(`UPDATE session_snapshots SET messages_json = ?, message_count = ?, oldest_seq = ?,
        reached_start = ?, bytes = ?, updated_at = ? WHERE instance_id = ? AND session_id = ?`)
      .run(snapshot.messagesJson, snapshot.messageCount, snapshot.oldestSeq, snapshot.reachedStart ? 1 : 0,
        snapshot.bytes, snapshot.updatedAt, previous.instance_id, previous.session_id)
    return true
  }

  sessionCacheStats() {
    const row = this.db.prepare(`SELECT COUNT(*) AS sessions, COALESCE(SUM(message_count), 0) AS messages,
        COALESCE(SUM(bytes), 0) AS bytes, MAX(updated_at) AS updated_at FROM session_snapshots`).get()
    return {
      sessions: Number(row.sessions), messages: Number(row.messages),
      bytes: Number(row.bytes), updatedAt: row.updated_at ?? null,
    }
  }

  listSessionSnapshots() {
    return this.db.prepare(`SELECT instance_id, session_id, title, message_count, oldest_seq, reached_start, bytes, updated_at
      FROM session_snapshots ORDER BY updated_at DESC`).all()
  }

  clearSessionSnapshots({ instanceId = null, sessionId = null } = {}) {
    let where = ''
    const args = []
    if (instanceId !== null && instanceId !== undefined) { where += ' WHERE instance_id = ?'; args.push(String(instanceId)) }
    if (sessionId !== null && sessionId !== undefined) {
      where += where === '' ? ' WHERE ' : ' AND '
      where += 'session_id = ?'; args.push(String(sessionId))
    }
    const rows = this.db.prepare(`SELECT bytes FROM session_snapshots${where}`).all(...args)
    const result = this.db.prepare(`DELETE FROM session_snapshots${where}`).run(...args)
    return { removed: Number(result.changes), bytes: rows.reduce((sum, row) => sum + Number(row.bytes || 0), 0) }
  }

  getSetting(key) {
    return this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value
  }

  setSetting(key, value) {
    this.db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
  }

  getAllSettings() {
    const rows = this.db.prepare('SELECT key, value FROM settings').all()
    return Object.fromEntries(rows.map(row => [row.key, row.value]))
  }

  audit(type, { actor = 'system', instanceId = null, sessionId = null, detail = {} } = {}) {
    try {
      this.db.prepare('INSERT INTO audit_events(at, type, actor, instance_id, session_id, detail) VALUES (?, ?, ?, ?, ?, ?)')
        .run(Date.now(), type, actor, instanceId, sessionId, JSON.stringify(detail ?? {}))
    } catch {
      // Audit must never take down the request path.
    }
  }

  listAudit({ limit = 100, search = '', type = '' } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100))
    let rows
    if (type) {
      rows = this.db.prepare('SELECT * FROM audit_events WHERE type = ? ORDER BY id DESC LIMIT ?').all(type, safeLimit)
    } else if (search) {
      const pattern = `%${String(search).replaceAll('%', '\\%').replaceAll('_', '\\_')}%`
      rows = this.db.prepare(`SELECT * FROM audit_events WHERE type LIKE ? ESCAPE '\\' OR actor LIKE ? ESCAPE '\\' OR instance_id LIKE ? ESCAPE '\\' OR session_id LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\'
        ORDER BY id DESC LIMIT ?`).all(pattern, pattern, pattern, pattern, pattern, safeLimit)
    } else {
      rows = this.db.prepare('SELECT * FROM audit_events ORDER BY id DESC LIMIT ?').all(safeLimit)
    }
    return rows.map(row => ({
      id: row.id, at: row.at, type: row.type, actor: row.actor, instanceId: row.instance_id,
      sessionId: row.session_id, detail: safeJson(row.detail),
    }))
  }

  countAudit() {
    return this.db.prepare('SELECT COUNT(*) AS count FROM audit_events').get().count
  }

  databaseInfo() {
    const pageCount = this.db.prepare('PRAGMA page_count').get().page_count
    const pageSize = this.db.prepare('PRAGMA page_size').get().page_size
    return { path: this.dbPath, bytes: pageCount * pageSize, exists: existsSync(this.dbPath) }
  }
}

function safeJson(text) {
  try { return JSON.parse(text) } catch { return {} }
}

export function openStore(dataDir) {
  return new Store(dataDir)
}
