import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSessionCachePayload, clearSessionCaches, readSessionCache, removeSessionCache,
  writeSessionCache, LOCAL_CACHE_PREFIX,
} from '../public/relay/assets/local-cache.js'

class FakeStorage {
  constructor(limit = Number.POSITIVE_INFINITY) {
    this.limit = limit
    this.values = new Map()
  }
  get length() { return this.values.size }
  key(index) { return [...this.values.keys()][index] ?? null }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null }
  setItem(key, value) {
    const next = new Map(this.values)
    next.set(String(key), String(value))
    let total = 0
    for (const [entryKey, entryValue] of next) total += entryKey.length + entryValue.length
    if (total > this.limit) throw new Error('quota')
    this.values = next
  }
  removeItem(key) { this.values.delete(key) }
}

function view(messages) {
  return {
    sessionId: 'session-cache', title: '本地缓存测试', hasMore: false,
    running: true, streamingText: '流式文本', streamingReasoningText: '思考',
    queue: [{ id: 'q1' }], todos: [{ content: '任务' }], stats: { usage: {} },
    pending: [{ id: 'p1' }], messages,
  }
}

function message(seq, size = 10) {
  return { id: `m${seq}`, seq, time: seq, role: 'assistant', blocks: [{ type: 'text', text: 'x'.repeat(size) }] }
}

test('browser session cache restores history without volatile state', () => {
  const storage = new FakeStorage()
  globalThis.localStorage = storage
  const messages = [message(1), message(2)]
  const built = buildSessionCachePayload('token-a', view(messages), 'detailed', 1234)
  assert.ok(built.text.length > 0)
  assert.equal(built.payload.view.pending.length, 0)
  assert.equal(built.payload.view.streamingText, '')
  assert.equal(built.payload.view.streamingReasoningText, '')
  assert.equal(built.payload.view.queue, undefined)
  assert.equal(built.payload.view.todos, undefined)
  assert.equal(built.payload.view.running, undefined)
  assert.equal(built.payload.view.cached, true)

  assert.equal(writeSessionCache('token-a', view(messages), 'detailed', 1234), true)
  const restored = readSessionCache('token-a')
  assert.equal(restored.savedAt, 1234)
  assert.equal(restored.displayMode, 'detailed')
  assert.equal(restored.view.title, '本地缓存测试')
  assert.equal(restored.view.sessionId, 'session-cache')
  assert.equal(restored.view.cached, true)
  assert.deepEqual(restored.view.messages.map(item => item.id), ['m1', 'm2'])
  assert.deepEqual(restored.view.pending, [])
  assert.equal(restored.view.streamingText, '')
  assert.equal(restored.view.streamingReasoningText, '')
})

test('browser session cache trims old messages to stay inside the storage budget', () => {
  globalThis.localStorage = new FakeStorage()
  const messages = Array.from({ length: 12 }, (_, index) => message(index + 1, 200_000))
  const { text, payload } = buildSessionCachePayload('token-big', view(messages), 'compact', 10)
  assert.ok(text.length <= 1_000_000)
  assert.ok(payload.view.messages.length < messages.length)
  assert.equal(payload.view.hasMore, true)
  assert.equal(payload.view.oldestSeq, payload.view.messages[0]?.seq ?? null)
})

test('browser session cache keeps only the most recent sessions and can clear itself', () => {
  globalThis.localStorage = new FakeStorage()
  for (let index = 1; index <= 5; index += 1) {
    assert.equal(writeSessionCache(`token-${index}`, view([message(1)]), 'compact', index), true)
  }
  assert.equal(readSessionCache('token-1'), null)
  for (let index = 2; index <= 5; index += 1) assert.ok(readSessionCache(`token-${index}`))

  removeSessionCache('token-2')
  assert.equal(readSessionCache('token-2'), null)
  assert.ok(readSessionCache('token-3'))

  clearSessionCaches()
  const keys = []
  for (let index = 0; index < globalThis.localStorage.length; index += 1) keys.push(globalThis.localStorage.key(index))
  assert.deepEqual(keys.filter(key => key.startsWith(LOCAL_CACHE_PREFIX)), [])
})

test('browser session cache evicts another session when the quota is full', () => {
  const storage = new FakeStorage(1_400)
  globalThis.localStorage = storage
  assert.equal(writeSessionCache('token-one', view([message(1, 300)]), 'compact', 1), true)
  assert.equal(writeSessionCache('token-two', view([message(2, 300)]), 'compact', 2), true)
  assert.equal(writeSessionCache('token-three', view([message(3, 300)]), 'compact', 3), true)
  assert.ok(readSessionCache('token-three'))
})
