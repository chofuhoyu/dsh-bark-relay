/**
 * Browser-local session history cache.
 *
 * The relay already persists session snapshots, but a fresh page still has to
 * wait for boot requests and a WebSocket handshake before it can paint the
 * conversation. This cache lets the session page restore the last visible
 * history synchronously and reconcile with the live view afterwards.
 */

export const LOCAL_CACHE_PREFIX = 'dsh-relay.session.v1:'

const INDEX_KEY = `${LOCAL_CACHE_PREFIX}index`
const MAX_SESSION_CHARS = 1_000_000
const MAX_STORED_SESSIONS = 4
const MAX_CACHED_MESSAGES = 300

function storage() {
  try { return globalThis.localStorage ?? null } catch { return null }
}

function parseJson(text) {
  try { return JSON.parse(text) } catch { return null }
}

function cacheKey(token) {
  return `${LOCAL_CACHE_PREFIX}${String(token)}`
}

function messageSeq(message) {
  const seq = Number(message?.seq)
  return Number.isFinite(seq) && seq > 0 ? seq : null
}

function cacheableMessages(view) {
  const messages = Array.isArray(view?.messages) ? view.messages.filter(message => (
    message !== null && typeof message === 'object' && !Array.isArray(message)
  )) : []
  return messages.slice(-MAX_CACHED_MESSAGES)
}

function buildPayload(token, view, displayMode, savedAt) {
  const allMessages = Array.isArray(view?.messages) ? view.messages.length : 0
  const initialMessages = cacheableMessages(view)
  let messages = initialMessages
  let hasMore = view?.hasMore === true || initialMessages.length < allMessages
  for (;;) {
    const payload = {
      version: 1,
      token,
      savedAt,
      displayMode,
      view: {
        sessionId: typeof view?.sessionId === 'string' ? view.sessionId : '',
        title: typeof view?.title === 'string' ? view.title : '',
        hasMore,
        oldestSeq: messages.length > 0 ? messageSeq(messages[0]) : null,
        messages,
        cached: true,
        pending: [],
        streamingText: '',
        streamingReasoningText: '',
      },
    }
    const text = JSON.stringify(payload)
    if (text.length <= MAX_SESSION_CHARS || messages.length === 0) return { text, payload }
    if (messages.length === 1) {
      messages = []
      hasMore = true
      continue
    }
    // Keep the newest half and mark the tail incomplete; older rows can still
    // be requested from the relay when the live connection is ready.
    messages = messages.slice(-Math.max(1, Math.floor(messages.length / 2)))
    hasMore = true
  }
}

function readIndex(target) {
  const parsed = parseJson(target.getItem(INDEX_KEY))
  if (!Array.isArray(parsed)) return []
  return parsed.filter(entry => (
    entry && typeof entry.token === 'string' && entry.token !== ''
  )).map(entry => ({
    token: entry.token,
    savedAt: Number.isFinite(Number(entry.savedAt)) ? Number(entry.savedAt) : 0,
  }))
}

function writeIndex(target, entries) {
  if (entries.length === 0) {
    target.removeItem(INDEX_KEY)
    return
  }
  try { target.setItem(INDEX_KEY, JSON.stringify(entries)) } catch {}
}

function trimIndex(target, entries, keepToken) {
  const kept = []
  for (const entry of entries) {
    if (entry.token === keepToken || kept.length < MAX_STORED_SESSIONS) kept.push(entry)
    else target.removeItem(cacheKey(entry.token))
  }
  return kept
}

function trySet(target, key, text) {
  try {
    target.setItem(key, text)
    return true
  } catch { return false }
}

export function buildSessionCachePayload(token, view, displayMode, now = Date.now()) {
  return buildPayload(String(token), view, displayMode, now)
}

export function readSessionCache(token) {
  const target = storage()
  if (!target) return null
  const key = cacheKey(token)
  const raw = target.getItem(key)
  if (!raw) return null
  const data = parseJson(raw)
  if (!data || data.version !== 1 || data.token !== String(token) || !data.view || typeof data.view !== 'object') {
    try { target.removeItem(key) } catch {}
    return null
  }
  const messages = cacheableMessages(data.view)
  return {
    savedAt: Number.isFinite(Number(data.savedAt)) ? Number(data.savedAt) : 0,
    displayMode: typeof data.displayMode === 'string' ? data.displayMode : 'compact',
    view: {
      sessionId: typeof data.view.sessionId === 'string' ? data.view.sessionId : '',
      title: typeof data.view.title === 'string' ? data.view.title : '',
      hasMore: data.view.hasMore === true,
      oldestSeq: messages.length > 0 ? messageSeq(messages[0]) : null,
      messages,
      cached: true,
      pending: [],
      streamingText: '',
      streamingReasoningText: '',
    },
  }
}

export function writeSessionCache(token, view, displayMode, now = Date.now()) {
  const target = storage()
  if (!target) return false
  const id = String(token)
  const { text } = buildPayload(id, view, displayMode, now)
  const key = cacheKey(id)
  if (!trySet(target, key, text)) {
    const entries = readIndex(target)
    const oldest = entries.filter(entry => entry.token !== id).sort((left, right) => left.savedAt - right.savedAt)[0]
    if (oldest) {
      try { target.removeItem(cacheKey(oldest.token)) } catch {}
      writeIndex(target, entries.filter(entry => entry.token !== oldest.token && entry.token !== id))
    } else {
      // The index may be missing after a previous quota failure; drop any
      // other cached session we can see before giving up.
      try {
        const keys = []
        for (let index = 0; index < target.length; index += 1) {
          const candidate = target.key(index)
          if (candidate && candidate.startsWith(LOCAL_CACHE_PREFIX) && candidate !== INDEX_KEY && candidate !== key) keys.push(candidate)
        }
        for (const candidate of keys) target.removeItem(candidate)
      } catch {}
    }
    if (!trySet(target, key, text)) return false
  }
  const previous = readIndex(target).filter(entry => entry.token !== id)
  const next = trimIndex(target, [{ token: id, savedAt: now }, ...previous], id)
  writeIndex(target, next)
  return true
}

export function removeSessionCache(token) {
  const target = storage()
  if (!target) return
  const id = String(token)
  try { target.removeItem(cacheKey(id)) } catch {}
  writeIndex(target, readIndex(target).filter(entry => entry.token !== id))
}

export function clearSessionCaches() {
  const target = storage()
  if (!target) return
  try {
    const keys = []
    for (let index = 0; index < target.length; index += 1) {
      const key = target.key(index)
      if (key && key.startsWith(LOCAL_CACHE_PREFIX)) keys.push(key)
    }
    for (const key of keys) target.removeItem(key)
  } catch {}
}
