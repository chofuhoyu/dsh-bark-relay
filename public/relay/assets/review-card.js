/**
 * Relay-native rendering for dsh-auto-review-feedback approval snapshots.
 * The relay never executes the paired instance's browser bundle; this module
 * mirrors the plugin's review card with the relay's own DOM and request paths.
 */

import { layoutShell } from './review-shell.js'

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch])
}

function isObj(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const REASON_LINE_LIMIT = 3
const FALLBACK_WIDTH = 560
const CODE_GUTTER_WIDTH = 44
const CODE_RIGHT_PADDING = 10
const CODE_PIN_RESERVE = 28
const CODE_SAFETY = 8
const FALLBACK_CHAR_WIDTH = 7.8

const FOCUS_ICON = '<svg class="arf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V6a2 2 0 0 1 2-2h3"/><path d="M20 9V6a2 2 0 0 0-2-2h-3"/><path d="M4 15v3a2 2 0 0 0 2 2h3"/><path d="M20 15v3a2 2 0 0 1-2 2h-3"/><circle cx="12" cy="12" r="2.2"/></svg>'
const FULLSCREEN_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M21 16v5h-5" /></svg>'
const EXIT_FULLSCREEN_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3 3 9M15 21l6-6M21 9l-6-6M3 15l6 6" /></svg>'

/** Whether a value is a review snapshot the relay can render. */
export function isReviewSnapshot(value) {
  return isObj(value)
    && value.protocol === 1
    && typeof value.sessionId === 'string'
    && typeof value.callId === 'string'
    && typeof value.toolName === 'string'
    && isObj(value.reason)
    && isObj(value.config)
    && isObj(value.translation)
    && isObj(value.annotations)
}

/** Public config carried by a review snapshot. */
export function reviewConfig(review) {
  return isObj(review?.config) ? review.config : {}
}

/** Translation and annotation locale for a review snapshot. */
export function reviewLocale(review) {
  const config = reviewConfig(review)
  const target = String(config.resolvedTargetLanguage ?? config.targetLanguage ?? '')
  return target.toLowerCase().startsWith('en') ? 'en' : 'zh-CN'
}

/** Stable key for one review's local annotation result. */
export function reviewKey(review) {
  return `${review.callId}\u0000${reviewLocale(review)}`
}

/** Initial forward-checkbox state from the plugin config. */
export function initialForward(config) {
  if (config.forwardMode === 'always') return true
  if (config.forwardMode === 'never') return false
  return config.defaultForward === true
}

/** One pending review's transient browser state. */
export function createReviewUi(review) {
  const config = reviewConfig(review)
  return {
    note: '',
    forward: initialForward(config),
    busy: '',
    error: null,
    showOriginal: false,
    reasonExpanded: false,
    expanded: false,
    focusMode: false,
    rawMode: false,
    explainOperators: false,
    pinned: 0,
    hover: null,
    annotations: null,
    annotationsKey: '',
    annotationsPending: false,
    codeWidth: 0,
  }
}

/** Validate one annotation view returned by the relay route. */
export function normalizeAnnotationView(value, fallbackLocale) {
  const locale = typeof value?.targetLanguage === 'string' && value.targetLanguage !== ''
    ? value.targetLanguage
    : fallbackLocale
  if (!isObj(value)) return { status: 'failed', targetLanguage: locale }
  if (value.status === 'ok') {
    const annotations = []
    for (const candidate of Array.isArray(value.annotations) ? value.annotations : []) {
      if (!isObj(candidate)) continue
      const start = Number(candidate.start)
      const end = Number(candidate.end)
      if (!Number.isFinite(end) || !Number.isFinite(start) || start < 0 || end <= start) continue
      if (typeof candidate.quote !== 'string' || typeof candidate.title !== 'string' || typeof candidate.note !== 'string') continue
      annotations.push({ start, end, quote: candidate.quote, title: candidate.title, note: candidate.note })
    }
    annotations.sort((left, right) => left.start - right.start)
    return { status: 'ok', annotations, targetLanguage: locale }
  }
  if (value.status === 'skipped' || value.status === 'failed') {
    return { status: value.status, targetLanguage: locale }
  }
  return { status: 'failed', targetLanguage: locale }
}

/** The annotation view currently shown for one pending approval. */
export function effectiveAnnotations(review, ui) {
  const config = reviewConfig(review)
  const locale = reviewLocale(review)
  if (config.annotate === false) return { status: 'skipped', targetLanguage: locale }
  const key = reviewKey(review)
  const local = ui && ui.annotationsKey === key && isObj(ui.annotations) ? ui.annotations : null
  const snapshot = isObj(review.annotations) ? review.annotations : null
  if (local && local.status === 'ok') return normalizeAnnotationView(local, locale)
  if (snapshot && snapshot.status === 'ok') return normalizeAnnotationView(snapshot, locale)
  if (local && local.status === 'failed') return normalizeAnnotationView(local, locale)
  if (snapshot && snapshot.status === 'failed') return normalizeAnnotationView(snapshot, locale)
  if (local && local.status === 'loading') return { status: 'loading', targetLanguage: locale }
  if (snapshot && snapshot.status === 'loading') return { status: 'loading', targetLanguage: locale }
  if (snapshot) return normalizeAnnotationView(snapshot, locale)
  if (local) return normalizeAnnotationView(local, locale)
  return { status: 'skipped', targetLanguage: locale }
}

/** Whether opening the inspector still needs to ask the instance for annotations. */
export function needsAnnotations(review, ui) {
  if (!isReviewSnapshot(review) || reviewConfig(review).annotate === false) return false
  const key = reviewKey(review)
  if (ui.annotationsKey === key && isObj(ui.annotations)) return false
  const view = effectiveAnnotations(review, ui)
  return view.status === 'skipped' || view.status === 'idle'
}

function activePlatform() {
  if (typeof document !== 'undefined') {
    const declared = document.documentElement?.dataset?.platform
    if (typeof declared === 'string' && declared !== '') return declared
  }
  if (typeof navigator !== 'undefined' && typeof navigator.platform === 'string') return navigator.platform
  return ''
}

function usesCommand(platform) {
  return /darwin|mac|iphone|ipad/iu.test(platform)
}

/** Resolve the platform-specific Enter chord for an approval action. */
export function approvalShortcutAction(modifiers, platform = activePlatform()) {
  if (modifiers.shift) return null
  if (modifiers.alt) return modifiers.meta || modifiers.control ? null : 'reject'
  if (usesCommand(platform)) return modifiers.meta && !modifiers.control ? 'allow' : null
  return modifiers.control && !modifiers.meta ? 'allow' : null
}

/** Visible keycaps and aria-keyshortcuts for one approval action. */
export function approvalShortcutHint(shortcut, platform = activePlatform()) {
  const command = usesCommand(platform)
  if (shortcut === 'allow') {
    return command
      ? { keys: ['⌘', 'Enter'], aria: 'Meta+Enter' }
      : { keys: ['Ctrl', '+', 'Enter'], aria: 'Control+Enter' }
  }
  return command
    ? { keys: ['⌥', 'Enter'], aria: 'Alt+Enter' }
    : { keys: ['Alt', '+', 'Enter'], aria: 'Alt+Enter' }
}

function renderShortcutHint(hint) {
  const keys = hint.keys.map((key) => key === '+'
    ? '<kbd class="arf-shortcut-separator" aria-hidden="true">+</kbd>'
    : `<kbd>${escapeHtml(key)}</kbd>`).join('')
  return `<span class="arf-shortcut" aria-hidden="true">${keys}</span>`
}

function renderInlineCode(text) {
  return String(text ?? '').split(/(`[^`\n]+`)/g).map((piece) => {
    if (piece.length >= 2 && piece.startsWith('`') && piece.endsWith('`')) {
      return `<code>${escapeHtml(piece.slice(1, -1))}</code>`
    }
    return escapeHtml(piece)
  }).join('')
}

function noteLimit(config) {
  const value = Number(config.noteMaxChars)
  return Number.isFinite(value) && value > 0 ? value : 2000
}

function normalizeError(error) {
  if (typeof error === 'string') return { code: '', message: error }
  if (!isObj(error)) return null
  return {
    code: typeof error.code === 'string' ? error.code : '',
    message: typeof error.message === 'string' ? error.message : '',
  }
}

function formatErrorMessage(error, config) {
  switch (error.code) {
    case 'note-too-long': return `说明超过 ${noteLimit(config)} 字，请缩短后再提交`
    case 'note-disabled': return '当前配置不允许附带说明'
    case 'approval-not-pending': return '此审批已处理'
    case 'network': return '提交失败：网络错误'
    default: return `提交失败：${error.message || '未知错误'}`
  }
}

function reviewReasonState(pending, review, ui) {
  const config = reviewConfig(review)
  const translation = isObj(review.translation) ? review.translation : { status: 'skipped' }
  const translated = translation.status === 'ok' && typeof translation.text === 'string' && translation.text.trim() !== ''
    ? translation.text
    : ''
  const reviewer = typeof review.reason?.reviewer === 'string' ? review.reason.reviewer : ''
  const raw = typeof review.reason?.raw === 'string' ? review.reason.raw : ''
  const display = isObj(review.reason?.displayReason) ? review.reason.displayReason : null
  const locale = reviewLocale(review)
  let localized = ''
  if (display) {
    const lang = locale === 'en' ? 'en' : 'zh'
    if (typeof display[lang] === 'string' && display[lang] !== '') localized = display[lang]
    else if (typeof display.en === 'string' && display.en !== '') localized = display.en
    else if (typeof display.zh === 'string' && display.zh !== '') localized = display.zh
  }
  const original = reviewer || raw || localized || ''
  const pendingReason = typeof pending.reason === 'string' ? pending.reason : ''
  const base = review.kind === 'approval'
    ? (localized || raw || reviewer || pendingReason)
    : (original || pendingReason)
  const shown = translated !== '' && ui.showOriginal !== true ? translated : base
  const text = shown !== '' ? shown : '审查意见未提供原因。'
  return {
    text,
    original,
    translated,
    canToggle: translated !== '' && original !== '' && config.showOriginal !== false,
    showOriginal: ui.showOriginal === true,
    translationStatus: typeof translation.status === 'string' ? translation.status : 'skipped',
    translationEnabled: config.translate !== false && config.translationProvider !== 'off',
  }
}

function renderReason(pending, review, ui, expanded) {
  const reason = reviewReasonState(pending, review, ui)
  const showFull = Boolean(ui.reasonExpanded || expanded)
  const pid = escapeHtml(String(pending.id))
  const classes = ['arf-verdict', 'arf-verdict--card']
  if (showFull) classes.push('arf-verdict--expanded')
  const textClasses = ['arf-verdict-text', showFull ? 'arf-verdict-text--expanded' : 'arf-verdict-text--collapsed']
  const status = []
  if (reason.translationStatus === 'loading') status.push('<span class="arf-status">翻译中…</span>')
  else if (reason.translationStatus === 'failed') status.push('<span class="arf-status">翻译失败，已保留原文</span>')
  const privacy = reason.translationEnabled && reason.translationStatus !== 'skipped'
    ? '<span class="arf-info" role="img" tabindex="0" aria-label="评审意见、批注请求和翻译会发送给当前模型提供方。" title="评审意见、批注请求和翻译会发送给当前模型提供方。">i</span>'
    : ''
  const toggle = reason.canToggle
    ? `<button type="button" class="arf-verdict-toggle" data-action="review-toggle-original" data-pending-id="${pid}">${reason.showOriginal ? '收起原文' : '查看原文'}</button>`
    : ''
  return `<section class="${classes.join(' ')}" aria-label="审查意见" data-review-reason>
  <div class="arf-verdict-main">
    <div class="arf-verdict-head">
      <span class="arf-verdict-label">审查意见</span>
      ${status.join('')}
      ${privacy}
      <div class="arf-verdict-actions">${toggle}</div>
    </div>
    <div class="arf-verdict-reason">
      <div class="arf-verdict-measure" aria-hidden="true">${escapeHtml(reason.text)}</div>
      <div class="${textClasses.join(' ')}" data-review-reason-text tabindex="0">${escapeHtml(reason.text)}</div>
    </div>
    <div class="arf-verdict-foot">
      <button type="button" class="arf-verdict-more" data-action="review-toggle-reason" data-pending-id="${pid}" aria-expanded="${showFull}">${showFull ? '收起' : '展开'}</button>
    </div>
  </div>
</section>`
}

function renderCompactCommand(review) {
  const command = typeof review.command === 'string' ? review.command : ''
  if (command === '') return ''
  return `<div class="arf-compact-command">
    <span class="arf-compact-command-label">原始命令</span>
    <code class="arf-compact-command-code" title="${escapeHtml(command)}">${escapeHtml(command)}</code>
  </div>`
}

function renderNote(pending, review, ui, editable) {
  const config = reviewConfig(review)
  if (config.noteEnabled === false) return ''
  const max = noteLimit(config)
  const tooLong = ui.note.length > max
  const pid = escapeHtml(String(pending.id))
  const id = `review-note-${String(pending.id).replace(/[^A-Za-z0-9_-]/g, '-')}`
  return `<div class="arf-note arf-note--review">
    <div class="arf-note-head">
      <label class="arf-label" for="${escapeHtml(id)}">补充说明（可选，会随被拒调用转交给 agent）</label>
      <span class="arf-counter" data-review-counter data-over="${tooLong}">${ui.note.length} / ${max}</span>
    </div>
    <textarea class="arf-textarea" id="${escapeHtml(id)}" data-review-note data-pending-id="${pid}" placeholder="例如：不要删 build/，改用 pnpm clean" rows="2" ${editable ? '' : 'disabled'}>${escapeHtml(ui.note)}</textarea>
    <div class="arf-error" role="alert" data-review-note-error ${tooLong ? '' : 'hidden'}>${tooLong ? `说明超过 ${max} 字，请缩短后再提交` : ''}</div>
  </div>`
}

function renderProblem(pending, review, ui, pendingUi, editable, busyKind, interactive, submitted) {
  const config = reviewConfig(review)
  const pid = escapeHtml(String(pending.id))
  const uiError = normalizeError(ui.error)
  const answerError = typeof pendingUi?.error === 'string' && pendingUi.error !== '' ? pendingUi.error : ''
  const parts = []
  if (uiError) {
    const buttons = uiError.code !== 'note-too-long'
      ? `<button type="button" class="arf-btn arf-btn-ghost" data-action="review-retry" data-pending-id="${pid}" ${editable ? '' : 'disabled'}>重试</button><button type="button" class="arf-btn arf-btn-ghost" data-action="review-reject-without-note" data-pending-id="${pid}" ${editable ? '' : 'disabled'}>不带说明直接拒绝</button>`
      : ''
    parts.push(`<div class="arf-error" role="alert"><span>${escapeHtml(formatErrorMessage(uiError, config))}</span>${buttons}</div>`)
  } else if (answerError !== '') {
    parts.push(`<div class="arf-error" role="alert"><span>${escapeHtml(answerError)}</span></div>`)
  }
  if (!editable && busyKind === '') {
    const text = submitted ? '此审批已处理' : interactive ? '当前不可操作' : '当前不可操作'
    parts.push(`<div class="arf-status">${escapeHtml(text)}</div>`)
  }
  return parts.join('')
}

function renderActionRow(pending, review, ui, pendingUi, editable, busyKind, expanded, annotationCount, annotationsStatus) {
  const config = reviewConfig(review)
  const pid = escapeHtml(String(pending.id))
  const reviewer = typeof review.reason?.reviewer === 'string' ? review.reason.reviewer : ''
  const canForward = review.kind === 'review' && reviewer !== '' && config.forwardMode !== 'never'
  const forced = config.forwardMode === 'always'
  const noteVisible = config.noteEnabled !== false
  const sendsWithNote = (noteVisible && ui.note.trim() !== '') || (canForward && ui.forward === true)
  const tooLong = ui.note.length > noteLimit(config)
  const rejectLabel = busyKind === 'reject' ? '提交中…' : sendsWithNote ? '拒绝并发送说明' : '拒绝'
  const allowLabel = busyKind === 'allow' ? '提交中…' : '允许一次'
  const allowHint = approvalShortcutHint('allow')
  const rejectHint = approvalShortcutHint('reject')
  const annotationsKnown = annotationsStatus === 'ok'
  let forwardLabel
  if (!expanded || !annotationsKnown) {
    forwardLabel = forced ? '审查意见与批注将一并转交' : '一并转交审查意见与批注'
  } else {
    forwardLabel = forced
      ? `评审意见和 ${annotationCount} 条批注将一并转交`
      : `一并转交评审意见和 ${annotationCount} 条批注`
  }
  const forward = canForward
    ? `<label class="arf-check"><input type="checkbox" data-review-forward data-pending-id="${pid}" ${ui.forward === true ? 'checked' : ''} ${(!editable || forced) ? 'disabled' : ''}>${escapeHtml(forwardLabel)}</label>`
    : ''
  return `<div class="arf-action-row">
    ${forward}
    <div class="arf-actions">
      <button type="button" class="arf-btn arf-btn-outline arf-btn-reject" data-action="review-reject" data-pending-id="${pid}" ${(!editable || tooLong) ? 'disabled' : ''} aria-keyshortcuts="${rejectHint.aria}"><span data-review-reject-label>${escapeHtml(rejectLabel)}</span>${renderShortcutHint(rejectHint)}</button>
      <button type="button" class="arf-btn arf-btn-primary" data-action="review-allow" data-pending-id="${pid}" ${editable ? '' : 'disabled'} aria-keyshortcuts="${allowHint.aria}"><span data-review-allow-label>${escapeHtml(allowLabel)}</span>${renderShortcutHint(allowHint)}</button>
    </div>
  </div>`
}

function tokenClass(kind) {
  switch (kind) {
    case 'command': return 'arf-tok arf-tok-cmd'
    case 'option': return 'arf-tok arf-tok-opt'
    case 'string':
    case 'heredoc': return 'arf-tok arf-tok-str'
    case 'operator': return 'arf-tok arf-tok-op'
    case 'variable': return 'arf-tok arf-tok-var'
    case 'comment': return 'arf-tok arf-tok-comment'
    default: return 'arf-tok'
  }
}

function operatorHintText(token) {
  switch (token) {
    case ';': return '; 分隔前后两条命令'
    case '&&': return '&& 前一条成功后才执行后一条'
    case '||': return '|| 前一条失败后才执行后一条'
    case '|': return '| 把前一条命令的输出传给后一条'
    case '&': return '& 在后台执行前一条命令'
    case '|&': return '|& 把标准输出和标准错误一起传给下一条'
    default: return undefined
  }
}

function lineNumberAtOffset(command, offset) {
  const upto = Math.max(1, Math.min(command.length, offset))
  let line = 1
  for (let index = 0; index < upto; index += 1) {
    if (command.charCodeAt(index) === 10) line += 1
  }
  return line
}

function lineHasAnnotation(line, annotations) {
  if (line.end === line.start) return false
  return annotations.some((annotation) => annotation.start < line.end && annotation.end > line.start)
}

function rowPieces(line, row, annotations) {
  if (row.end <= row.start) return []
  const cuts = new Set([row.start, row.end])
  for (const token of line.tokens) {
    const start = Math.max(row.start, token.start)
    const end = Math.min(row.end, token.end)
    if (end > start) {
      cuts.add(start)
      cuts.add(end)
    }
  }
  for (const annotation of annotations) {
    const start = annotation.start - line.start
    const end = annotation.end - line.start
    const overlapStart = Math.max(row.start, start)
    const overlapEnd = Math.min(row.end, end)
    if (overlapEnd <= overlapStart) continue
    cuts.add(overlapStart)
    cuts.add(overlapEnd)
  }
  const sorted = [...cuts].sort((left, right) => left - right)
  const pieces = []
  for (let index = 0; index + 1 < sorted.length; index += 1) {
    const start = sorted[index]
    const end = sorted[index + 1]
    if (end <= start) continue
    let kind = 'plain'
    for (const token of line.tokens) {
      if (start >= token.start && start < token.end) {
        kind = token.kind
        break
      }
    }
    let note
    for (let annotationIndex = 0; annotationIndex < annotations.length; annotationIndex += 1) {
      const annotation = annotations[annotationIndex]
      if (annotation.start <= line.start + start && line.start + end <= annotation.end) {
        note = annotationIndex
        break
      }
    }
    const previous = pieces[pieces.length - 1]
    if (previous && previous.end === start && previous.kind === kind && previous.note === note) {
      pieces[pieces.length - 1] = { ...previous, end }
    } else {
      pieces.push({ start, end, kind, note })
    }
  }
  return pieces
}

function renderPins(pins, pinnedIndex, pid) {
  if (!pins || pins.length === 0) return ''
  return pins.map((index) => `<button type="button" class="arf-pin" data-action="review-annotation" data-review-pin="${index}" data-pending-id="${pid}" data-index="${index}" aria-label="定位批注 ${index + 1}" aria-pressed="${pinnedIndex === index}">${index + 1}</button>`).join('')
}

function renderCodeRow(line, row, rowIndex, annotations, pinsByEnd, ui, pinnedIndex, pid, explainOperators) {
  const pieces = rowPieces(line, row, annotations)
  const nodes = []
  let runNote
  let runPieces = []
  const flushRun = () => {
    if (runPieces.length === 0) return
    const endOffset = runPieces[runPieces.length - 1].end
    const pins = pinsByEnd.get(line.start + endOffset)
    const spans = runPieces.map((piece) => {
      const text = line.text.slice(piece.start, piece.end)
      if (explainOperators && piece.kind === 'operator' && operatorHintText(text) !== undefined) {
        const hint = operatorHintText(text)
        return `<button type="button" class="arf-opbtn" title="${escapeHtml(hint)}" aria-label="解释 ${escapeHtml(text)}">${escapeHtml(text)}</button>`
      }
      return `<span class="${tokenClass(piece.kind)}">${escapeHtml(text)}</span>`
    }).join('')
    if (runNote === undefined) {
      nodes.push(`<span>${spans}${renderPins(pins, pinnedIndex, pid)}</span>`)
    } else {
      const classes = ['arf-hit']
      if (pinnedIndex === runNote) classes.push('arf-hit--pinned')
      if (ui.hover === runNote) classes.push('arf-hit--hovered')
      nodes.push(`<mark class="${classes.join(' ')}" data-action="review-annotation" data-review-hit="${runNote}" data-pending-id="${pid}" data-index="${runNote}" style="--arf-order:${runNote}" title="${escapeHtml(annotations[runNote]?.title ?? '')}">${spans}${renderPins(pins, pinnedIndex, pid)}</mark>`)
    }
    runPieces = []
  }
  for (const piece of pieces) {
    if (piece.note !== runNote) {
      flushRun()
      runNote = piece.note
    }
    runPieces.push(piece)
  }
  flushRun()
  const indent = row.indent > 0 ? ` style="padding-left:${Number(row.indent)}ch"` : ''
  return `<div class="arf-code-row"${indent}>${nodes.join('')}</div>`
}

function renderCodeLine(line, collapsed, annotations, pinsByEnd, ui, pinnedIndex, pid, explainOperators) {
  const annotated = lineHasAnnotation(line, annotations)
  const classes = ['arf-code-line']
  if (annotated) classes.push('arf-code-line--annotated')
  if (collapsed) classes.push('arf-code-line--collapsed')
  const rows = line.rows.length > 0 ? line.rows : [{ start: 0, end: 0, indent: 0 }]
  return `<div class="${classes.join(' ')}" data-arf-line="${line.index + 1}"${collapsed ? ' aria-hidden="true"' : ''}>
    <div class="arf-code-line-clip">
      <div class="arf-code-line-inner">
        <div class="arf-code-gutter" aria-hidden="true"><span class="arf-ln">${line.index + 1}</span>${rows.slice(1).map(() => '<span class="arf-cont">↳</span>').join('')}</div>
        <div class="arf-code-rows">${rows.map((row, rowIndex) => renderCodeRow(line, row, rowIndex, annotations, pinsByEnd, ui, pinnedIndex, pid, explainOperators)).join('')}</div>
      </div>
    </div>
  </div>`
}

function fallbackMeasure(value) {
  return Array.from(String(value)).length * FALLBACK_CHAR_WIDTH
}

let cachedMeasure = null
let cachedMeasureKey = ''

function shellMeasure() {
  const mobile = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(max-width: 720px)').matches
  const size = mobile ? 11 : 12
  const key = String(size)
  if (cachedMeasure !== null && cachedMeasureKey === key) return cachedMeasure
  cachedMeasureKey = key
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')
      if (context !== null) {
        context.font = `${size}px "Cascadia Code", "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace`
        const cache = new Map()
        cachedMeasure = (value) => {
          const known = cache.get(value)
          if (known !== undefined) return known
          const width = context.measureText(value).width
          cache.set(value, width)
          return width
        }
        return cachedMeasure
      }
    } catch {
      // Fall back to the fixed-width estimate below.
    }
  }
  cachedMeasure = fallbackMeasure
  return cachedMeasure
}

function renderCodeLines(command, annotations, ui, pid, explainOperators) {
  const width = Number(ui.codeWidth) > 0 ? Number(ui.codeWidth) : FALLBACK_WIDTH
  const maxContent = Math.max(96, width - CODE_GUTTER_WIDTH - CODE_RIGHT_PADDING - CODE_PIN_RESERVE - CODE_SAFETY)
  const layout = layoutShell(command, maxContent, shellMeasure())
  const pinsByEnd = new Map()
  annotations.forEach((annotation, index) => {
    const bucket = pinsByEnd.get(annotation.end)
    if (bucket === undefined) pinsByEnd.set(annotation.end, [index])
    else bucket.push(index)
  })
  const pinned = annotations.length === 0 ? 0 : Math.min(Math.max(0, Number(ui.pinned) || 0), annotations.length - 1)
  const rendered = []
  let hiddenCount = 0
  for (const line of layout) {
    const annotated = lineHasAnnotation(line, annotations)
    const collapsed = ui.focusMode === true && !annotated
    if (ui.focusMode === true && annotated && hiddenCount > 0) {
      rendered.push(`<div class="arf-fold-row" aria-hidden="true"><span class="arf-fold-gutter"></span><i></i><span>${hiddenCount} 行已折叠</span><i></i></div>`)
      hiddenCount = 0
    }
    if (collapsed) hiddenCount += 1
    rendered.push(renderCodeLine(line, collapsed, annotations, pinsByEnd, ui, pinned, pid, explainOperators))
  }
  if (ui.focusMode === true && hiddenCount > 0) {
    rendered.push(`<div class="arf-fold-row" aria-hidden="true"><span class="arf-fold-gutter"></span><i></i><span>${hiddenCount} 行已折叠</span><i></i></div>`)
  }
  return rendered.join('')
}

function renderAnnotationsRail(view, pending, review, ui, command, annotationEnabled) {
  if (!annotationEnabled) return ''
  const pid = escapeHtml(String(pending.id))
  const loading = view.status === 'loading'
  const count = view.status === 'ok' ? view.annotations.length : 0
  const pinned = count === 0 ? 0 : Math.min(Math.max(0, Number(ui.pinned) || 0), count - 1)
  const hint = loading ? '评审 agent 正在定位问题' : '按位置排序'
  const cards = []
  if (loading) {
    cards.push(`<div class="arf-rail-skeleton" aria-hidden="true">${[0, 1].map(() => '<div class="arf-skeleton-card"><i class="arf-skeleton-pill"></i><i class="arf-skeleton-line arf-skeleton-line--72"></i><i class="arf-skeleton-line arf-skeleton-line--90"></i><i class="arf-skeleton-line arf-skeleton-line--58"></i></div>').join('')}</div>`)
  } else if (view.status === 'failed') {
    cards.push('<div class="arf-rail-state">批注暂时无法生成，仍可查看评审意见与原始命令。</div>')
  } else if (view.status === 'skipped' || count === 0) {
    cards.push(`<div class="arf-rail-state">${view.status === 'skipped' ? '命令批注已关闭。' : '评审 agent 没有圈出具体片段，请看整体评审意见。'}</div>`)
  } else {
    view.annotations.forEach((annotation, index) => {
      const classes = ['arf-note-card']
      if (pinned === index) classes.push('arf-note-card--pinned')
      if (ui.hover === index) classes.push('arf-note-card--hovered')
      cards.push(`<button type="button" class="${classes.join(' ')}" data-action="review-annotation" data-review-note="${index}" data-pending-id="${pid}" data-index="${index}" style="--arf-order:${index}" aria-pressed="${pinned === index}">
        <span class="arf-note-top"><span class="arf-note-num">${index + 1}</span><span class="arf-note-kind">${escapeHtml(annotation.title)}</span><span class="arf-note-loc">L${lineNumberAtOffset(command, annotation.start)}</span></span>
        <span class="arf-note-body">${renderInlineCode(annotation.note)}</span>
        <span class="arf-note-quote">${escapeHtml(annotation.quote)}</span>
      </button>`)
    })
  }
  return `<aside class="arf-rail" aria-label="评审批注">
    <div class="arf-rail-head"><span>评审批注</span><span class="arf-rail-count">${loading ? '…' : count}</span><span class="arf-rail-hint">${hint}</span></div>
    <div class="arf-rail-list">${cards.join('')}</div>
  </aside>`
}

function renderInspector(pending, review, ui, config, view, annotationEnabled, annotationCount, annotating, command) {
  const pid = escapeHtml(String(pending.id))
  const pinned = annotationCount === 0 ? 0 : Math.min(Math.max(0, Number(ui.pinned) || 0), annotationCount - 1)
  const annotations = view.status === 'ok' ? view.annotations : []
  const code = ui.rawMode === true
    ? `<pre class="arf-raw-code" aria-label="原始命令">${escapeHtml(command)}</pre>`
    : `<div class="arf-code-lines">${renderCodeLines(command, annotations, ui, pid, ui.explainOperators === true)}</div>`
  return `<section class="arf-inspector${annotationEnabled ? '' : ' arf-inspector--single'}" aria-label="命令检查器" aria-busy="${annotating}" data-review-inspector data-arf-pinned="${pinned}" data-arf-hover="${ui.hover === null || ui.hover === undefined ? '' : String(ui.hover)}">
    <div class="arf-stage">
      <div class="arf-stage-bar">
        <span class="arf-panel-label">原始命令</span>
        <button type="button" role="switch" class="arf-explain-toggle" aria-checked="${ui.explainOperators === true}" title="解释分隔符" data-action="review-explain" data-pending-id="${pid}"><span class="arf-switch" aria-hidden="true"><i></i></span><span>解释分隔符</span></button>
        <div class="arf-stage-tools">
          <button type="button" class="arf-toolbtn arf-toolbtn--icon" aria-pressed="${ui.focusMode === true}" aria-label="${ui.focusMode === true ? '显示全部' : '聚焦问题'}" title="只显示被批注的原始行" data-action="review-focus" data-pending-id="${pid}" ${annotationCount === 0 ? 'disabled' : ''}>${FOCUS_ICON}</button>
          <button type="button" class="arf-toolbtn" aria-pressed="${ui.rawMode === true}" title="查看或退出原始命令视图" data-action="review-raw" data-pending-id="${pid}"><span>${ui.rawMode === true ? '格式化视图' : '原始视图'}</span></button>
          <button type="button" class="arf-toolbtn" title="复制原始命令" aria-label="复制原始命令" data-action="review-copy" data-pending-id="${pid}"><span>复制</span></button>
        </div>
      </div>
      <div class="arf-code-viewport" data-review-code>${code}</div>
    </div>
    ${renderAnnotationsRail(view, pending, review, ui, command, annotationEnabled)}
  </section>`
}

function renderExpandedCard(pending, review, ui, pendingUi, editable, busyKind, view, reasonHtml, inspectorHtml, noteHtml, problemHtml, actionsHtml, pid, annotating) {
  const translationStatus = isObj(review.translation) && typeof review.translation.status === 'string' ? review.translation.status : 'skipped'
  const loadingBar = annotating || translationStatus === 'loading'
    ? '<div class="arf-window-loading" role="progressbar" aria-label="评审 agent 正在定位问题"></div>'
    : ''
  return `<div class="arf-card arf-card--review arf-card--window" data-arf-card="window">
    <header class="arf-window-header">
      <div>
        <div class="arf-window-kicker"><span class="arf-dot" aria-hidden="true"></span>${busyKind === '' ? '等待你的决定' : '提交中…'}</div>
        <h2 class="arf-window-title">检查命令</h2>
        <p class="arf-window-subtitle">Auto review 拒绝了此调用</p>
      </div>
      <div class="arf-window-actions">
        <button type="button" class="arf-window-exit" data-action="review-exit-fullscreen" data-pending-id="${pid}">${EXIT_FULLSCREEN_ICON}<span>退出全屏</span></button>
      </div>
    </header>
    <div class="arf-body arf-body--review arf-window-body" role="group" aria-label="自动审查反馈审批卡片" tabindex="0">
      ${loadingBar}
      ${reasonHtml}
      ${inspectorHtml}
      ${noteHtml}
      ${problemHtml}
    </div>
    ${actionsHtml}
  </div>`
}

function renderCompactCard(pending, review, ui, pendingUi, editable, busyKind, reasonHtml, problemHtml, noteHtml, actionsHtml) {
  const compactCommand = renderCompactCommand(review)
  const pid = escapeHtml(String(pending.id))
  return `<div class="arf-card arf-card--review arf-card--compact" data-arf-card="inline">
    <div class="arf-strip">
      <span class="arf-dot" aria-hidden="true"></span>
      <span>${busyKind === '' ? '等待你的决定' : '提交中…'}</span>
      <span class="arf-strip-sep" aria-hidden="true">|</span>
      <span class="arf-strip-title">Auto review 拒绝了此调用</span>
      <button type="button" class="arf-inspect-btn arf-inspect-btn--strip" data-action="review-expand" data-pending-id="${pid}" aria-expanded="false">${FULLSCREEN_ICON}<span>全屏检查</span></button>
    </div>
    <div class="arf-body arf-body--review arf-body--compact" role="group" aria-label="自动审查反馈审批卡片" tabindex="0">
      ${compactCommand}
      ${reasonHtml}
      ${problemHtml}
    </div>
    ${noteHtml}
    ${actionsHtml}
  </div>`
}

/**
 * Render one pending review approval as the relay's own card.
 * @param {object} pending - pending approval carrying a review snapshot.
 * @param {{ ui: object, pendingUi: object, interactive: boolean }} options - relay page state.
 * @returns {string} escaped HTML for the pending card.
 */
export function renderReviewCard(pending, options) {
  const ui = options.ui
  const pendingUi = options.pendingUi || {}
  const interactive = options.interactive === true
  const review = pending.review
  const config = reviewConfig(review)
  const pid = escapeHtml(String(pending.id))
  const expanded = ui.expanded === true
  const pendingSubmitting = pendingUi.submitting === true
  const pendingSubmitted = pendingUi.submitted === true
  const busyKind = ui.busy || (pendingSubmitting
    ? (pendingUi.choice === 'allowed-once' ? 'allow' : pendingUi.choice === 'rejected' ? 'reject' : '')
    : '')
  const editable = interactive && !pendingSubmitting && !pendingSubmitted && !ui.busy
  const view = effectiveAnnotations(review, ui)
  const annotationEnabled = config.annotate !== false
  const annotationCount = view.status === 'ok' ? view.annotations.length : 0
  const annotating = view.status === 'loading'
  const command = typeof review.command === 'string' ? review.command : ''
  const reasonHtml = renderReason(pending, review, ui, expanded)
  const inspectorHtml = command === ''
    ? ''
    : renderInspector(pending, review, ui, config, view, annotationEnabled, annotationCount, annotating, command)
  const noteHtml = renderNote(pending, review, ui, editable)
  const problemHtml = renderProblem(pending, review, ui, pendingUi, editable, busyKind, interactive, pendingSubmitted)
  const actionsHtml = renderActionRow(pending, review, ui, pendingUi, editable, busyKind, expanded, annotationCount, view.status)
  const card = expanded
    ? renderExpandedCard(pending, review, ui, pendingUi, editable, busyKind, view, reasonHtml, inspectorHtml, noteHtml, problemHtml, actionsHtml, pid, annotating)
    : renderCompactCard(pending, review, ui, pendingUi, editable, busyKind, reasonHtml, problemHtml, noteHtml, actionsHtml)
  return `<section class="pending-card review-card arf-review-surface${expanded ? ' review-card--expanded' : ''}" data-pending-id="${pid}" data-pending-kind="approval" data-review-card="${pid}" aria-label="审查审批请求">${card}</section>`
}

/** Add overflow state to rendered reason cards after layout. */
export function syncReviewDecorations(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return
  for (const section of root.querySelectorAll('.arf-verdict')) {
    const measure = section.querySelector('.arf-verdict-measure')
    const text = section.querySelector('.arf-verdict-text')
    if (!measure || !text) continue
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(text) : null
    const fontSize = parseFloat(style?.fontSize || '') || 12.5
    const lineHeight = parseFloat(style?.lineHeight || '') || fontSize * 1.55
    const measured = measure.getBoundingClientRect().height || measure.scrollHeight || 0
    const overflow = measured > lineHeight * REASON_LINE_LIMIT + 1
    section.classList.toggle('arf-verdict--overflow', overflow)
    if (!overflow) {
      section.classList.remove('arf-verdict--expanded')
      text.classList.remove('arf-verdict-text--expanded')
      text.classList.add('arf-verdict-text--collapsed')
    }
  }
}
