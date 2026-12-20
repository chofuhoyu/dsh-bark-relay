import test from 'node:test'
import assert from 'node:assert/strict'
import { appendPendingBlockers, pendingAnchorItem, pendingToolMessage } from '../public/relay/assets/blockers.js'

const firstTool = { id: 't1', role: 'tool', callId: 'call-1', name: 'bash' }
const secondTool = { id: 't2', role: 'tool', callId: 'call-2', name: 'write_file' }
const messages = [
  { id: 'm1', role: 'user' },
  firstTool,
  { id: 'm2', role: 'assistant' },
  { id: 'm3', role: 'user' },
  secondTool,
]

const firstProcess = {
  kind: 'process',
  id: 'process:m1',
  entries: [{ kind: 'message', message: firstTool }, { kind: 'message', message: messages[2] }],
}
const secondProcess = {
  kind: 'process',
  id: 'process:m3',
  entries: [{ kind: 'message', message: secondTool }],
}

test('pending requests follow the process card that contains their tool call', () => {
  const items = [firstProcess, secondProcess]
  const pending = { id: 'approval-1', kind: 'approval', toolName: 'bash', callId: 'call-1' }

  assert.equal(pendingToolMessage(pending, messages), firstTool)
  assert.equal(pendingAnchorItem(items, pending, messages), firstProcess)

  const enriched = appendPendingBlockers(items, [pending], messages)
  assert.deepEqual(enriched.map((item) => item.id), ['process:m1', 'blocker:approval-1', 'process:m3'])
  assert.equal(enriched[1].anchorId, 'process:m1')
  assert.equal(enriched[1].anchorKind, 'process')
  assert.equal(enriched[1].pending, pending)
  assert.equal(items.length, 2, 'the helper must not mutate the display list')
})

test('a request without a call id anchors to the newest matching tool', () => {
  const newerTool = { id: 't3', role: 'tool', callId: 'call-3', name: 'bash' }
  const latestProcess = {
    kind: 'process',
    id: 'process:m4',
    entries: [{ kind: 'message', message: newerTool }],
  }
  const items = [firstProcess, latestProcess]
  const pending = { id: 'question-1', kind: 'question', toolName: 'bash' }

  assert.equal(pendingToolMessage(pending, [...messages, newerTool]), newerTool)
  assert.equal(pendingAnchorItem(items, pending, [...messages, newerTool]), latestProcess)
})

test('linear transcripts place the blocker after the matching tool row', () => {
  const toolRow = { kind: 'message', message: firstTool }
  const replyRow = { kind: 'message', message: messages[2] }
  const items = [toolRow, replyRow]
  const pending = { id: 'approval-1', kind: 'approval', callId: 'call-1' }
  const enriched = appendPendingBlockers(items, [pending], messages)

  assert.equal(enriched[0], toolRow)
  assert.equal(enriched[1].id, 'blocker:approval-1')
  assert.equal(enriched[2], replyRow)
  assert.equal(enriched[1].anchorId, 't1')
  assert.equal(enriched[1].anchorKind, 'message')
})

test('the newest process card is the fallback when a request has no matching tool', () => {
  const pending = { id: 'approval-fallback', kind: 'approval', toolName: 'missing', callId: 'unknown' }
  const enriched = appendPendingBlockers([firstProcess, secondProcess], [pending], messages)

  assert.deepEqual(enriched.map((item) => item.id), ['process:m1', 'process:m3', 'blocker:approval-fallback'])
  assert.equal(enriched[2].anchorId, 'process:m3')
})

test('blockers without an anchor are appended and same-anchor order is preserved', () => {
  const pending = [
    { id: 'first', kind: 'approval', callId: 'call-1' },
    { id: 'third', kind: 'approval', callId: 'call-1' },
  ]
  const enriched = appendPendingBlockers([firstProcess], pending, messages)
  assert.deepEqual(enriched.map((item) => item.id), ['process:m1', 'blocker:first', 'blocker:third'])

  const orphan = { id: 'orphan', kind: 'question', toolName: 'missing', callId: 'missing' }
  const linear = [{ kind: 'message', id: 'm1', message: messages[0] }]
  const orphaned = appendPendingBlockers(linear, [orphan], messages)
  assert.deepEqual(orphaned.map((item) => item.id), ['m1', 'blocker:orphan'])
  assert.equal(orphaned.at(-1).anchorId, null)
  assert.equal(appendPendingBlockers([firstProcess], [], messages).length, 1)
})
