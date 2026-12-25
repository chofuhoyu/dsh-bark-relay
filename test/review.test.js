import test from 'node:test'
import assert from 'node:assert/strict'
import {
  approvalShortcutAction,
  approvalShortcutHint,
  createReviewUi,
  effectiveAnnotations,
  initialForward,
  isReviewSnapshot,
  needsAnnotations,
  normalizeAnnotationView,
  renderReviewCard,
  reviewKey,
  reviewLocale,
} from '../public/relay/assets/review-card.js'
import { layoutShell } from '../public/relay/assets/review-shell.js'

const config = {
  protocol: 1,
  enabled: true,
  noteEnabled: true,
  noteForNonReviewApprovals: false,
  noteMaxChars: 2000,
  forwardMode: 'ask',
  defaultForward: false,
  maxForwardChars: 4000,
  targetLanguage: 'zh-CN',
  resolvedTargetLanguage: 'zh-CN',
  showOriginal: true,
  translate: true,
  translateForForward: true,
  annotate: true,
  annotationTimeoutMs: 15000,
  maxAnnotations: 5,
  translationProvider: 'llm',
  translationTimeoutMs: 10000,
  reviewerReasonPattern: '^Auto review denied tool "(?<tool>[^"]+)"',
}

function makeReview(overrides = {}) {
  return {
    protocol: 1,
    kind: 'review',
    sessionId: 's1',
    callId: 'c1',
    toolName: 'bash',
    reason: {
      raw: 'Auto review denied tool "bash": builds outside the workspace',
      reviewer: 'builds outside the workspace',
    },
    command: 'pnpm test && pnpm run build --filter dsh-relay --output /tmp/out',
    translation: { status: 'ok', text: '构建并写入工作区外', targetLanguage: 'zh-CN' },
    annotations: { status: 'skipped', targetLanguage: 'zh-CN' },
    config: { ...config },
    ...overrides,
  }
}

function makePending(review) {
  return {
    id: 'approval:1',
    kind: 'approval',
    toolName: 'bash',
    reason: 'Auto review 拒绝了此调用：构建并写入工作区外',
    createdAt: Date.now(),
    review,
  }
}

test('accepts only complete review snapshots', () => {
  const review = makeReview()
  assert.equal(isReviewSnapshot(review), true)
  assert.equal(isReviewSnapshot({ ...review, protocol: 2 }), false)
  assert.equal(isReviewSnapshot({ ...review, callId: undefined }), false)
  assert.equal(isReviewSnapshot({ ...review, annotations: null }), false)
})

test('derives the review locale and initial forward state from config', () => {
  assert.equal(reviewLocale(makeReview()), 'zh-CN')
  assert.equal(reviewLocale(makeReview({ config: { ...config, resolvedTargetLanguage: 'en-US' } })), 'en')
  assert.equal(initialForward(config), false)
  assert.equal(initialForward({ ...config, forwardMode: 'always' }), true)
  assert.equal(initialForward({ ...config, forwardMode: 'ask', defaultForward: true }), true)
})

test('normalizes annotation views and prefers a completed local result', () => {
  const review = makeReview()
  const ui = createReviewUi(review)
  const local = {
    status: 'ok',
    targetLanguage: 'zh-CN',
    annotations: [
      { start: 30, end: 44, quote: 'pnpm run build', title: '构建', note: '说明' },
      { start: -1, end: 4, quote: 'no', title: '无效', note: '越界' },
    ],
  }
  assert.deepEqual(
    normalizeAnnotationView(local, 'zh-CN').annotations.map((item) => item.start),
    [30],
  )
  ui.annotationsKey = reviewKey(review)
  ui.annotations = local
  ui.annotationsPending = false
  const view = effectiveAnnotations(review, ui)
  assert.equal(view.status, 'ok')
  assert.equal(view.annotations.length, 1)
  assert.equal(needsAnnotations(review, ui), false)
  const fresh = createReviewUi(review)
  assert.equal(needsAnnotations(review, fresh), true)
})

test('renders the compact review card as one sheet without a banner', () => {
  const review = makeReview({ command: 'echo <script>' })
  const ui = createReviewUi(review)
  const html = renderReviewCard(makePending(review), { ui, pendingUi: {}, interactive: true })
  assert.doesNotMatch(html, /arf-strip/)
  assert.doesNotMatch(html, /全屏检查/)
  assert.doesNotMatch(html, /review-expand/)
  assert.match(html, /审查意见/)
  assert.match(html, /构建并写入工作区外/)
  assert.match(html, /查看原文/)
  assert.match(html, /补充说明/)
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /<script>/)
  assert.doesNotMatch(html, /arf-window-header/)
  const bodyAt = html.indexOf('arf-body--compact')
  const noteAt = html.indexOf('arf-note')
  const actionsAt = html.indexOf('arf-action-row')
  assert.ok(bodyAt >= 0 && noteAt > bodyAt && actionsAt > noteAt, 'the compact note belongs inside the scrolling body')
})

test('renders the fullscreen inspector without its own header', () => {
  const review = makeReview()
  const ui = createReviewUi(review)
  ui.expanded = true
  ui.reasonExpanded = true
  ui.codeWidth = 300
  ui.annotationsKey = reviewKey(review)
  ui.annotations = {
    status: 'ok',
    targetLanguage: 'zh-CN',
    annotations: [
      {
        start: review.command.indexOf('pnpm run build'),
        end: review.command.indexOf('pnpm run build') + 'pnpm run build'.length,
        quote: 'pnpm run build',
        title: '构建中继',
        note: '会执行中继服务的构建',
      },
    ],
  }
  const html = renderReviewCard(makePending(review), { ui, pendingUi: {}, interactive: true })
  assert.doesNotMatch(html, /arf-window-header/)
  assert.doesNotMatch(html, /review-exit-fullscreen/)
  assert.match(html, /评审批注/)
  assert.match(html, /构建中继/)
  assert.match(html, /arf-note-card/)
  assert.match(html, /arf-hit/)
  assert.match(html, /padding-left:2ch/)
})

test('uses the shell layout wrapping at connectors and option groups', () => {
  const command = 'pnpm test && pnpm run build --filter dsh-relay --output /tmp/out'
  const measure = (value) => Array.from(value).length * 6.6
  const layout = layoutShell(command, 210, measure)
  const rows = layout.flatMap((line) => line.rows)
  assert.ok(rows.length >= 3, `expected multiple visual rows: ${rows.length}`)
  assert.ok(command.slice(rows[0].start, rows[0].end).trimEnd().endsWith('&&'))
  assert.ok(rows.some((row) => row.indent > 0), 'option rows should be indented')
  assert.equal(rows.map((row) => command.slice(row.start, row.end)).join(''), command)
})

test('maps platform Enter chords to approval actions', () => {
  const none = { meta: false, control: false, alt: false, shift: false }
  assert.equal(approvalShortcutAction({ ...none, meta: true }, 'MacIntel'), 'allow')
  assert.equal(approvalShortcutAction({ ...none, control: true }, 'MacIntel'), null)
  assert.equal(approvalShortcutAction({ ...none, control: true }, 'Win32'), 'allow')
  assert.equal(approvalShortcutAction({ ...none, alt: true }, 'Win32'), 'reject')
  assert.equal(approvalShortcutAction({ ...none, meta: true, shift: true }, 'MacIntel'), null)
  assert.deepEqual(approvalShortcutHint('allow', 'MacIntel'), { keys: ['⌘', 'Enter'], aria: 'Meta+Enter' })
  assert.deepEqual(approvalShortcutHint('reject', 'Win32'), { keys: ['Alt', '+', 'Enter'], aria: 'Alt+Enter' })
})
