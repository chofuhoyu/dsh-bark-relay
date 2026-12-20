const CACHED_VIEW_MESSAGES = 200
const CACHED_HISTORY_PAGE = 60
export const MAX_CACHED_MESSAGES = 2000

function messageSeq(message) {
  const seq = Number(message?.seq)
  return Number.isFinite(seq) ? seq : 0
}

function messageTime(message) {
  const time = Number(message?.time)
  return Number.isFinite(time) ? time : 0
}

function messageKey(message) {
  if (message && typeof message === 'object' && message.id !== undefined && message.id !== null && String(message.id) !== '') {
    return String(message.id)
  }
  return `${String(message?.role ?? 'message')}:${messageSeq(message)}:${messageTime(message)}`
}

export function mergeMessages(...lists) {
  const byId = new Map()
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const message of list) {
      if (!message || typeof message !== 'object' || Array.isArray(message)) continue
      byId.set(messageKey(message), message)
    }
  }
  return [...byId.values()].sort((left, right) => (
    messageSeq(left) - messageSeq(right)
    || messageTime(left) - messageTime(right)
    || messageKey(left).localeCompare(messageKey(right))
  ))
}

export function viewWithoutMessages(view) {
  if (!view || typeof view !== 'object' || Array.isArray(view)) return {}
  const { messages: _messages, ...meta } = view
  return meta
}

function parseJson(text, fallback) {
  try {
    const value = JSON.parse(text)
    return value ?? fallback
  } catch { return fallback }
}

function snapshotMessages(row) {
  const messages = parseJson(row?.messages_json, [])
  return Array.isArray(messages) ? messages : []
}

function publicMessages(messages) {
  return messages.map(message => ({ ...message }))
}

/** Build the read-only view a browser receives from a persisted snapshot. */
export function cachedViewFromRow(row) {
  if (!row) return null
  const meta = parseJson(row.view_json, {})
  const messages = snapshotMessages(row)
  const tail = messages.slice(-CACHED_VIEW_MESSAGES)
  return {
    ...meta,
    title: row.title || meta.title || 'DSH 会话',
    sessionId: row.session_id,
    messages: publicMessages(tail),
    hasMore: messages.length > tail.length || row.reached_start !== 1,
    oldestSeq: tail.length > 0 ? messageSeq(tail[0]) : null,
    pending: [],
    streamingText: '',
    streamingReasoningText: '',
    cached: true,
    cacheUpdatedAt: row.updated_at,
  }
}

/** Return the cached page of messages older than `beforeSeq`, or null when the cache has none. */
export function cachedHistoryFromRow(row, beforeSeq, limit = CACHED_HISTORY_PAGE) {
  if (!row) return null
  const messages = snapshotMessages(row)
  const before = Number.isFinite(Number(beforeSeq)) && Number(beforeSeq) > 0 ? Number(beforeSeq) : Number.POSITIVE_INFINITY
  const older = messages.filter(message => messageSeq(message) < before)
  if (older.length === 0) return null
  const size = Math.max(1, Math.min(200, Number(limit) || CACHED_HISTORY_PAGE))
  const page = older.slice(-size)
  return {
    messages: publicMessages(page),
    hasMore: older.length > page.length || row.reached_start !== 1,
    oldestSeq: page.length > 0 ? messageSeq(page[0]) : null,
  }
}

export function snapshotFromView(previous, view, now = Date.now()) {
  const previousMessages = snapshotMessages(previous)
  const incoming = Array.isArray(view?.messages) ? view.messages : []
  let messages = mergeMessages(previousMessages, incoming)
  let reachedStart = previous?.reached_start === 1 || view?.hasMore === false
  if (messages.length > MAX_CACHED_MESSAGES) {
    messages = messages.slice(-MAX_CACHED_MESSAGES)
    reachedStart = false
  }
  const viewJson = JSON.stringify(viewWithoutMessages(view))
  const messagesJson = JSON.stringify(messages)
  const title = typeof view?.title === 'string' && view.title.trim() !== ''
    ? view.title.slice(0, 300)
    : previous?.title ?? ''
  return {
    title,
    viewJson,
    messagesJson,
    messageCount: messages.length,
    oldestSeq: messages.length > 0 ? messageSeq(messages[0]) : null,
    reachedStart,
    bytes: Buffer.byteLength(title) + Buffer.byteLength(viewJson) + Buffer.byteLength(messagesJson),
    updatedAt: now,
  }
}

export function snapshotFromHistory(previous, page, now = Date.now()) {
  if (!previous) return null
  let messages = mergeMessages(snapshotMessages(previous), Array.isArray(page?.messages) ? page.messages : [])
  let reachedStart = previous.reached_start === 1 || page?.hasMore === false
  if (messages.length > MAX_CACHED_MESSAGES) {
    messages = messages.slice(-MAX_CACHED_MESSAGES)
    reachedStart = false
  }
  const messagesJson = JSON.stringify(messages)
  return {
    viewJson: previous.view_json,
    messagesJson,
    messageCount: messages.length,
    oldestSeq: messages.length > 0 ? messageSeq(messages[0]) : null,
    reachedStart,
    bytes: Buffer.byteLength(previous.title ?? '') + Buffer.byteLength(previous.view_json) + Buffer.byteLength(messagesJson),
    updatedAt: now,
  }
}
