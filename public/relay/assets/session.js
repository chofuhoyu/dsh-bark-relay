/* DSH Relay Server — Session console
 * Pure ES module. Every server/plugin-derived string is rendered as untrusted.
 */

import { computeViewportFrame } from './viewport.js';
import { deriveStatsSummary, deriveStatsDetail } from './stats.js';
import { appendPendingBlockers } from './blockers.js';
import { renderMarkdown } from './markdown.js';
import { readSessionCache, writeSessionCache, removeSessionCache } from './local-cache.js';
import {
  approvalShortcutAction,
  createReviewUi,
  effectiveAnnotations,
  isReviewSnapshot,
  needsAnnotations,
  normalizeAnnotationView,
  renderReviewCard,
  reviewKey,
  reviewLocale,
  syncReviewDecorations,
} from './review-card.js';

let API_BASE = ''
let mounted = false
let mountSeq = 0
let sessionTemplate = ''
let localCacheTimer = 0

/** Manual entry and pasted links share the server's Crockford normalization. */
function normalizeSessionToken(value) {
  return String(value ?? '').trim().toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1')
}

function createSessionState(token = '') {
  return {
    token,
    ws: null,
    wsState: 'connecting',
    everOpened: false,
    hadDisconnect: false,
    awaitingSync: true,
    reconnectAttempt: 0,
    reconnectTimer: null,
    heartbeatTimer: null,
    lastServerAt: 0,
    welcome: null,
    title: '',
    sessionId: '',
    generation: null,
    online: null,
    viewLoaded: false,
    messagesMap: new Map(),
    pending: [],
    pendingSignature: '',
    pendingUi: {},
    reviewUi: {},
    reviewFullscreenPid: '',
    pendingRequests: new Map(),
    answerWaiters: new Map(),
    running: false,
    streaming: null,
    hasMore: false,
    historyCursor: null,
    historyLoading: false,
    historyError: '',
    requestSeq: 0,
    composerText: '',
    sending: false,
    composerError: '',
    optimistic: [],
    echoMatchedMessageIds: new Set(),
    suppressEnterIds: new Set(),
    imagePreviewByAttachmentId: new Map(),
    attachments: [],
    attachmentSeq: 0,
    queue: [],
    queueBusyId: '',
    sendMode: 'queue',
    todos: [],
    todoCollapsed: true,
    stats: null,
    statsOpen: false,
    permission: null,
    permissionBusy: false,
    blockerOpen: false,
    blockerReturnFocus: null,
    blockerReturnPendingId: '',
    displayMode: 'compact',
    forceScrollOnNextView: false,
    unseen: false,
    locked: null,
    lightboxReturnFocus: null,
    instanceId: '',
    instanceLabel: '',
  }
}

let state = createSessionState()
const MAX_FILE_BYTES = 128 * 1024 * 1024
const MAX_ATTACHMENTS = 30
const MAX_DISPLAY_MESSAGES = 800
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const DAY_MS = 86_400_000
const PERMISSION_LABELS = {
  'read-only': '仅只读',
  'workspace-write': '工作区可写',
  'danger-full-access': '完全访问',
  auto: '自动审查',
};

const DISPLAY_MODES = ['compact', 'standard', 'detailed', 'verbose'];
const DISPLAY_MODE_LABELS = { compact: '简洁', standard: '标准', detailed: '详细', verbose: '完全展开' };
const DISPLAY_MODE_HINTS = {
  compact: '过程合并为一张卡片，只保留 Prompt 与回答',
  standard: '过程逐项单行显示，细节默认收起',
  detailed: '工具调用显示两行卡片，可展开参数与结果',
  verbose: '自动展开全部思考与工具详情',
};

const ICONS = {
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  alert: '<path d="M12 3 2.8 19h18.4L12 3Z"/><path d="M12 9v4.5M12 16.5h.01"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.2 12.3 2.6 2.6 5-5.3"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  terminal: '<path d="m5 7 4 5-4 5M12 17h7"/>',
  shield: '<path d="M12 3 5 6v5c0 4.4 2.9 8 7 10 4.1-2 7-5.6 7-10V6l-7-3Z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
  message: '<path d="M4 5h16v11H9l-5 4V5Z"/><path d="M8 9h8M8 12.5h5"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  chevronUp: '<path d="m6 15 6-6 6 6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/>',
  file: '<path d="M6 3h8l4 4v14H6V3Z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.8-4M4 4v4h4M4 13a8 8 0 0 0 14.8 4M20 20v-4h-4"/>',
  wifiOff: '<path d="m3 3 18 18M8.5 14.5a5 5 0 0 1 6.6-.4M5.3 10.7a10 10 0 0 1 2.8-1.8M14.4 8.4A10 10 0 0 1 18.7 11M12 19h.01"/>',
  lock: '<rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  layers: '<path d="M12 3 4 7l8 4 8-4-8-4Z"/><path d="m4 12 8 4 8-4M4 17l8 4 8-4"/>',
  queue: '<path d="M5 7h14M5 12h14M5 17h9"/><circle cx="19" cy="17" r="1"/>',
  checklist: '<path d="m4 7 1.6 1.6L8 6M4 12l1.6 1.6L8 11M4 17l1.6 1.6L8 16M11.5 7H20M11.5 12H20M11.5 17H20"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
  gauge: '<path d="M4.5 17a9 9 0 1 1 15 0"/><path d="m12 13 4-4"/><circle cx="12" cy="14" r="1.5"/>',
  database: '<ellipse cx="12" cy="5.5" rx="7" ry="3"/><path d="M5 5.5v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6M5 11.5v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
  spark: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3Z"/><path d="M18.5 15l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1Z"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  logout: '<path d="M10 5H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9"/>',
  settings: '<path d="M4 7h8M16 7h4M4 17h4M12 17h8"/><circle cx="14" cy="7" r="2.2"/><circle cx="10" cy="17" r="2.2"/>',
};

/* --------------------------------------------------------------------------
   Helpers
   -------------------------------------------------------------------------- */

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
}
function icon(name, size = 16) {
  return `<svg viewBox="0 0 24 24" width="${Number(size) || 16}" height="${Number(size) || 16}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.info}</svg>`;
}
function $(selector, root = document) { return root.querySelector(selector); }
function $all(selector, root = document) { return [...root.querySelectorAll(selector)]; }
function isObj(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function asArray(value) { return Array.isArray(value) ? value : []; }
function permissionLabel(value, fallback) {
  return PERMISSION_LABELS[value] || String(fallback || value || '');
}
function normalizePermission(value) {
  if (!isObj(value)) return null;
  const options = [];
  for (const raw of asArray(value.options)) {
    if (!isObj(raw)) continue;
    const optionValue = String(raw.value ?? '').trim();
    if (!optionValue || optionValue === 'custom' || options.some((item) => item.value === optionValue)) continue;
    options.push({
      value: optionValue,
      name: permissionLabel(optionValue, raw.name),
      description: String(raw.description ?? ''),
    });
    if (options.length >= 20) break;
  }
  if (options.length === 0) return null;
  const defaultPreset = String(value.defaultPreset ?? '');
  let current = String(value.current ?? '');
  if (!options.some((item) => item.value === current)) current = defaultPreset || options[0].value;
  return { current, options, defaultPreset };
}
function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }

function fmtBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[i]}`;
}

function normalizeTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e11 ? value * 1000 : value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) return n < 1e11 ? n * 1000 : n;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

const clockFormatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const fullFormatter = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
function fmtClock(ms) { return Number.isFinite(ms) ? clockFormatter.format(new Date(ms)) : ''; }
function fmtFull(ms) { return Number.isFinite(ms) ? fullFormatter.format(new Date(ms)) : ''; }

function startOfLocalDay(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function dayLabel(ms) {
  const now = new Date();
  const targetStart = startOfLocalDay(ms);
  const todayStart = startOfLocalDay(now.getTime());
  const diffDays = Math.round((todayStart - targetStart) / DAY_MS);
  if (diffDays === 0) return '今天';
  if (diffDays === 1) return '昨天';
  const d = new Date(ms);
  const options = { month: 'long', day: 'numeric', weekday: 'short' };
  if (d.getFullYear() !== now.getFullYear()) options.year = 'numeric';
  try { return new Intl.DateTimeFormat('zh-CN', options).format(d); } catch { return `${d.getMonth() + 1}月${d.getDate()}日`; }
}

function errorText(error, fallback = '操作没有成功，请稍后重试。') {
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (isObj(error) && typeof error.message === 'string' && error.message.trim()) return error.message.trim();
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function localizeError(error, fallback = '操作没有成功，请稍后重试。') {
  const raw = errorText(error, fallback);
  const code = isObj(error) ? error.code : (error && typeof error === 'object' ? error.code : '');
  const map = {
    offline: 'DSH 实例当前离线。',
    revoked: '会话链接已失效。',
    invalid_size: '附件大小超出允许范围（最大 128 MB）。',
    too_large: '附件过大，超过服务器允许的大小。',
    invalid_attachment: '附件已失效，请移除后重新添加。',
    not_found: '附件或会话不存在，可能已过期。',
    incomplete: '附件上传不完整，请重试。',
    empty: '消息内容不能为空。',
    empty_chunk: '上传数据为空，请重试。',
    invalid_state: '上传状态已变化，请重试。',
    offset_mismatch: '上传发生偏移错误，请重试。',
    chunk_too_large: '附件分片过大，请重试。',
    bad_mode: '发送方式无效，请刷新页面后重试。',
    steer_unavailable: '当前轮次已不再接受插队，消息仍在队列中。',
    'session/steer-unavailable': '当前轮次已不再接受插队，消息仍在队列中。',
    queue_item_not_found: '这条消息已开始处理，无法再插队。',
    'session/queue-item-not-found': '这条消息已开始处理，无法再插队。',
  };
  if (code && map[code]) return map[code];
  if (/DSH instance is offline/i.test(raw)) return 'DSH 实例当前离线。';
  if (/Link is not active|link is no longer active/i.test(raw)) return '会话链接已失效。';
  return raw || fallback;
}

function makeRequestId(prefix = 'req') {
  state.requestSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${state.requestSeq.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/* --------------------------------------------------------------------------
   Toast
   -------------------------------------------------------------------------- */

function showToast(message, tone = 'success', { duration = 4200 } = {}) {
  const region = $('#toastRegion');
  if (!region) return;
  const node = document.createElement('div');
  node.className = `toast ${tone}`;
  node.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  const iconName = tone === 'error' ? 'alert' : tone === 'info' ? 'info' : 'checkCircle';
  node.innerHTML = `<span class="toast-icon">${icon(iconName, 16)}</span><span class="toast-text">${esc(message)}</span><button type="button" class="toast-close" aria-label="关闭提示">${icon('x', 13)}</button>`;
  const close = () => {
    if (!node.isConnected || node.classList.contains('is-leaving')) return;
    node.classList.add('is-leaving');
    window.setTimeout(() => node.remove(), 200);
  };
  node.querySelector('.toast-close')?.addEventListener('click', close);
  region.appendChild(node);
  while (region.children.length > 3) region.firstElementChild?.remove();
  window.setTimeout(close, Math.max(1500, duration));
}

/* --------------------------------------------------------------------------
   Message normalization, formatting, and merge helpers
   -------------------------------------------------------------------------- */

function normalizeMessage(raw) {
  if (!isObj(raw)) return null;
  let seq = Number(raw.seq);
  if (!Number.isFinite(seq) || seq < 0) seq = 0;
  const baseId = raw.id !== undefined && raw.id !== null && String(raw.id) !== ''
    ? String(raw.id)
    : `${String(raw.role || 'message')}:${seq}:${String(raw.time ?? '')}`;
  const role = ['user', 'assistant', 'system', 'tool', 'context'].includes(raw.role) ? raw.role : 'assistant';
  return { ...raw, id: baseId, seq, role, time: normalizeTime(raw.time) };
}

function compareMessages(a, b) {
  if (a.seq !== b.seq) return a.seq - b.seq;
  const ta = Number.isFinite(a.time) ? a.time : 0;
  const tb = Number.isFinite(b.time) ? b.time : 0;
  if (ta !== tb) return ta - tb;
  return String(a.id).localeCompare(String(b.id));
}

function getCombinedMessages() {
  const sorted = [...state.messagesMap.values()].sort(compareMessages);
  return sorted.length > MAX_DISPLAY_MESSAGES ? sorted.slice(sorted.length - MAX_DISPLAY_MESSAGES) : sorted;
}

function getThreadMessages() {
  const sorted = [...state.messagesMap.values(), ...state.optimistic].sort(compareMessages);
  return sorted.length > MAX_DISPLAY_MESSAGES ? sorted.slice(sorted.length - MAX_DISPLAY_MESSAGES) : sorted;
}

function isHumanUserMessage(message) {
  return message.role === 'user' && !legacyContextInfo(message);
}

function isContextLikeMessage(message) {
  return message.role === 'context' || (message.role === 'user' && Boolean(legacyContextInfo(message)));
}

function assistantReplyBlocks(message) {
  return asArray(message.blocks).filter((block) => isObj(block) && block.type !== 'reasoning');
}

function hasAssistantReply(message) {
  if (!message || message.role !== 'assistant') return false;
  return assistantReplyBlocks(message).some((block) => {
    if (block.type === 'text') return String(block.text ?? '').trim() !== '';
    return block.type === 'image' || block.type === 'file';
  });
}

function replyOnlyMessage(message) {
  const blocks = assistantReplyBlocks(message);
  return blocks.length === asArray(message.blocks).length ? message : { ...message, blocks };
}

function buildLinearDisplayItems(messages) {
  const displayItems = [];
  let contextRun = [];
  const flushContextRun = () => {
    if (!contextRun.length) return;
    if (contextRun.length === 1) displayItems.push({ kind: 'message', message: contextRun[0] });
    else displayItems.push({
      kind: 'context-group',
      id: `context-group:${contextRun[0].id}:${contextRun[contextRun.length - 1].id}`,
      time: contextRun[0].time,
      messages: contextRun.slice(),
    });
    contextRun = [];
  };
  for (const message of messages) {
    if (isContextLikeMessage(message)) contextRun.push(message);
    else { flushContextRun(); displayItems.push({ kind: 'message', message }); }
  }
  flushContextRun();
  return displayItems;
}

function groupProcessContexts(entries) {
  const out = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    if (run.length === 1) out.push(run[0]);
    else out.push({ kind: 'context-group', messages: run.map((entry) => entry.message) });
    run = [];
  };
  for (const entry of entries) {
    if (entry.kind === 'message' && isContextLikeMessage(entry.message)) { run.push(entry); continue; }
    flush();
    out.push(entry);
  }
  flush();
  return out;
}

/**
 * The compact transcript folds a whole turn (everything between two human
 * prompts) into one process disclosure. Only the prompt, the latest reply
 * and system notices stay outside it; expanding reveals every hidden step.
 */
function buildCompactDisplayItems(messages) {
  const chunks = [];
  let current = null;
  for (const message of messages) {
    if (!current || isHumanUserMessage(message)) {
      current = { messages: [] };
      chunks.push(current);
    }
    current.messages.push(message);
  }
  const streamingActive = Boolean(state.running && state.streaming
    && (String(state.streaming.text ?? '').trim() !== '' || String(state.streaming.reasoning ?? '').trim() !== ''));
  const items = [];
  chunks.forEach((chunk, index) => {
    const active = state.running && index === chunks.length - 1;
    let visibleReply = null;
    if (!(active && streamingActive)) {
      for (let i = chunk.messages.length - 1; i >= 0; i -= 1) {
        const message = chunk.messages[i];
        if (message.role === 'assistant' && hasAssistantReply(message)) { visibleReply = message; break; }
      }
    }
    const entries = [];
    for (const message of chunk.messages) {
      if (isHumanUserMessage(message)) continue;
      if (message.role === 'system') continue;
      if (message.role === 'assistant') {
        if (visibleReply && message.id === visibleReply.id) {
          asArray(message.blocks).forEach((block, blockIndex) => {
            if (isObj(block) && block.type === 'reasoning') {
              entries.push({
                kind: 'reasoning',
                id: `${message.id}:reasoning:${blockIndex}`,
                messageId: message.id,
                text: String(block.text ?? ''),
              });
            }
          });
          continue;
        }
        entries.push({ kind: 'message', message });
        continue;
      }
      entries.push({ kind: 'message', message });
    }
    const chunkItems = [];
    for (const message of chunk.messages) {
      if (isHumanUserMessage(message)) chunkItems.push({ kind: 'message', message });
    }
    if (entries.length > 0 || active) {
      chunkItems.push({
        kind: 'process',
        id: `process:${chunk.messages[0].id}`,
        time: chunk.messages[0].time,
        active,
        entries: groupProcessContexts(entries),
        entryCount: entries.length,
      });
    }
    for (const message of chunk.messages) {
      if (visibleReply && message.id === visibleReply.id) chunkItems.push({ kind: 'message', message: replyOnlyMessage(message) });
      else if (message.role === 'system') chunkItems.push({ kind: 'message', message });
    }
    items.push(...chunkItems);
  });
  return items;
}

function attachmentSrc(attachment, kind) {
  if (isObj(attachment) && typeof attachment.previewUrl === 'string' && attachment.previewUrl !== '') {
    return attachment.previewUrl;
  }
  const id = isObj(attachment) ? attachment.attachmentId ?? attachment.id : undefined;
  if (id === undefined || id === null || String(id) === '') return '';
  return `${API_BASE}/attachments/${encodeURIComponent(String(id))}?kind=${kind === 'image' ? 'image' : 'file'}`;
}

function prettyPreformatted(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    try { return JSON.stringify(value, null, 2); } catch { return String(value); }
  }
  const trimmed = value.trim();
  if (!trimmed) return '';
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try { return JSON.stringify(JSON.parse(trimmed), null, 2); } catch { /* keep raw text */ }
  }
  return value;
}

function compactPreview(text) {
  const single = String(text ?? '').replace(/\s+/g, ' ').trim();
  return single.length > 96 ? `${single.slice(0, 96)}…` : single;
}

/** Hide a provider-issued signature wrapper while keeping displayable reasoning. */
function reasoningDisplayText(value) {
  const text = typeof value === 'string' ? value : '';
  if (text[0] !== '<') return text;
  if ('<signature>'.startsWith(text)) return '';
  if (!text.startsWith('<signature>')) return text;
  const end = text.indexOf('</signature>', '<signature>'.length);
  if (end === -1) return '';
  let start = end + '</signature>'.length;
  while (start < text.length) {
    if (text[start] === '\n') start += 1;
    else if (text[start] === '\r' && text[start + 1] === '\n') start += 2;
    else break;
  }
  return text.slice(start);
}

function renderReasoningBlock(rawText) {
  const text = reasoningDisplayText(String(rawText ?? ''));
  if (text.trim() === '') return '';
  const preview = compactPreview(text).replace(/\*\*/g, '');
  return `<details class="think-disclosure"${state.displayMode === 'verbose' ? ' open' : ''}>
    <summary class="think-summary">
      <span class="think-icon" aria-hidden="true">${icon('spark', 13)}</span>
      <span class="think-label">思考</span>
      <span class="think-preview">${esc(preview)}</span>
      <span class="think-chevron" aria-hidden="true">${icon('chevronDown', 13)}</span>
    </summary>
    <div class="think-body"><div class="md">${renderMarkdown(text)}</div></div>
  </details>`;
}

function renderImageBlock(block) {
  const att = isObj(block.attachment) ? block.attachment : block;
  const remoteSrc = attachmentSrc(att, 'image');
  const previewSrc = att.attachmentId ? state.imagePreviewByAttachmentId.get(String(att.attachmentId)) : '';
  const src = previewSrc || remoteSrc;
  if (!src) return '';
  const name = String(att.name || '图片');
  const width = Number.isFinite(Number(att.width)) && Number(att.width) > 0 ? Math.round(Number(att.width)) : 0;
  const height = Number.isFinite(Number(att.height)) && Number(att.height) > 0 ? Math.round(Number(att.height)) : 0;
  const dims = width && height ? `${width}×${height}` : '';
  return `<figure class="msg-image">
    <button type="button" class="image-button" data-action="open-lightbox" data-src="${esc(remoteSrc)}" data-alt="${esc(name)}" aria-label="查看大图：${esc(name)}">
      <img loading="lazy" src="${esc(src)}"${width && height ? ` width="${width}" height="${height}"` : ''}${previewSrc ? ` data-remote-src="${esc(remoteSrc)}"` : ''} alt="${esc(name)}" decoding="async">
    </button>
    ${dims ? `<figcaption>${esc(name)} · ${esc(dims)}</figcaption>` : ''}
  </figure>`;
}

function renderFileBlock(block) {
  const att = isObj(block.attachment) ? block.attachment : block;
  const src = attachmentSrc(att, 'file');
  const name = String(att.name || '附件');
  const size = Number.isFinite(Number(att.bytes)) ? fmtBytes(Number(att.bytes)) : '文件';
  if (!src) {
    if (!att.local) return '';
    return `<div class="file-attachment is-local" aria-disabled="true">
      <span class="file-icon">${icon('file', 16)}</span>
      <span class="file-info"><span class="file-name">${esc(name)}</span><span class="file-size">${esc(size)} · 等待发送</span></span>
      <span class="file-download">${icon('clock', 15)}</span>
    </div>`;
  }
  return `<a class="file-attachment" href="${esc(src)}" download="${esc(name)}" target="_blank" rel="noopener noreferrer" title="下载 ${esc(name)}">
    <span class="file-icon">${icon('file', 16)}</span>
    <span class="file-info"><span class="file-name">${esc(name)}</span><span class="file-size">${esc(size)} · 点击下载</span></span>
    <span class="file-download">${icon('download', 15)}</span>
  </a>`;
}

function renderMessageBlocks(message) {
  const blocks = asArray(message.blocks);
  let html = '';
  let images = [];
  let files = [];
  const flushImages = () => {
    if (images.length) { html += `<div class="msg-images">${images.join('')}</div>`; images = []; }
  };
  const flushFiles = () => {
    if (files.length) { html += `<div class="msg-files">${files.join('')}</div>`; files = []; }
  };
  for (const block of blocks) {
    if (!isObj(block)) continue;
    if (block.type === 'text') {
      flushImages(); flushFiles();
      const text = String(block.text ?? '');
      if (text !== '') html += `<div class="md">${renderMarkdown(text)}</div>`;
    } else if (block.type === 'reasoning') {
      flushImages(); flushFiles();
      const rendered = renderReasoningBlock(block.text);
      if (rendered) html += rendered;
    } else if (block.type === 'image') {
      flushFiles();
      const rendered = renderImageBlock(block);
      if (rendered) images.push(rendered);
    } else if (block.type === 'file') {
      flushImages();
      const rendered = renderFileBlock(block);
      if (rendered) files.push(rendered);
    }
  }
  flushImages(); flushFiles();
  return html;
}

function renderToolMessage(message) {
  const name = String(message.name || 'tool');
  const args = prettyPreformatted(message.arguments);
  const hasResult = message.result !== undefined && message.result !== null;
  const result = hasResult ? prettyPreformatted(message.result) : '';
  const isPending = Boolean(message.pending);
  const isError = Boolean(message.isError);
  const statusClass = isPending ? 'is-running' : isError ? 'is-error' : 'is-done';
  const statusLabel = isPending ? '执行中' : isError ? '出错' : '完成';
  const statusIcon = isPending ? '<span class="spinner spinner-sm" aria-hidden="true"></span>' : icon(isError ? 'alert' : 'check', 12);
  const previewSource = args || (hasResult ? result : '');
  return `<div class="msg-tool">
    <details class="tool-card ${statusClass}"${state.displayMode === 'verbose' ? ' open' : ''}>
      <summary class="tool-summary">
        <span class="tool-icon">${icon('terminal', 15)}</span>
        <span class="tool-summary-main">
          <span class="tool-name">${esc(name)}</span>
          <span class="tool-preview">${esc(compactPreview(previewSource) || (isPending ? '等待结果…' : '工具调用'))}</span>
        </span>
        <span class="tool-status ${statusClass}">${statusIcon}<span>${statusLabel}</span></span>
        <span class="tool-chevron">${icon('chevronDown', 14)}</span>
      </summary>
      <div class="tool-body">
        <div class="tool-section"><span class="tool-label">参数 · Arguments</span><pre class="tool-pre">${esc(args || '（无参数）')}</pre></div>
        ${hasResult ? `<div class="tool-section"><span class="tool-label">结果 · Result</span><pre class="tool-pre">${esc(result || '（空结果）')}</pre></div>` : ''}
        ${isPending ? `<div class="tool-pending"><span class="spinner spinner-sm" aria-hidden="true"></span><span>等待工具返回结果…</span></div>` : ''}
      </div>
    </details>
  </div>`;
}

const CONTEXT_SOURCE_LABELS = {
  'agent-instructions': '工作区指令',
  'runtime-context': '运行时上下文',
  'skill-catalog': '技能目录',
  'skill-invocation': '技能调用',
  'time-context': '时间上下文',
  'user-approval': '审批策略',
  'session-reference': '会话引用',
  'todo-reminder': '任务提醒',
  'user-question-reply': '问题回答',
};

function contextSourceLabel(info) {
  const kind = String(info?.kind ?? '').trim();
  const label = String(info?.label ?? '').trim();
  const friendly = CONTEXT_SOURCE_LABELS[kind];
  if (friendly) return label && label !== kind ? `${friendly} · ${label}` : friendly;
  return label || kind || '系统上下文';
}

/** Recognize the pre-0.3.2 relay shape so a stale plugin still renders safely. */
function legacyContextInfo(message) {
  const blocks = asArray(message.blocks);
  if (blocks.length !== 1 || !isObj(blocks[0]) || blocks[0].type !== 'text') return null;
  const text = String(blocks[0].text ?? '').trim();
  if (!text.startsWith('<system-reminder>') || !text.endsWith('</system-reminder>')) return null;
  let kind = 'system-reminder';
  let label = '系统上下文';
  if (/The following workspace instructions/i.test(text)) {
    kind = 'agent-instructions';
    label = '工作区指令';
  } else if (/The following information describes your current session/i.test(text)) {
    kind = 'runtime-context';
    label = '运行时上下文';
  } else if (/A skill is a reusable set/i.test(text)) {
    kind = 'skill-catalog';
    label = '技能目录';
  } else if (/Time sampled while preparing/i.test(text)) {
    kind = 'time-context';
    label = '时间上下文';
  }
  return { kind, role: 'inject', form: null, label, summary: null, legacy: true };
}

function contextDisclosureHtml(message, info) {
  const source = isObj(info) ? info : {};
  const isRecall = source.role === 'recall';
  const text = asArray(message.blocks)
    .filter((block) => isObj(block) && block.type === 'text')
    .map((block) => String(block.text ?? ''))
    .join('\n');
  const summary = typeof source.summary === 'string' && source.summary.trim() !== ''
    ? `<span class="context-sep" aria-hidden="true">·</span><span class="context-headline">${esc(source.summary.trim())}</span>`
    : '';
  return `<details class="context-disclosure"${state.displayMode === 'verbose' ? ' open' : ''}>
      <summary class="context-summary">
        <span class="context-icon" aria-hidden="true">${icon(isRecall ? 'message' : 'layers', 13)}</span>
        <span class="context-title">${isRecall ? '上下文引用' : '上下文注入'}</span>
        <span class="context-sep" aria-hidden="true">·</span>
        <span class="context-source">${esc(contextSourceLabel(source))}</span>
        ${summary}
        <span class="context-chevron" aria-hidden="true">${icon('chevronDown', 12)}</span>
      </summary>
      <div class="context-body">
        ${text.trim() !== '' ? `<pre class="context-pre"><code>${esc(text)}</code></pre>` : '<p class="context-empty">（无文本内容）</p>'}
      </div>
    </details>`;
}

function renderContextMessage(message, info) {
  return `<div class="msg-row is-context">${contextDisclosureHtml(message, info)}</div>`;
}

function contextInfoForMessage(message) {
  if (message.role === 'context') return isObj(message.context) ? message.context : null;
  return legacyContextInfo(message);
}

function renderContextGroup(messages) {
  const rows = messages.map((message) => contextDisclosureHtml(message, contextInfoForMessage(message))).join('');
  return `<div class="msg-row is-context is-context-group">
    <details class="context-disclosure context-group-disclosure"${state.displayMode === 'verbose' ? ' open' : ''}>
      <summary class="context-summary">
        <span class="context-icon" aria-hidden="true">${icon('layers', 13)}</span>
        <span class="context-title">上下文注入</span>
        <span class="context-sep" aria-hidden="true">·</span>
        <span class="context-source">${messages.length} 条</span>
        <span class="context-chevron" aria-hidden="true">${icon('chevronDown', 12)}</span>
      </summary>
      <div class="context-body context-group-body">${rows}</div>
    </details>
  </div>`;
}

function summarizeProcessEntries(entries) {
  let thinking = 0;
  let tools = 0;
  let contexts = 0;
  let replies = 0;
  let notices = 0;
  for (const entry of entries) {
    if (entry.kind === 'reasoning') { thinking += 1; continue; }
    if (entry.kind === 'context-group') { contexts += entry.messages.length; continue; }
    if (entry.kind !== 'message') continue;
    const message = entry.message;
    if (message.role === 'tool') { tools += 1; continue; }
    if (isContextLikeMessage(message)) { contexts += 1; continue; }
    if (message.role === 'assistant') {
      thinking += asArray(message.blocks).filter((block) => isObj(block) && block.type === 'reasoning').length;
      if (hasAssistantReply(message)) replies += 1;
      continue;
    }
    if (message.role === 'system') notices += 1;
  }
  const parts = [];
  if (thinking > 0) parts.push(`思考 ${thinking}`);
  if (tools > 0) parts.push(`工具 ${tools}`);
  if (contexts > 0) parts.push(`上下文 ${contexts}`);
  if (replies > 0) parts.push(`回复 ${replies}`);
  if (notices > 0) parts.push(`通知 ${notices}`);
  return parts.join(' · ');
}

function renderProcessEntryHtml(entry) {
  if (entry.kind === 'reasoning') {
    const html = renderReasoningBlock(entry.text);
    return html ? `<div class="process-entry is-reasoning">${html}</div>` : '';
  }
  if (entry.kind === 'context-group') return renderContextGroup(entry.messages);
  if (entry.kind === 'message') return renderMessageHtml(entry.message);
  return '';
}

function renderProcessCard(item, blocked = false) {
  const counts = summarizeProcessEntries(item.entries);
  const active = Boolean(item.active);
  const summary = counts || (active ? '等待输出…' : '');
  const body = item.entries.map(renderProcessEntryHtml).join('');
  return `<div class="msg-row is-process">
    <details class="process-card${blocked ? ' is-blocked' : active ? ' is-running' : ''}">
      <summary class="process-summary">
        <span class="process-icon" aria-hidden="true">${blocked ? icon('alert', 14) : active ? '<span class="spinner spinner-sm"></span>' : icon('layers', 14)}</span>
        <span class="process-title">${blocked ? '已阻塞' : active ? '正在工作' : '过程'}</span>
        ${summary ? `<span class="process-count">${esc(summary)}</span>` : ''}
        <span class="process-chevron" aria-hidden="true">${icon('chevronDown', 14)}</span>
      </summary>
      <div class="process-body">${body || '<p class="process-empty">还没有可展开的步骤。</p>'}</div>
    </details>
  </div>`;
}

function blockerStateClass(ui) {
  if (ui?.submitting) return ' is-busy';
  if (ui?.submitted) return ' is-done';
  return '';
}

function blockerStateLabel(ui) {
  if (ui?.submitting) return '正在提交…';
  if (ui?.submitted) return '已提交，等待会话同步';
  if (ui?.error) return '提交失败，点击查看';
  return '查看详情';
}

function blockerSummaryModel(pending) {
  const pid = String(pending.id);
  const ui = state.pendingUi[pid] || {};
  const isQuestion = pending.kind === 'question';
  const questions = isQuestion ? pendingQuestions(pending) : [];
  const toolName = String(pending.toolName ?? '').trim();
  let title = '需要你的批准';
  let detail = String(pending.reason ?? '').replace(/\s+/g, ' ').trim();
  let kindLabel = '待审批';
  let iconName = 'alert';
  if (isQuestion) {
    title = questions.length > 1 ? `${questions.length} 个问题等待你的回答` : '需要你的回答';
    detail = String(questions[0]?.question ?? '').replace(/\s+/g, ' ').trim();
    kindLabel = '待回答';
    iconName = 'message';
  }
  if (!detail) detail = toolName ? `请求执行 ${toolName}` : (isQuestion ? '查看并回答 DSH 的问题。' : 'DSH 正在等待你的确认。');
  const created = normalizeTime(pending.createdAt);
  const timeHtml = created
    ? `<time datetime="${esc(new Date(created).toISOString())}" title="${esc(fmtFull(created))}">${esc(fmtClock(created))}</time>`
    : '';
  const shortDetail = compactPreview(detail);
  const ariaLabel = `过程延伸，${kindLabel}：${title}${toolName ? `，工具 ${toolName}` : ''}。${shortDetail} 点击打开详情`;
  return {
    pid, isQuestion, toolName, title, detail: shortDetail, kindLabel, iconName, timeHtml,
    action: blockerStateLabel(ui), stateClass: blockerStateClass(ui), ariaLabel,
  };
}

function renderBlockerSummary(item) {
  const pending = item.pending;
  const model = blockerSummaryModel(pending);
  const connected = Boolean(item.anchorId);
  return `<div class="msg-row is-blocker ${model.isQuestion ? 'kind-question' : 'kind-approval'}${model.stateClass}${connected ? ' is-connected' : ''}" data-pending-id="${esc(model.pid)}" data-anchor-id="${esc(item.anchorId ?? '')}" data-anchor-kind="${esc(item.anchorKind ?? '')}">
    <div class="blocker-branch">
      ${connected ? '<span class="blocker-branch-line" aria-hidden="true"></span>' : ''}
      <button type="button" class="blocker-summary" data-action="open-blocker" data-pending-id="${esc(model.pid)}" aria-haspopup="dialog" aria-controls="blockerDialog" aria-label="${esc(model.ariaLabel)}">
        <span class="blocker-summary-icon" aria-hidden="true">${icon(model.iconName, 19)}</span>
        <span class="blocker-summary-main">
          <span class="blocker-summary-top">
            <span class="blocker-summary-kicker"><span>过程延伸</span><span class="blocker-summary-sep" aria-hidden="true">·</span><span>${esc(model.kindLabel)}</span></span>
            ${model.timeHtml}
          </span>
          <span class="blocker-summary-title">${esc(model.title)}</span>
          <span class="blocker-summary-detail">${esc(model.detail)}</span>
          <span class="blocker-summary-foot">
            ${model.toolName ? `<span class="blocker-summary-tool">${icon('terminal', 12)}<span>${esc(model.toolName)}</span></span>` : ''}
            <span class="blocker-summary-action">${esc(model.action)}${icon('chevronRight', 14)}</span>
          </span>
        </span>
      </button>
    </div>
  </div>`;
}

function blockerSummarySignature(item) {
  const ui = state.pendingUi[String(item.pending.id)] || {};
  return JSON.stringify({
    pending: item.pending,
    anchorId: item.anchorId,
    anchorKind: item.anchorKind,
    submitting: Boolean(ui.submitting),
    submitted: Boolean(ui.submitted),
    error: String(ui.error ?? ''),
    interactive: canInteract(),
  });
}

function localQueueItemFor(message) {
  const fingerprint = echoFingerprint(message.blocks);
  return state.queue.find((item) => echoFingerprint(item.blocks) === fingerprint) || null;
}

function localDeliveryState(message) {
  if (message.delivery !== 'accepted') return 'sending';
  const queued = localQueueItemFor(message);
  if (!queued) return 'accepted';
  return queued.placement === 'steering' ? 'steering' : 'queued';
}

function renderMessageHtml(message) {
  if (message.role === 'tool') return renderToolMessage(message);
  if (message.role === 'context') return renderContextMessage(message, isObj(message.context) ? message.context : null);
  if (message.role === 'system') {
    const text = asArray(message.blocks).filter(isObj).filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join('\n');
    const isError = Boolean(message.isError) || message.severity === 'error' || message.level === 'error' || message.kind === 'error';
    return `<div class="msg-row is-system">
      <div class="system-notice ${isError ? 'is-error' : ''}">${icon(isError ? 'alert' : 'info', 13)}<div class="md">${renderMarkdown(text)}</div></div>
    </div>`;
  }
  const isUser = message.role === 'user';
  if (isUser) {
    const legacy = legacyContextInfo(message);
    if (legacy) return renderContextMessage(message, legacy);
  }
  const blocks = renderMessageBlocks(message);
  const avatar = isUser ? '' : '<span class="msg-avatar" aria-hidden="true">DSH</span>';
  const time = Number.isFinite(message.time)
    ? `<time class="msg-time" datetime="${esc(new Date(message.time).toISOString())}" title="${esc(fmtFull(message.time))}">${esc(fmtClock(message.time))}</time>`
    : '';
  let delivery = '';
  if (message.local === true) {
    const stateName = localDeliveryState(message);
    if (stateName === 'queued') {
      const queued = localQueueItemFor(message);
      const busy = Boolean(queued && state.queueBusyId === queued.id);
      const disabled = busy || Boolean(state.queueBusyId) || !state.running;
      delivery = `<span class="msg-delivery is-queued" role="status"><span>已排队</span><button type="button" class="msg-queue-steer" data-action="queue-steer" data-item-id="${esc(queued?.id ?? '')}" ${disabled ? 'disabled' : ''}>${busy ? '<span class="spinner spinner-xs" aria-hidden="true"></span><span>插队中…</span>' : `${icon('bolt', 11)}<span>强制插队</span>`}</button></span>`;
    } else if (stateName === 'steering') {
      delivery = `<span class="msg-delivery is-steering" role="status">${icon('bolt', 11)}<span>已插队 · 等待下一步</span></span>`;
    } else if (stateName === 'accepted') {
      delivery = `<span class="msg-delivery is-accepted" role="status">${icon('check', 11)}<span>已发送</span></span>`;
    } else {
      delivery = `<span class="msg-delivery is-sending" role="status"><span class="spinner spinner-xs" aria-hidden="true"></span><span>发送中</span></span>`;
    }
  }
  return `<div class="msg-row ${isUser ? 'is-user' : 'is-assistant'}${message.local === true ? ' is-local' : ''}">
    ${avatar}
    <div class="msg-main">
      <div class="msg-meta"><span class="msg-author">${isUser ? '你' : 'DSH'}</span>${time}${delivery}</div>
      <div class="bubble ${isUser ? 'bubble-user' : 'bubble-assistant'}">${blocks || '<span class="muted">（空消息）</span>'}</div>
    </div>
  </div>`;
}

/* --------------------------------------------------------------------------
   Thread rendering & scroll helpers
   -------------------------------------------------------------------------- */

function canInteract() {
  return !state.locked && state.wsState === 'open' && !state.awaitingSync && state.viewLoaded && state.online === true;
}

function canLoadHistory() {
  return !state.locked && state.wsState === 'open' && state.viewLoaded && state.hasMore === true;
}

function prefersReducedMotion() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

function isNearBottom(threshold = 140) {
  const el = $('#threadScroll');
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
}

function updateScrollButton() {
  const btn = $('#scrollBottom');
  const el = $('#threadScroll');
  if (!btn || !el) return;
  const behind = el.scrollHeight - el.scrollTop - el.clientHeight;
  const show = state.viewLoaded && behind > 160;
  btn.hidden = !show;
  btn.classList.toggle('has-unseen', show && state.unseen);
  btn.setAttribute('aria-label', state.unseen ? '回到最新消息（有新内容）' : '回到最新消息');
}

function scrollToBottom(smooth = false) {
  const el = $('#threadScroll');
  if (!el) return;
  state.unseen = false;
  const behavior = smooth && !prefersReducedMotion() ? 'smooth' : 'auto';
  try { el.scrollTo({ top: el.scrollHeight, behavior }); } catch { el.scrollTop = el.scrollHeight; }
  updateScrollButton();
  if (smooth) window.setTimeout(updateScrollButton, 360);
}

function renderEmptyAndSkeleton() {
  const skeleton = $('#threadSkeleton');
  const empty = $('#emptyState');
  const list = $('#messageList');
  if (!skeleton || !empty || !list) return;
  const loaded = state.viewLoaded;
  const offlineNoView = !loaded && state.online === false;
  const messages = getThreadMessages();
  skeleton.hidden = loaded || offlineNoView;
  const showEmpty = loaded ? (messages.length === 0 && !state.streaming) : offlineNoView;
  empty.hidden = !showEmpty;
  if (showEmpty) {
    if (!loaded) {
      empty.innerHTML = `<span class="empty-thread-icon is-muted">${icon('wifiOff', 27)}</span><h2>DSH 暂时离线</h2><p>实例重新上线后，会话记录和待处理请求会自动出现在这里。</p>`;
    } else {
      const hint = state.online === true
        ? '在下方写下第一条消息，或等待 DSH 发来新的通知。'
        : '当前没有可显示的历史消息，实例上线后这里会恢复实时更新。';
      empty.innerHTML = `<span class="empty-thread-icon">${icon('message', 27)}</span><h2>还没有消息</h2><p>${esc(hint)}</p>`;
    }
  } else {
    empty.innerHTML = '';
  }
  const showList = loaded && messages.length > 0;
  list.hidden = !showList;
}

const renderedMessageSignatures = new WeakMap();

function createElementFromHtml(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content.firstElementChild;
}

function reconcileChildren(list, wanted) {
  let cursor = list.firstElementChild;
  for (const node of wanted) {
    if (node === cursor) {
      cursor = cursor.nextElementSibling;
      continue;
    }
    list.insertBefore(node, cursor);
  }
  while (cursor) {
    const next = cursor.nextElementSibling;
    cursor.remove();
    cursor = next;
  }
}

/**
 * Keyed DOM reconciliation: unchanged messages keep their nodes, open details
 * and CSS animation state. Only a new or actually changed row is replaced.
 */
function renderMessagesDom() {
  const list = $('#messageList');
  if (!list) return;
  const messages = getThreadMessages();
  if (!messages.length && state.pending.length === 0) {
    if (list.firstElementChild) list.replaceChildren();
    renderEmptyAndSkeleton();
    return;
  }
  const existingMessages = new Map();
  const existingDays = new Map();
  for (const child of list.children) {
    if (child.dataset.messageId !== undefined) existingMessages.set(child.dataset.messageId, child);
    else if (child.dataset.dayKey !== undefined) existingDays.set(child.dataset.dayKey, child);
  }
  const baseItems = state.displayMode === 'compact' ? buildCompactDisplayItems(messages) : buildLinearDisplayItems(messages);
  const displayItems = appendPendingBlockers(baseItems, state.pending, messages);
  const blockedProcessIds = new Set(displayItems
    .filter((item) => item.kind === 'blocker' && item.anchorKind === 'process' && item.anchorId)
    .map((item) => item.anchorId));

  const wanted = [];
  let lastDay = null;
  for (const item of displayItems) {
    const message = item.kind === 'message' ? item.message : null;
    const blocked = item.kind === 'process' && blockedProcessIds.has(item.id);
    const time = message ? message.time : item.time;
    if (Number.isFinite(time)) {
      const key = dayKey(time);
      if (key !== lastDay) {
        const label = dayLabel(time);
        let divider = existingDays.get(key);
        if (!divider || divider.dataset.dayLabel !== label) {
          divider = document.createElement('div');
          divider.className = 'day-divider';
          divider.dataset.dayKey = key;
          divider.dataset.dayLabel = label;
          const span = document.createElement('span');
          span.textContent = label;
          divider.append(span);
        }
        wanted.push(divider);
        lastDay = key;
      }
    }
    const id = message ? String(message.id) : item.id;
    const signature = (message
      ? JSON.stringify(message) + (message.local === true ? `|${localDeliveryState(message)}|${state.queueBusyId}` : '')
      : item.kind === 'context-group'
        ? JSON.stringify(item.messages)
        : item.kind === 'blocker'
          ? blockerSummarySignature(item)
          : JSON.stringify({ active: item.active, entries: item.entries }) + (blocked ? '|blocked' : ''))
      + `|${state.displayMode}`;
    let node = existingMessages.get(id);
    if (!node || renderedMessageSignatures.get(node) !== signature) {
      const fresh = createElementFromHtml(message
        ? renderMessageHtml(message)
        : item.kind === 'context-group'
          ? renderContextGroup(item.messages)
          : item.kind === 'blocker'
            ? renderBlockerSummary(item)
            : renderProcessCard(item, blocked));
      if (!fresh) continue;
      fresh.dataset.messageId = id;
      renderedMessageSignatures.set(fresh, signature);
      if (node || state.suppressEnterIds.has(id)) fresh.classList.add('no-enter');
      if (node) {
        const wasOpen = node.querySelector(':scope > .process-card')?.open;
        const nextDetails = fresh.querySelector(':scope > .process-card');
        if (wasOpen && nextDetails) nextDetails.open = true;
      }
      node = fresh;
    }
    wanted.push(node);
  }
  reconcileChildren(list, wanted);
  renderEmptyAndSkeleton();
  hydrateDeferredImages();
}

/**
 * After an echo is replaced by the authoritative view, keep the local blob
 * preview on screen until the server image has decoded, then swap sources in
 * place. This removes the one-by-one image flash after sending.
 */
function hydrateDeferredImages() {
  for (const img of $all('img[data-remote-src]')) {
    const stateKey = img.dataset.remoteState;
    if (stateKey === 'pending' || stateKey === 'failed') continue;
    const remote = img.dataset.remoteSrc;
    if (!remote) continue;
    img.dataset.remoteState = 'pending';
    const probe = new Image();
    probe.decoding = 'async';
    probe.onload = () => {
      if (!img.isConnected) return;
      img.src = remote;
      delete img.dataset.remoteSrc;
      delete img.dataset.remoteState;
    };
    probe.onerror = () => { img.dataset.remoteState = 'failed'; };
    probe.src = remote;
  }
}

function renderStreaming() {
  const host = $('#streamingHost');
  if (!host) return;
  if (state.locked || !state.streaming) {
    if (host.firstElementChild) host.replaceChildren();
    delete host.dataset.streamDay;
    host._streamingText = undefined;
    host._streamingReasoning = undefined;
    host._streamingAttemptId = undefined;
    renderEmptyAndSkeleton();
    updateScrollButton();
    return;
  }
  const text = typeof state.streaming.text === 'string' ? state.streaming.text : '';
  const reasoning = typeof state.streaming.reasoning === 'string' ? state.streaming.reasoning : '';
  if (state.displayMode === 'compact' && text.trim() === '') {
    if (host.firstElementChild) host.replaceChildren();
    delete host.dataset.streamDay;
    host._streamingText = undefined;
    host._streamingReasoning = undefined;
    host._streamingAttemptId = undefined;
    renderEmptyAndSkeleton();
    updateScrollButton();
    return;
  }
  const messages = getThreadMessages();
  const last = messages[messages.length - 1];
  const today = Date.now();
  const showDay = !last || !Number.isFinite(last.time) || dayKey(last.time) !== dayKey(today);
  const streamDay = showDay ? dayKey(today) : '';
  if (!host.querySelector('.msg-row.is-streaming') || host.dataset.streamDay !== streamDay) {
    const divider = showDay ? `<div class="day-divider"><span>${esc(dayLabel(today))}</span></div>` : '';
    host.innerHTML = `${divider}<div class="msg-row is-assistant is-streaming">
      <span class="msg-avatar" aria-hidden="true">DSH</span>
      <div class="msg-main">
        <div class="msg-meta"><span class="msg-author">DSH</span><span class="msg-time">正在生成</span></div>
        <div class="bubble bubble-assistant">
          <details class="think-disclosure is-streaming"${state.displayMode === 'verbose' ? ' open' : ''} hidden>
            <summary class="think-summary">
              <span class="think-icon" aria-hidden="true">${icon('spark', 13)}</span>
              <span class="think-label">思考中</span>
              <span class="think-preview"><span class="think-preview-track"><span class="think-preview-seg"></span><span class="think-preview-seg" aria-hidden="true"></span></span></span>
              <span class="think-chevron" aria-hidden="true">${icon('chevronDown', 13)}</span>
            </summary>
            <div class="think-body"><div class="md streaming-reasoning"></div></div>
          </details>
          <div class="streaming-body"></div>
        </div>
      </div>
    </div>`;
    host.dataset.streamDay = streamDay;
    host._streamingText = undefined;
    host._streamingReasoning = undefined;
    host._streamingAttemptId = undefined;
  }
  const attemptId = state.streaming.attemptId === undefined || state.streaming.attemptId === null
    ? ''
    : String(state.streaming.attemptId);
  if (host._streamingAttemptId !== attemptId) {
    host._streamingAttemptId = attemptId;
    host._streamingText = undefined;
    host._streamingReasoning = undefined;
    const box = host.querySelector('.think-disclosure');
    if (box) { box.open = state.displayMode === 'verbose'; box.hidden = true; }
  }
  if (host._streamingReasoning !== reasoning) {
    host._streamingReasoning = reasoning;
    const display = reasoningDisplayText(reasoning);
    const box = host.querySelector('.think-disclosure');
    if (box) {
      const body = host.querySelector('.streaming-reasoning');
      const preview = host.querySelector('.think-preview');
      if (display.trim() !== '') {
        box.hidden = false;
        if (body) body.innerHTML = renderMarkdown(display);
        const previewText = compactPreview(display).replace(/\*\*/g, '');
        if (preview) {
          preview.querySelectorAll('.think-preview-seg').forEach((segment) => { segment.textContent = previewText; });
          preview.title = previewText;
        }
      } else {
        box.hidden = true;
        if (body) body.innerHTML = '';
        if (preview) {
          preview.querySelectorAll('.think-preview-seg').forEach((segment) => { segment.textContent = ''; });
          preview.removeAttribute('title');
        }
      }
    }
  }
  if (host._streamingText !== text) {
    host._streamingText = text;
    const body = host.querySelector('.streaming-body');
    if (body) {
      body.innerHTML = text.trim() !== ''
        ? `<div class="md">${renderMarkdown(text)}</div><span class="streaming-cursor" aria-hidden="true"></span>`
        : `<span class="streaming-wait" aria-label="正在生成"><i></i><i></i><i></i></span><span class="streaming-cursor" aria-hidden="true"></span>`;
    }
  }
  const streamingBody = host.querySelector('.streaming-body');
  if (streamingBody) {
    streamingBody.hidden = text.trim() === '' && reasoningDisplayText(reasoning).trim() !== '';
  }
  renderEmptyAndSkeleton();
}

function renderHistoryBar() {
  const bar = $('#historyBar');
  if (!bar) return;
  const combined = getCombinedMessages();
  const atLimit = state.messagesMap.size >= MAX_DISPLAY_MESSAGES;
  const show = state.viewLoaded && state.hasMore && combined.length > 0 && !atLimit && !state.locked;
  bar.hidden = !show;
  if (!show) {
    if (bar.firstElementChild) bar.replaceChildren();
    bar._lastHtml = '';
    return;
  }
  const canLoad = canLoadHistory();
  const disabled = !canLoad || state.historyLoading;
  const disabledAttr = disabled ? 'disabled' : '';
  const hint = !disabled ? '' : !canLoad ? ' title="当前没有可继续加载的缓存或连接尚未就绪"' : '';
  const html = `<button type="button" class="load-older-btn" id="loadOlderBtn" data-action="load-older" ${disabledAttr}${hint}>${state.historyLoading
    ? `<span class="spinner spinner-sm" aria-hidden="true"></span><span>正在加载更早消息…</span>`
    : `${icon('chevronUp', 14)}<span>加载更早消息</span>`}</button>${state.historyError ? `<p class="history-error" role="alert">${esc(state.historyError)}</p>` : ''}`;
  if (bar._lastHtml === html) return;
  bar.innerHTML = html;
  bar._lastHtml = html;
}

function renderThreadState() {
  renderEmptyAndSkeleton();
  renderHistoryBar();
  updateScrollButton();
}

function updateHeader() {
  const display = String(state.title || '').replace(/\s+/g, ' ').trim() || 'DSH 会话';
  const el = $('#sessionTitle');
  if (el) {
    el.textContent = display;
    el.title = display;
  }
  document.title = `${display.length > 90 ? `${display.slice(0, 90)}…` : display} · DSH Relay Server`;
  announceSessionInfo();
}

let lastSessionInfoKey = '';
function announceSessionInfo() {
  const info = {
    token: state.token,
    title: state.title,
    sessionId: state.sessionId,
    instanceId: state.instanceId,
    instanceLabel: state.instanceLabel,
    online: state.online,
  };
  const key = JSON.stringify(info);
  if (key === lastSessionInfoKey) return;
  lastSessionInfoKey = key;
  window.dispatchEvent(new CustomEvent('relay:session-info', { detail: info }));
}

/* --------------------------------------------------------------------------
   Pending approvals & questions
   -------------------------------------------------------------------------- */

function pendingQuestions(pending) {
  return asArray(pending?.questions).filter(isObj);
}

function normalizeOptions(question) {
  const out = [];
  for (const option of asArray(question?.options)) {
    if (typeof option === 'string') {
      if (option !== '') out.push({ label: option, description: '' });
    } else if (isObj(option)) {
      const label = String(option.label ?? '');
      if (label !== '') out.push({ label, description: String(option.description ?? '') });
    }
  }
  return out;
}

function ensurePendingUi() {
  const alive = new Set(state.pending.map((pending) => String(pending.id)));
  for (const key of Object.keys(state.pendingUi)) if (!alive.has(key)) delete state.pendingUi[key];
  for (const pending of state.pending) {
    const pid = String(pending.id);
    const psig = JSON.stringify(pending);
    let ui = state.pendingUi[pid];
    if (!ui) {
      ui = { submitting: false, submitted: false, choice: '', error: '', skipped: new Set(), answers: {}, sig: psig };
      state.pendingUi[pid] = ui;
    } else if (ui.sig !== psig && !ui.submitting) {
      ui.submitted = false;
      ui.choice = '';
      ui.error = '';
      ui.sig = psig;
    }
    if (pending.kind === 'question') {
      const questions = pendingQuestions(pending);
      const qids = new Set(questions.map((q) => String(q.id)));
      for (const qid of Object.keys(ui.answers)) if (!qids.has(qid)) delete ui.answers[qid];
      for (const qid of [...ui.skipped]) if (!qids.has(qid)) ui.skipped.delete(qid);
      for (const q of questions) {
        const qid = String(q.id);
        let draft = ui.answers[qid];
        if (!isObj(draft)) { draft = { selected: [], custom: '' }; ui.answers[qid] = draft; }
        if (!Array.isArray(draft.selected)) draft.selected = [];
        draft.selected = draft.selected.filter((item) => typeof item === 'string');
        if (typeof draft.custom !== 'string') draft.custom = '';
      }
    }
  }
  ensureReviewUi();
}

function ensureReviewUi() {
  const alive = new Set();
  for (const pending of state.pending) {
    if (pending.kind !== 'approval' || !isReviewSnapshot(pending.review)) continue;
    const pid = String(pending.id);
    alive.add(pid);
    const review = pending.review;
    let ui = state.reviewUi[pid];
    if (!ui || ui.callId !== String(review.callId)) {
      ui = createReviewUi(review);
      ui.callId = String(review.callId);
      state.reviewUi[pid] = ui;
      continue;
    }
    const key = reviewKey(review);
    if (ui.annotationsKey !== '' && ui.annotationsKey !== key) {
      ui.annotations = null;
      ui.annotationsKey = '';
      ui.annotationsPending = false;
    }
  }
  for (const key of Object.keys(state.reviewUi)) {
    if (!alive.has(key)) delete state.reviewUi[key];
  }
  if (state.reviewFullscreenPid !== '' && !alive.has(state.reviewFullscreenPid)) {
    clearReviewFullscreenState();
    if (blockerIsFullscreen()) setBlockerFullscreen(false);
  }
}

function setPending(pending) {
  const normalized = asArray(pending).filter(isObj);
  let signature;
  try { signature = JSON.stringify(normalized); } catch { signature = String(Math.random()); }
  if (signature === state.pendingSignature) return false;
  const previousIds = new Set(state.pending.map((item) => String(item.id)));
  state.pendingSignature = signature;
  state.pending = normalized;
  ensurePendingUi();
  const added = normalized.find((item) => !previousIds.has(String(item.id)));
  if (state.blockerOpen && normalized.length === 0) closeBlockerDialog({ restoreFocus: false });
  if (added && !state.blockerOpen && !state.locked) openBlockerDialog(String(added.id));
  renderBlockerUi();
  syncComposerControls();
  syncComposerNotice();
  return true;
}

function findPending(pid) {
  return state.pending.find((pending) => String(pending.id) === String(pid));
}

function findPendingCard(pid) {
  return $all('.pending-card').find((card) => card.dataset.pendingId === String(pid)) || null;
}

function findQuestionBlock(pid, qid) {
  const card = findPendingCard(pid);
  if (!card) return null;
  return $all('.question-block', card).find((block) => block.dataset.questionId === String(qid)) || null;
}

function countAnswered(ui, questions) {
  let answered = 0;
  for (const q of questions) {
    const qid = String(q.id);
    if (ui.skipped.has(qid)) { answered += 1; continue; }
    const draft = ui.answers[qid];
    if (draft && ((Array.isArray(draft.selected) && draft.selected.length > 0) || String(draft.custom || '').trim() !== '')) answered += 1;
  }
  return { answered, total: questions.length, ready: answered === questions.length };
}

function findToolContext(pending) {
  const messages = getCombinedMessages();
  const callId = pending?.callId;
  if (callId !== undefined && callId !== null && String(callId) !== '') {
    const cid = String(callId);
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role !== 'tool') continue;
      if (String(m.id) === cid || (m.callId !== undefined && String(m.callId) === cid)) return m;
    }
  }
  if (pending?.toolName) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role === 'tool' && String(m.name || '') === String(pending.toolName)) return m;
    }
  }
  return null;
}

function renderApprovalCard(pending) {
  const pid = String(pending.id);
  const ui = state.pendingUi[pid] || {};
  const interactive = canInteract();
  const busy = Boolean(ui.submitting);
  const done = Boolean(ui.submitted);
  const allowChosen = ui.choice === 'allowed-once';
  const rejectChosen = ui.choice === 'rejected';
  const disabledAttr = (!interactive || busy || done) ? 'disabled' : '';
  const created = normalizeTime(pending.createdAt);
  const timeHtml = created ? `<time datetime="${esc(new Date(created).toISOString())}" title="${esc(fmtFull(created))}">${esc(fmtClock(created))}</time>` : '';
  const reason = String(pending.reason ?? '').trim();
  const toolName = String(pending.toolName || '工具调用');
  const matched = findToolContext(pending);
  let contextHtml = '';
  if (matched) {
    const matchedName = String(matched.name || toolName);
    contextHtml = `<details class="pending-context" open>
      <summary>${icon('terminal', 13)}<span>匹配的工具调用 · ${esc(matchedName)}</span></summary>
      <pre>${esc(prettyPreformatted(matched.arguments) || '（无参数）')}</pre>
    </details>`;
  }
  const allowContent = busy && allowChosen ? '<span class="spinner spinner-sm" aria-hidden="true"></span><span>正在提交…</span>'
    : done && allowChosen ? `${icon('check', 15)}<span>已允许一次</span>`
      : busy ? '<span>允许一次</span>' : `${icon('check', 15)}<span>允许一次</span>`;
  const rejectContent = busy && rejectChosen ? '<span class="spinner spinner-sm" aria-hidden="true"></span><span>正在提交…</span>'
    : done && rejectChosen ? `${icon('x', 15)}<span>已拒绝</span>`
      : busy ? '<span>拒绝</span>' : `${icon('x', 15)}<span>拒绝</span>`;
  const hint = done ? '已提交，等待会话同步' : busy ? '正在向 DSH 提交决定…' : !interactive ? '当前不可操作' : '确认后立即提交，不可撤回';
  return `<section class="pending-card kind-approval ${done ? 'is-done' : ''} ${busy ? 'is-busy' : ''}" data-pending-id="${esc(pid)}" data-pending-kind="approval" aria-label="待审批请求">
    <div class="pending-head">
      <span class="pending-icon" aria-hidden="true">${icon('alert', 18)}</span>
      <div class="pending-heading">
        <div class="pending-kicker"><span>待审批 · APPROVAL</span>${timeHtml}</div>
        <h2 class="pending-title">需要你的批准</h2>
      </div>
      <span class="pending-tag">${icon('shield', 12)}<span>需确认</span></span>
    </div>
    <div class="pending-subhead"><span>请求执行</span><span class="pending-tool-name">${icon('terminal', 12)}<span>${esc(toolName)}</span></span></div>
    ${reason ? `<p class="pending-reason">${esc(reason)}</p>` : ''}
    ${contextHtml}
    <div class="pending-dock">
      <div class="pending-actions">
        <button type="button" class="approval-btn approval-allow" data-action="approval-respond" data-pending-id="${esc(pid)}" data-outcome="allowed-once" ${disabledAttr} aria-label="允许一次">${allowContent}</button>
        <button type="button" class="approval-btn approval-reject" data-action="approval-respond" data-pending-id="${esc(pid)}" data-outcome="rejected" ${disabledAttr} aria-label="拒绝">${rejectContent}</button>
        <span class="pending-hint">${esc(hint)}</span>
      </div>
      ${done ? `<div class="pending-submitted">${icon('checkCircle', 15)}<span>已提交，等待会话同步…</span></div>` : ''}
      <p class="pending-error" data-pending-error role="alert">${ui.error ? `${icon('alert', 14)}<span>${esc(ui.error)}</span>` : ''}</p>
    </div>
  </section>`;
}

function renderQuestionBlock(pid, pIndex, q, qi, draft, ui, controlsDisabled) {
  const qid = String(q.id);
  const skipped = ui.skipped.has(qid);
  const multi = Boolean(q.multiSelect);
  const options = normalizeOptions(q);
  const optionsHtml = options.map((option, oi) => {
    const inputId = `q-${pIndex}-${qi}-${oi}`;
    const checked = !skipped && draft.selected.includes(option.label);
    return `<label class="option-item ${multi ? 'is-multi' : ''} ${checked ? 'is-selected' : ''}" for="${inputId}">
      <input id="${inputId}" type="${multi ? 'checkbox' : 'radio'}" name="q-${pIndex}-${qi}" value="${esc(option.label)}" data-question-option data-pending-id="${esc(pid)}" data-question-id="${esc(qid)}" ${checked ? 'checked' : ''} ${controlsDisabled || skipped ? 'disabled' : ''}>
      <span class="option-control" aria-hidden="true"></span>
      <span class="option-copy"><span class="option-label">${esc(option.label)}</span>${option.description ? `<span class="option-desc">${esc(option.description)}</span>` : ''}</span>
    </label>`;
  }).join('');
  let placeholder = '填写你的回答…';
  if (options.length > 0) placeholder = multi ? '补充说明（可选）' : '或填写自定义回答（将替代单选）';
  const disabledAttr = controlsDisabled || skipped ? 'disabled' : '';
  const skipDisabled = !canInteract() || ui.submitting || ui.submitted;
  return `<div class="question-block ${skipped ? 'is-skipped' : ''}" data-question-block data-question-id="${esc(qid)}">
    <div class="question-head">
      <span class="question-index">Q${qi + 1}</span>
      <div class="question-copy">
        <p class="question-title">${esc(String(q.question || '请回答以下问题'))}</p>
        ${q.header ? `<span class="question-tag">${esc(String(q.header))}</span>` : ''}
      </div>
    </div>
    ${q.detail ? `<p class="question-detail">${esc(String(q.detail))}</p>` : ''}
    ${options.length > 0 ? `<div class="question-options" role="${multi ? 'group' : 'radiogroup'}" aria-label="${esc(String(q.question || '选项'))}">${optionsHtml}</div>` : ''}
    <div class="question-custom">
      <input type="text" data-custom-input data-pending-id="${esc(pid)}" data-question-id="${esc(qid)}" value="${esc(draft.custom)}" placeholder="${esc(placeholder)}" autocomplete="off" aria-label="${esc(`问题 ${qi + 1} 的自定义回答`)}" maxlength="4000" ${disabledAttr}>
    </div>
    <button type="button" class="skip-btn ${skipped ? 'is-skipped' : ''}" data-action="toggle-skip-question" data-pending-id="${esc(pid)}" data-question-id="${esc(qid)}" aria-pressed="${skipped}" ${skipDisabled ? 'disabled' : ''}>${skipped ? '已跳过 · 点击恢复' : '跳过此题'}</button>
  </div>`;
}

function renderQuestionCard(pending, pIndex) {
  const pid = String(pending.id);
  const ui = state.pendingUi[pid] || { skipped: new Set(), answers: {}, submitting: false, submitted: false, error: '' };
  const questions = pendingQuestions(pending);
  const interactive = canInteract();
  const busy = Boolean(ui.submitting);
  const done = Boolean(ui.submitted);
  const controlsDisabled = !interactive || busy || done;
  const progress = countAnswered(ui, questions);
  const created = normalizeTime(pending.createdAt);
  const timeHtml = created ? `<time datetime="${esc(new Date(created).toISOString())}" title="${esc(fmtFull(created))}">${esc(fmtClock(created))}</time>` : '';
  const blocks = questions.map((q, qi) => {
    const qid = String(q.id);
    const draft = ui.answers[qid] || { selected: [], custom: '' };
    return renderQuestionBlock(pid, pIndex, q, qi, draft, ui, controlsDisabled);
  }).join('');
  const title = questions.length > 1 ? `${questions.length} 个问题等待你的回答` : '需要你的回答';
  const progressText = progress.ready ? '已回答全部问题' : `已回答 ${progress.answered} / ${progress.total} 题 · 可跳过不想回答的问题`;
  const submitDisabled = (!interactive || busy || done || !progress.ready) ? 'disabled' : '';
  const submitContent = busy ? '<span class="spinner spinner-sm" aria-hidden="true"></span><span>正在提交…</span>' : `${icon('send', 14)}<span>提交回答${questions.length > 0 ? `（${questions.length} 题）` : ''}</span>`;
  return `<section class="pending-card kind-question ${done ? 'is-done' : ''} ${busy ? 'is-busy' : ''}" data-pending-id="${esc(pid)}" data-pending-kind="question" aria-label="待回答问题">
    <div class="pending-head">
      <span class="pending-icon" aria-hidden="true">${icon('message', 18)}</span>
      <div class="pending-heading">
        <div class="pending-kicker"><span>待回答 · QUESTION</span>${timeHtml}</div>
        <h2 class="pending-title">${esc(title)}</h2>
      </div>
      <span class="pending-tag">${icon('message', 12)}<span>需回复</span></span>
    </div>
    <div class="question-list">${blocks}</div>
    <div class="pending-dock">
      ${done
        ? `<div class="pending-submitted">${icon('checkCircle', 15)}<span>回答已提交，等待会话同步…</span></div>`
        : `<div class="question-foot">
            <span class="question-progress ${progress.ready ? 'is-ready' : ''}" data-question-progress>${icon(progress.ready ? 'checkCircle' : 'info', 14)}<span>${esc(progressText)}</span></span>
            <button type="button" class="submit-answer-btn" data-action="submit-question" data-pending-id="${esc(pid)}" ${submitDisabled}>${submitContent}</button>
          </div>`}
      <p class="pending-error" data-pending-error role="alert">${ui.error ? `${icon('alert', 14)}<span>${esc(ui.error)}</span>` : ''}</p>
    </div>
  </section>`;
}

function blockerDialogRenderKey() {
  return JSON.stringify({
    pending: state.pending,
    interactive: canInteract(),
    reviewFullscreenPid: state.reviewFullscreenPid,
    ui: state.pending.map((pending) => {
      const ui = state.pendingUi[String(pending.id)] || {};
      return {
        submitting: Boolean(ui.submitting),
        submitted: Boolean(ui.submitted),
        choice: ui.choice || '',
        error: ui.error || '',
        skipped: ui.skipped instanceof Set ? [...ui.skipped] : [],
      };
    }),
    review: state.reviewUi,
  });
}

const BLOCKER_FULL_RATIO = 0.94;

function sessionTopbarHeight() {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--session-topbar-height');
  const height = Number.parseFloat(value);
  return Number.isFinite(height) && height > 0 ? height : 0;
}

function syncSessionTopbarHeight() {
  const topbar = document.querySelector('.topbar');
  const height = topbar?.getBoundingClientRect().height || 0;
  const root = document.documentElement;
  if (height > 0) root.style.setProperty('--session-topbar-height', `${height}px`);
  else root.style.removeProperty('--session-topbar-height');
}

/** Height the sheet can occupy without covering the conversation header. */
function blockerSheetHeight() {
  const layer = $('#blockerLayer');
  const pinned = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-height'));
  const viewport = Number.isFinite(pinned) && pinned > 0
    ? pinned
    : (layer?.clientHeight || window.innerHeight || 0);
  return Math.max(0, viewport - sessionTopbarHeight());
}

function syncBlockerCloseAction() {
  const dialog = $('#blockerDialog');
  const button = dialog?.querySelector('.blocker-close');
  const label = button?.querySelector('.blocker-close-label');
  if (!dialog || !button || !label) return;
  const fullscreen = dialog.classList.contains('is-fullscreen');
  label.textContent = fullscreen ? '退出全屏' : '收起';
  button.setAttribute('aria-label', fullscreen ? '退出全屏，返回会话详情' : '收起详情，返回会话');
  button.setAttribute('title', fullscreen ? '退出全屏' : '收起并返回会话');
}

function reviewTopbarTarget() {
  if (!state.blockerOpen || state.locked) return null;
  if (state.reviewFullscreenPid !== '') {
    const expanded = findPending(state.reviewFullscreenPid);
    if (expanded && isReviewPending(expanded)) return { pending: expanded, expanded: true };
  }
  const reviews = state.pending.filter(isReviewPending);
  return reviews.length === 1 ? { pending: reviews[0], expanded: false } : null;
}

function syncBlockerChrome() {
  const dialog = $('#blockerDialog');
  if (!dialog) return;
  const target = reviewTopbarTarget();
  const expanded = target?.expanded === true;
  const singleReview = Boolean(state.blockerOpen && !state.locked
    && state.pending.length === 1 && isReviewPending(state.pending[0]));
  dialog.classList.toggle('is-review-sheet', singleReview);
  const kicker = dialog.querySelector('.blocker-topbar-kicker');
  const title = dialog.querySelector('#blockerDialogTitle');
  const expand = dialog.querySelector('.blocker-review-expand');
  const exit = dialog.querySelector('.blocker-review-exit');
  if (kicker) kicker.textContent = expanded ? '等待你的决定' : '会话被阻塞';
  if (title) title.textContent = expanded ? '检查命令' : '会话正在等待你的决定';
  if (expand) {
    expand.hidden = !target || expanded;
    if (target) expand.dataset.pendingId = String(target.pending.id);
  }
  if (exit) exit.hidden = !expanded;
}

function resetBlockerSheet() {
  cancelBlockerSettle();
  const dialog = $('#blockerDialog');
  if (dialog) {
    dialog.classList.remove('is-expanded', 'is-fullscreen', 'is-dragging', 'is-settling');
    dialog.style.height = '';
    dialog.style.maxHeight = '';
    dialog.style.transform = '';
  }
  clearReviewFullscreenState();
  syncBlockerCloseAction();
  syncBlockerChrome();
}

function setBlockerFullscreen(fullscreen) {
  cancelBlockerSettle();
  const dialog = $('#blockerDialog');
  if (!dialog) return;
  dialog.classList.remove('is-expanded', 'is-dragging', 'is-settling');
  dialog.classList.toggle('is-fullscreen', fullscreen);
  dialog.style.height = '';
  dialog.style.maxHeight = '';
  dialog.style.transform = '';
  if (!fullscreen) clearReviewFullscreenState();
  syncBlockerCloseAction();
  syncBlockerChrome();
}

function exitBlockerFullscreen() {
  setBlockerFullscreen(false);
  renderBlockerUi();
}

function blockerIsFullscreen() {
  return $('#blockerDialog')?.classList.contains('is-fullscreen') === true;
}

function applyBlockerHeight(height) {
  const dialog = $('#blockerDialog');
  if (!dialog) return 0;
  const next = Math.max(0, Math.min(blockerSheetHeight(), height));
  dialog.classList.remove('is-fullscreen');
  dialog.classList.add('is-expanded');
  dialog.style.transform = '';
  dialog.style.height = `${next}px`;
  syncBlockerCloseAction();
  return next;
}

let blockerSettleAnimation = null;

function cancelBlockerSettle() {
  if (!blockerSettleAnimation) return;
  blockerSettleAnimation.cancel();
  blockerSettleAnimation = null;
}

function freezeBlockerSettle() {
  if (!blockerSettleAnimation) return;
  const dialog = $('#blockerDialog');
  const height = dialog?.getBoundingClientRect().height || 0;
  cancelBlockerSettle();
  if (!dialog || height <= 0) return;
  dialog.classList.add('is-expanded');
  dialog.style.height = `${height}px`;
  dialog.style.maxHeight = '';
  dialog.style.transform = '';
}

/** A review sheet has no resting intermediate height: return it to the height
 *  that fits its content with a small overshoot. */
function settleReviewSheetBase() {
  const dialog = $('#blockerDialog');
  if (!dialog) return;
  const currentHeight = dialog.getBoundingClientRect().height;
  cancelBlockerSettle();
  dialog.classList.remove('is-dragging', 'is-expanded');
  dialog.style.height = '';
  dialog.style.maxHeight = '';
  dialog.style.transform = '';
  const targetHeight = dialog.getBoundingClientRect().height;
  if (!(currentHeight > 0) || !(targetHeight > 0) || Math.abs(currentHeight - targetHeight) < 1) {
    return;
  }
  dialog.classList.add('is-expanded');
  dialog.style.height = `${currentHeight}px`;
  dialog.getBoundingClientRect();
  const bounce = Math.min(16, Math.max(6, targetHeight * 0.025));
  if (typeof dialog.animate !== 'function') {
    dialog.classList.remove('is-expanded');
    dialog.style.height = '';
    return;
  }
  const animation = dialog.animate([
    { height: `${currentHeight}px` },
    { height: `${Math.max(0, targetHeight - bounce)}px`, offset: 0.72 },
    { height: `${targetHeight}px`, offset: 1 },
  ], { duration: 380, easing: 'cubic-bezier(0.22, 0.8, 0.25, 1)', fill: 'both' });
  blockerSettleAnimation = animation;
  animation.finished.then(() => {
    if (blockerSettleAnimation !== animation) return;
    blockerSettleAnimation = null;
    dialog.classList.remove('is-expanded', 'is-dragging');
    dialog.style.height = '';
    dialog.style.maxHeight = '';
    dialog.style.transform = '';
    animation.cancel();
  }).catch(() => {});
}

function isReviewPending(pending) {
  return pending?.kind === 'approval' && isReviewSnapshot(pending.review);
}

function reviewUiFor(pid) {
  return state.reviewUi[String(pid)];
}

function clearReviewFullscreenState() {
  const dialog = $('#blockerDialog');
  const layer = $('#blockerLayer');
  dialog?.classList.remove('is-review-fullscreen');
  layer?.classList.remove('is-review-fullscreen');
  state.reviewFullscreenPid = '';
  for (const ui of Object.values(state.reviewUi)) {
    ui.expanded = false;
    ui.reasonExpanded = false;
  }
}

function reviewPendingForFullscreen() {
  return state.pending.length === 1 && isReviewPending(state.pending[0]) ? state.pending[0] : null;
}

function reviewCanForward(review) {
  return review?.kind === 'review'
    && typeof review.reason?.reviewer === 'string' && review.reason.reviewer !== ''
    && review.config?.forwardMode !== 'never';
}

function reviewSendsWithNote(ui, review) {
  const noteVisible = review?.config?.noteEnabled !== false;
  return (noteVisible && ui.note.trim() !== '') || (reviewCanForward(review) && ui.forward === true);
}

function reviewBusyKind(ui, pendingUi) {
  if (ui?.busy) return ui.busy;
  if (!pendingUi?.submitting) return '';
  if (pendingUi.choice === 'allowed-once') return 'allow';
  if (pendingUi.choice === 'rejected') return 'reject';
  return '';
}

function reviewEditable(ui, pendingUi, interactive) {
  return Boolean(interactive) && !pendingUi?.submitting && !pendingUi?.submitted && !ui?.busy;
}

function findReviewCard(pid) {
  return $all('#blockerDialogBody .review-card').find((card) => card.dataset.pendingId === String(pid)) || null;
}

function reviewAnnotationFromTarget(target) {
  if (!(target instanceof Element)) return null;
  const card = target.closest('.review-card');
  if (!card) return null;
  const hit = target.closest('[data-review-hit], [data-review-pin], [data-review-note]');
  if (!hit) return null;
  const raw = hit.dataset.reviewHit ?? hit.dataset.reviewPin ?? hit.dataset.reviewNote;
  const index = Number(raw);
  if (!Number.isFinite(index)) return null;
  return { card, pid: card.dataset.pendingId || '', index };
}

function syncReviewAnnotationClasses(pid) {
  const pending = findPending(pid);
  const ui = reviewUiFor(pid);
  const card = findReviewCard(pid);
  if (!pending || !ui || !card || !isReviewPending(pending)) return;
  const view = effectiveAnnotations(pending.review, ui);
  const count = view.status === 'ok' ? view.annotations.length : 0;
  const pinned = count === 0 ? 0 : Math.min(Math.max(0, Number(ui.pinned) || 0), count - 1);
  for (const hit of $all('.arf-hit', card)) {
    const index = Number(hit.dataset.reviewHit);
    hit.classList.toggle('arf-hit--pinned', index === pinned);
    hit.classList.toggle('arf-hit--hovered', index === ui.hover);
  }
  for (const note of $all('.arf-note-card', card)) {
    const index = Number(note.dataset.reviewNote);
    note.classList.toggle('arf-note-card--pinned', index === pinned);
    note.classList.toggle('arf-note-card--hovered', index === ui.hover);
    note.setAttribute('aria-pressed', index === pinned ? 'true' : 'false');
  }
  for (const pin of $all('.arf-pin', card)) {
    const index = Number(pin.dataset.reviewPin);
    pin.setAttribute('aria-pressed', index === pinned ? 'true' : 'false');
  }
  const inspector = card.querySelector('[data-review-inspector]');
  if (inspector) {
    inspector.dataset.arfPinned = String(pinned);
    inspector.dataset.arfHover = ui.hover === null ? '' : String(ui.hover);
  }
}

function setReviewHover(pid, index) {
  const ui = reviewUiFor(pid);
  if (!ui) return;
  const next = Number.isFinite(index) ? index : null;
  if (ui.hover === next) return;
  ui.hover = next;
  syncReviewAnnotationClasses(pid);
}

function scrollToReviewAnnotation(pid, index) {
  const card = findReviewCard(pid);
  if (!card) return;
  const viewport = card.querySelector('.arf-code-viewport');
  const target = card.querySelector(`.arf-hit[data-review-hit="${index}"], .arf-pin[data-review-pin="${index}"]`);
  if (!viewport || !target) return;
  const viewportRect = viewport.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const top = viewport.scrollTop + (targetRect.top - viewportRect.top) - viewport.clientHeight / 2 + targetRect.height / 2;
  const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  viewport.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
}

function selectReviewAnnotation(pid, index) {
  const pending = findPending(pid);
  const ui = reviewUiFor(pid);
  if (!pending || !ui || !isReviewPending(pending)) return;
  const view = effectiveAnnotations(pending.review, ui);
  if (view.status !== 'ok' || view.annotations.length === 0) return;
  const count = view.annotations.length;
  const target = ((Number(index) || 0) % count + count) % count;
  ui.pinned = target;
  ui.hover = null;
  if (ui.rawMode === true) {
    ui.rawMode = false;
    renderBlockerUi();
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => scrollToReviewAnnotation(pid, target));
    });
    return;
  }
  syncReviewAnnotationClasses(pid);
  scrollToReviewAnnotation(pid, target);
}

function syncReviewNoteUi(pid) {
  const pending = findPending(pid);
  const ui = reviewUiFor(pid);
  const card = findReviewCard(pid);
  if (!pending || !ui || !card || !isReviewPending(pending)) return;
  const config = pending.review.config || {};
  const max = Number(config.noteMaxChars) > 0 ? Number(config.noteMaxChars) : 2000;
  const tooLong = ui.note.length > max;
  const counter = card.querySelector('[data-review-counter]');
  if (counter) {
    counter.textContent = `${ui.note.length} / ${max}`;
    counter.dataset.over = tooLong ? 'true' : 'false';
  }
  const noteError = card.querySelector('[data-review-note-error]');
  if (noteError) {
    noteError.hidden = !tooLong;
    noteError.textContent = tooLong ? `说明超过 ${max} 字，请缩短后再提交` : '';
  }
  const pendingUi = state.pendingUi[pid] || {};
  const editable = reviewEditable(ui, pendingUi, canInteract());
  const reject = card.querySelector('[data-action="review-reject"]');
  if (reject) reject.disabled = !editable || tooLong;
  const label = card.querySelector('[data-review-reject-label]');
  if (label) {
    const busyKind = reviewBusyKind(ui, pendingUi);
    label.textContent = busyKind === 'reject' ? '提交中…' : reviewSendsWithNote(ui, pending.review) ? '拒绝并发送说明' : '拒绝';
  }
}

function ensureReviewAnnotations(pid, { render = true } = {}) {
  const pending = findPending(pid);
  const ui = reviewUiFor(pid);
  if (!pending || !ui || !isReviewPending(pending)) return;
  if (pending.review.config?.annotate === false) return;
  if (!needsAnnotations(pending.review, ui)) return;
  const key = reviewKey(pending.review);
  const locale = reviewLocale(pending.review);
  ui.annotationsKey = key;
  ui.annotations = { status: 'loading', targetLanguage: locale };
  ui.annotationsPending = true;
  if (render) renderBlockerUi();
  const callId = String(pending.review.callId);
  const url = `${API_BASE}/review/annotations?callId=${encodeURIComponent(callId)}&locale=${encodeURIComponent(locale)}`;
  fetchJson(url, { method: 'GET', headers: { Accept: 'application/json' } })
    .then((data) => {
      if (reviewUiFor(pid) !== ui || ui.annotationsKey !== key) return;
      ui.annotations = normalizeAnnotationView(data?.view ?? data, locale);
      ui.annotationsPending = false;
      if (!isReviewPending(findPending(pid))) return;
      renderBlockerUi();
      window.requestAnimationFrame(syncReviewLayouts);
    })
    .catch(() => {
      if (reviewUiFor(pid) !== ui || ui.annotationsKey !== key) return;
      ui.annotations = { status: 'failed', targetLanguage: locale };
      ui.annotationsPending = false;
      if (!isReviewPending(findPending(pid))) return;
      renderBlockerUi();
    });
}

function syncReviewLayouts() {
  let changed = false;
  for (const pending of state.pending) {
    if (!isReviewPending(pending)) continue;
    const pid = String(pending.id);
    const ui = reviewUiFor(pid);
    if (!ui || !ui.expanded) continue;
    const card = findReviewCard(pid);
    const viewport = card?.querySelector('.arf-code-viewport');
    if (!viewport) continue;
    const width = viewport.clientWidth;
    if (width > 0 && Math.abs(width - (Number(ui.codeWidth) || 0)) > 4) {
      ui.codeWidth = width;
      changed = true;
    }
  }
  if (changed) renderBlockerUi();
}

function renderReviewPendingCard(pending) {
  const pid = String(pending.id);
  const ui = reviewUiFor(pid);
  if (!ui) return renderApprovalCard(pending);
  return renderReviewCard(pending, {
    ui,
    pendingUi: state.pendingUi[pid] || {},
    interactive: canInteract(),
  });
}

function withReviewTransition(update, after) {
  const dialog = $('#blockerDialog');
  const reduce = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const animate = dialog?.classList.contains('is-review-sheet') === true
    && typeof document.startViewTransition === 'function'
    && !reduce;
  let ran = false;
  const run = () => {
    if (ran) return;
    ran = true;
    update();
  };
  if (!animate) {
    run();
    after?.();
    return;
  }
  try {
    const transition = document.startViewTransition(run);
    transition.updateCallbackDone.then(() => after?.()).catch(() => {});
    transition.finished.catch(() => {});
  } catch {
    run();
    after?.();
  }
}

function expandReview(pid) {
  const pending = findPending(pid);
  const ui = reviewUiFor(pid);
  if (!pending || !ui || !isReviewPending(pending)) return;
  freezeBlockerSettle();
  withReviewTransition(() => {
    clearReviewFullscreenState();
    ui.expanded = true;
    ui.reasonExpanded = true;
    state.reviewFullscreenPid = String(pid);
    setBlockerFullscreen(true);
    const dialog = $('#blockerDialog');
    dialog?.classList.add('is-review-fullscreen');
    $('#blockerLayer')?.classList.add('is-review-fullscreen');
    ensureReviewAnnotations(pid, { render: false });
    renderBlockerUi();
  }, () => {
    window.requestAnimationFrame(() => {
      const card = findReviewCard(pid);
      card?.querySelector('.arf-body--review')?.focus({ preventScroll: true });
      syncReviewLayouts();
    });
  });
}

function exitReviewFullscreen() {
  if (state.reviewFullscreenPid === '') return;
  withReviewTransition(() => {
    exitBlockerFullscreen();
  }, () => {
    window.requestAnimationFrame(() => {
      const dialog = $('#blockerDialog');
      const target = dialog?.querySelector('.blocker-review-expand');
      if (target instanceof HTMLElement && !target.hidden) target.focus({ preventScroll: true });
    });
  });
}

function toggleReviewOriginal(pid) {
  const ui = reviewUiFor(pid);
  if (!ui) return;
  ui.showOriginal = !ui.showOriginal;
  ui.reasonExpanded = Boolean(ui.expanded);
  renderBlockerUi();
}

function toggleReviewReason(pid) {
  const ui = reviewUiFor(pid);
  if (!ui) return;
  ui.reasonExpanded = !ui.reasonExpanded;
  renderBlockerUi();
}

function toggleReviewFocus(pid) {
  const pending = findPending(pid);
  const ui = reviewUiFor(pid);
  if (!pending || !ui || !isReviewPending(pending)) return;
  const view = effectiveAnnotations(pending.review, ui);
  if (view.status !== 'ok' || view.annotations.length === 0) return;
  ui.focusMode = !ui.focusMode;
  renderBlockerUi();
}

function toggleReviewRaw(pid) {
  const ui = reviewUiFor(pid);
  if (!ui) return;
  ui.rawMode = !ui.rawMode;
  renderBlockerUi();
}

function toggleReviewExplain(pid) {
  const ui = reviewUiFor(pid);
  if (!ui) return;
  ui.explainOperators = !ui.explainOperators;
  renderBlockerUi();
}

function copyReviewCommand(pid) {
  const pending = findPending(pid);
  const command = typeof pending?.review?.command === 'string' ? pending.review.command : '';
  if (command === '') return;
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (!clipboard || typeof clipboard.writeText !== 'function') {
    showToast('复制失败，请检查剪贴板权限', 'error');
    return;
  }
  void clipboard.writeText(command).then(() => {
    showToast('已复制原始命令', 'success');
  }, () => {
    showToast('复制失败，请检查剪贴板权限', 'error');
  });
}

async function allowReviewApproval(pid) {
  const pending = findPending(pid);
  const ui = reviewUiFor(pid);
  const pendingUi = state.pendingUi[pid];
  if (!pending || !ui || !pendingUi || !isReviewPending(pending)) return;
  if (!reviewEditable(ui, pendingUi, canInteract())) return;
  ui.error = null;
  try {
    await dispatchApproval(pid, 'allowed-once');
  } catch {
    // dispatchApproval already reports the failure on pendingUi.
  }
}

async function rejectReviewApproval(pid, withNote) {
  const pending = findPending(pid);
  const ui = reviewUiFor(pid);
  const pendingUi = state.pendingUi[pid];
  if (!pending || !ui || !pendingUi || !isReviewPending(pending)) return;
  if (!reviewEditable(ui, pendingUi, canInteract())) return;
  const config = pending.review.config || {};
  const max = Number(config.noteMaxChars) > 0 ? Number(config.noteMaxChars) : 2000;
  if (ui.note.length > max) return;
  const noteVisible = config.noteEnabled !== false;
  const noteText = withNote && noteVisible ? ui.note : '';
  const forwardChoice = withNote && reviewCanForward(pending.review) && ui.forward === true;
  const feedbackSent = noteText.trim() !== '' || forwardChoice;
  ui.busy = 'reject';
  ui.error = null;
  renderBlockerUi();
  if (feedbackSent) {
    try {
      const result = await fetchJson(`${API_BASE}/review/note`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          callId: String(pending.review.callId),
          note: noteText,
          forward: forwardChoice,
          locale: reviewLocale(pending.review),
        }),
      });
      if (result?.ok === false) {
        throw Object.assign(new Error(result.message || '自动审查反馈未接受说明'), {
          code: typeof result.code === 'string' ? result.code : 'review_feedback_failed',
        });
      }
    } catch (error) {
      if (isReviewPending(findPending(pid))) {
        ui.error = {
          code: typeof error?.code === 'string' ? error.code : 'network',
          message: errorText(error, '提交失败，请稍后重试。'),
        };
        ui.busy = '';
        renderBlockerUi();
      } else {
        ui.busy = '';
      }
      return;
    }
  }
  ui.busy = '';
  try {
    await dispatchApproval(pid, 'rejected');
  } catch {
    return;
  }
  if (feedbackSent) {
    showToast('已拒绝，说明已转交', 'success');
    watchReviewDelivery(String(pending.review.callId));
  }
}

function retryReviewApproval(pid) {
  const ui = reviewUiFor(pid);
  if (!ui) return;
  ui.error = null;
  void rejectReviewApproval(pid, true);
}

function watchReviewDelivery(callId) {
  if (typeof window === 'undefined' || callId === '') return;
  const deadline = Date.now() + 6000;
  const tick = async () => {
    try {
      const data = await fetchJson(`${API_BASE}/review/delivery?callId=${encodeURIComponent(callId)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const delivery = data?.state;
      if (delivery === 'failed') {
        showToast('拒绝成功，但说明转交失败；请查看 Host 日志', 'error');
        return;
      }
      if (delivery === 'delivered') return;
    } catch {
      // The host may not have recorded the rejection yet; keep polling.
    }
    if (Date.now() >= deadline) return;
    window.setTimeout(() => { void tick(); }, 300);
  };
  window.setTimeout(() => { void tick(); }, 300);
}

function ensureBlockerStructure(body) {
  let stack = body.querySelector(':scope > .blocker-detail-stack');
  let native = stack?.querySelector(':scope > #blockerNativeCards');
  if (!stack || !native) {
    body.innerHTML = '<div class="blocker-detail-stack"><div id="blockerNativeCards"></div></div>';
    stack = body.querySelector('.blocker-detail-stack');
    native = stack?.querySelector('#blockerNativeCards');
  }
  return { native };
}

function renderBlockerDialog() {
  const body = $('#blockerDialogBody');
  if (!body || !state.blockerOpen || state.locked) return;
  const { native } = ensureBlockerStructure(body);
  if (!native) return;
  if (!state.pending.length) {
    native.innerHTML = '';
    delete body._renderKey;
    syncBlockerChrome();
    return;
  }
  let reviewFullscreen = false;
  if (state.reviewFullscreenPid !== '') {
    const pending = findPending(state.reviewFullscreenPid);
    const ui = reviewUiFor(state.reviewFullscreenPid);
    reviewFullscreen = Boolean(pending && ui && ui.expanded && isReviewPending(pending));
    if (!reviewFullscreen) setBlockerFullscreen(false);
  }
  const key = blockerDialogRenderKey();
  if (body._renderKey === key) {
    syncBlockerChrome();
    return;
  }
  const cards = [];
  if (reviewFullscreen) {
    cards.push(renderReviewPendingCard(findPending(state.reviewFullscreenPid)));
  } else {
    state.pending.forEach((pending, index) => {
      if (pending.kind === 'approval') {
        if (isReviewPending(pending)) cards.push(renderReviewPendingCard(pending));
        else cards.push(renderApprovalCard(pending));
      } else if (pending.kind === 'question') {
        cards.push(renderQuestionCard(pending, index));
      }
    });
  }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const focusInfo = active && body.contains(active)
    ? {
        action: active.dataset?.action || '',
        pendingId: active.dataset?.pendingId || '',
        reviewNote: active.hasAttribute?.('data-review-note') === true,
        reviewForward: active.hasAttribute?.('data-review-forward') === true,
        selectionStart: active instanceof HTMLTextAreaElement ? active.selectionStart : null,
        selectionEnd: active instanceof HTMLTextAreaElement ? active.selectionEnd : null,
      }
    : null;
  const scrollState = new Map();
  for (const card of $all('.review-card', native)) {
    const pid = card.dataset.pendingId || '';
    if (pid === '') continue;
    scrollState.set(pid, {
      body: card.querySelector('.arf-body--review')?.scrollTop || 0,
      code: card.querySelector('.arf-code-viewport')?.scrollTop || 0,
      rail: card.querySelector('.arf-rail-list')?.scrollTop || 0,
    });
  }
  const previousScroll = body.scrollTop;
  native.innerHTML = cards.join('');
  body._renderKey = key;
  body.scrollTop = previousScroll;
  for (const [pid, scroll] of scrollState) {
    const card = $all('.review-card', native).find((item) => item.dataset.pendingId === pid);
    if (!card) continue;
    const cardBody = card.querySelector('.arf-body--review');
    if (cardBody) cardBody.scrollTop = scroll.body;
    const code = card.querySelector('.arf-code-viewport');
    if (code) code.scrollTop = scroll.code;
    const rail = card.querySelector('.arf-rail-list');
    if (rail) rail.scrollTop = scroll.rail;
  }
  if (focusInfo) {
    let target = null;
    if (focusInfo.reviewNote) {
      target = $all('[data-review-note]', native).find((el) => el.dataset.pendingId === focusInfo.pendingId) || null;
    } else if (focusInfo.reviewForward) {
      target = $all('[data-review-forward]', native).find((el) => el.dataset.pendingId === focusInfo.pendingId) || null;
    } else if (focusInfo.action !== '') {
      target = $all('[data-action]', native).find((el) => el.dataset.action === focusInfo.action
        && (focusInfo.pendingId === '' || el.dataset.pendingId === focusInfo.pendingId)) || null;
    }
    if (target instanceof HTMLElement) {
      target.focus({ preventScroll: true });
      if (target instanceof HTMLTextAreaElement && focusInfo.selectionStart !== null) {
        const start = Math.min(focusInfo.selectionStart, target.value.length);
        const end = Math.min(focusInfo.selectionEnd ?? start, target.value.length);
        try { target.setSelectionRange(start, end); } catch { /* no-op */ }
      }
    }
  }
  syncReviewDecorations(native);
  syncBlockerChrome();
  if ($all('.review-card--expanded', native).length > 0) {
    window.requestAnimationFrame(syncReviewLayouts);
  }
}

function syncAppInert() {
  const app = $('#sessionApp');
  if (!app) return;
  const inert = Boolean(state.locked) || state.blockerOpen;
  if (inert) {
    app.inert = true;
    app.setAttribute('inert', '');
  } else {
    app.inert = false;
    app.removeAttribute('inert');
  }
}

function scrollBlockerPendingIntoView(pendingId) {
  const body = $('#blockerDialogBody');
  if (!body) return;
  if (body.scrollHeight <= body.clientHeight + 1) {
    body.scrollTop = 0;
    return;
  }
  if (!pendingId) {
    body.scrollTop = 0;
    return;
  }
  const card = $all('.pending-card', body).find((item) => item.dataset.pendingId === String(pendingId));
  if (!card) return;
  const offset = card.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
  body.scrollTop = Math.max(0, offset - 18);
}

function openBlockerDialog(pendingId = '') {
  if (state.locked || !state.pending.length) return;
  const layer = $('#blockerLayer');
  if (!layer) return;
  syncSessionTopbarHeight();
  if (state.blockerOpen) {
    scrollBlockerPendingIntoView(pendingId);
    return;
  }
  if (state.statsOpen) closeStatsPanel({ restoreFocus: false });
  closeLightbox();
  state.blockerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  state.blockerReturnPendingId = String(pendingId || '');
  state.blockerOpen = true;
  layer.hidden = false;
  document.body.classList.add('blocker-open');
  resetBlockerSheet();
  syncAppInert();
  renderBlockerDialog();
  window.requestAnimationFrame(() => {
    scrollBlockerPendingIntoView(pendingId);
    $('#blockerDialog')?.focus({ preventScroll: true });
  });
}

function closeBlockerDialog({ restoreFocus = true } = {}) {
  if (!state.blockerOpen) return;
  state.blockerOpen = false;
  const layer = $('#blockerLayer');
  if (layer) layer.hidden = true;
  document.body.classList.remove('blocker-open');
  const body = $('#blockerDialogBody');
  if (body) {
    const native = body.querySelector('#blockerNativeCards');
    if (native) native.innerHTML = '';
    delete body._renderKey;
    body.scrollTop = 0;
  }
  resetBlockerSheet();
  syncAppInert();
  const target = state.blockerReturnFocus;
  const returnPendingId = state.blockerReturnPendingId;
  state.blockerReturnFocus = null;
  state.blockerReturnPendingId = '';
  if (restoreFocus) {
    let focusTarget = target instanceof HTMLElement && target.isConnected
      && target !== document.body && target !== document.documentElement ? target : null;
    if (!focusTarget && returnPendingId !== '') {
      focusTarget = $all('#messageList .blocker-summary')
        .find((button) => button.dataset.pendingId === returnPendingId) || null;
    }
    if (focusTarget) {
      try { focusTarget.focus({ preventScroll: true }); } catch { /* no-op */ }
    }
  }
}

function trapBlockerFocus(event) {
  const dialog = $('#blockerDialog');
  if (!dialog) return;
  const focusables = $all('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])', dialog)
    .filter((el) => el.getClientRects().length > 0 && !el.closest('[hidden]'));
  if (!focusables.length) {
    event.preventDefault();
    dialog.focus({ preventScroll: true });
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (active === dialog || !dialog.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus({ preventScroll: true });
    return;
  }
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}

function renderBlockerUi() {
  renderBlockerDialog();
  renderMessagesDom();
}

/* --------------------------------------------------------------------------
   Todo list, outbound queue, and delivery mode
   -------------------------------------------------------------------------- */

function normalizeTodos(value) {
  const todos = [];
  for (const item of asArray(value)) {
    if (!isObj(item)) continue;
    const content = String(item.content ?? '').trim();
    if (!content) continue;
    const status = item.status === 'completed' || item.status === 'in_progress' ? item.status : 'pending';
    todos.push({ content, status });
    if (todos.length >= 200) break;
  }
  return todos;
}

function normalizeQueue(value) {
  const queue = [];
  for (const item of asArray(value)) {
    if (!isObj(item)) continue;
    const id = String(item.id ?? '');
    if (!id) continue;
    const placement = item.placement === 'steering' ? 'steering' : 'queued';
    queue.push({ id, placement, blocks: asArray(item.blocks).filter(isObj) });
    if (queue.length >= 100) break;
  }
  return queue;
}

function renderTodoDock() {
  const dock = $('#todoDock');
  if (!dock) return;
  const todos = state.todos;
  if (state.locked || !todos.length) {
    if (!dock.hidden || dock.firstElementChild) {
      dock.hidden = true;
      dock.replaceChildren();
      dock._lastHtml = '';
    }
    return;
  }
  const done = todos.filter((item) => item.status === 'completed').length;
  const active = todos.filter((item) => item.status === 'in_progress').length;
  const pending = todos.length - done - active;
  const progress = [
    done > 0 ? `${done} 已完成` : '',
    active > 0 ? `${active} 进行中` : '',
    pending > 0 ? `${pending} 待处理` : '',
  ].filter(Boolean).join(' · ');
  const expanded = !state.todoCollapsed;
  const statusLabels = { completed: '已完成', in_progress: '进行中', pending: '待处理' };
  const items = todos.map((item) => {
    const status = item.status;
    const glyph = status === 'completed'
      ? icon('checkCircle', 14)
      : `<span class="todo-dot ${status === 'in_progress' ? 'is-active' : ''}" aria-hidden="true"></span>`;
    return `<li class="todo-item is-${status}">
      <span class="todo-glyph" aria-hidden="true">${glyph}</span>
      <span class="todo-content">${esc(item.content)}</span>
      <span class="sr-only">${statusLabels[status]}</span>
    </li>`;
  }).join('');
  const html = `<section class="todo-card ${expanded ? 'is-open' : ''}" aria-label="任务清单">
    <button type="button" class="todo-toggle" data-action="toggle-todo" aria-expanded="${expanded}">
      <span class="todo-lead" aria-hidden="true">${icon('checklist', 15)}</span>
      <span class="todo-title">TODO</span>
      <span class="todo-progress">${esc(progress)}</span>
      <span class="todo-chevron" aria-hidden="true">${icon('chevronDown', 13)}</span>
    </button>
    ${expanded ? `<ul class="todo-list">${items}</ul>` : ''}
  </section>`;
  dock.hidden = false;
  if (dock._lastHtml === html) return;
  dock.innerHTML = html;
  dock._lastHtml = html;
}

function queuePreviewText(item) {
  const text = asArray(item.blocks)
    .filter((block) => block.type === 'text')
    .map((block) => String(block.text ?? ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

function visibleQueueItems() {
  const remaining = new Map();
  for (const echo of state.optimistic) {
    const key = echoFingerprint(echo.blocks);
    remaining.set(key, (remaining.get(key) || 0) + 1);
  }
  const visible = [];
  for (const item of state.queue) {
    const key = echoFingerprint(item.blocks);
    const count = remaining.get(key) || 0;
    if (count > 0) {
      remaining.set(key, count - 1);
      continue;
    }
    visible.push(item);
  }
  return visible;
}

function renderQueueDock() {
  const dock = $('#queueDock');
  if (!dock) return;
  const queued = state.locked ? [] : visibleQueueItems();
  if (!queued.length) {
    if (!dock.hidden || dock.firstElementChild) {
      dock.hidden = true;
      dock.replaceChildren();
      dock._lastHtml = '';
    }
    return;
  }
  const rows = queued.map((item) => {
    const images = item.blocks.filter((block) => block.type === 'image').length;
    const files = item.blocks.filter((block) => block.type === 'file').length;
    const text = queuePreviewText(item);
    const attachments = [
      images > 0 ? `<span class="queue-attachment">${icon('image', 12)}<span>${images} 张图片</span></span>` : '',
      files > 0 ? `<span class="queue-attachment">${icon('file', 12)}<span>${files} 个文件</span></span>` : '',
    ].join('');
    const busy = state.queueBusyId === item.id;
    let tail;
    if (item.placement === 'steering') {
      tail = '<span class="queue-state is-steering">已插队 · 等待下一步</span>';
    } else {
      const unavailable = !state.running
        ? '当前没有运行中的轮次，暂时不能插队'
        : !canInteract() ? '连接尚未就绪，暂时不能插队' : '';
      const disabled = busy || unavailable !== '' || Boolean(state.queueBusyId);
      const title = unavailable || (busy ? '正在强制插队…' : '不等当前回复结束，强制插到下一步');
      tail = `<span class="queue-state">排队中</span>
        <button type="button" class="queue-steer-btn" data-action="queue-steer" data-item-id="${esc(item.id)}" title="${esc(title)}" ${disabled ? 'disabled' : ''}>${busy ? '<span class="spinner spinner-sm" aria-hidden="true"></span><span>插队中…</span>' : `${icon('bolt', 12)}<span>强制插队</span>`}</button>`;
    }
    return `<li class="queue-item is-${item.placement}">
      <span class="queue-icon" aria-hidden="true">${icon('queue', 14)}</span>
      <div class="queue-copy">
        <div class="queue-text">${text ? esc(text) : '<span class="muted">（仅附件）</span>'}</div>
        ${attachments ? `<div class="queue-attachments">${attachments}</div>` : ''}
      </div>
      <div class="queue-tail">${tail}</div>
    </li>`;
  }).join('');
  const html = `<div class="queue-card">
    <div class="queue-head"><span class="queue-head-icon" aria-hidden="true">${icon('queue', 12)}</span><span>待发送队列</span><span class="queue-count">${queued.length}</span></div>
    <ul class="queue-list">${rows}</ul>
  </div>`;
  dock.hidden = false;
  if (dock._lastHtml === html) return;
  dock.innerHTML = html;
  dock._lastHtml = html;
}

function renderComposerMode() {
  const host = $('#composerMode');
  if (!host) return;
  const show = state.running && !state.locked && !state.pending.length;
  if (!show) {
    if (!host.hidden || host.firstElementChild) {
      host.hidden = true;
      host.replaceChildren();
      host._lastHtml = '';
    }
    return;
  }
  const mode = state.sendMode === 'steer' ? 'steer' : 'queue';
  const disabled = state.sending ? 'disabled' : '';
  const html = `<span class="send-mode-caption">${state.sending ? '正在发送…' : '回复进行中'}</span>
    <div class="send-mode-options" role="group" aria-label="发送方式">
      <button type="button" class="send-mode-btn ${mode === 'queue' ? 'is-active' : ''}" data-action="set-send-mode" data-mode="queue" aria-pressed="${mode === 'queue'}" title="等当前回复结束后再发送" ${disabled}>排队发送</button>
      <button type="button" class="send-mode-btn is-steer ${mode === 'steer' ? 'is-active' : ''}" data-action="set-send-mode" data-mode="steer" aria-pressed="${mode === 'steer'}" title="不等当前回复结束，强制插队到下一步" ${disabled}>${icon('bolt', 12)}<span>强制插队</span></button>
    </div>`;
  host.hidden = false;
  if (host._lastHtml === html) return;
  host.innerHTML = html;
  host._lastHtml = html;
}

function permissionMenu() {
  return $('#permissionPopover');
}

function closePermissionMenu({ restoreFocus = false } = {}) {
  const popover = permissionMenu();
  const trigger = $('#permissionBtn');
  if (popover && !popover.hidden) popover.hidden = true;
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger?.focus({ preventScroll: true });
}

function renderPermissionMenu() {
  const popover = permissionMenu();
  if (!popover) return;
  const permission = state.permission;
  const options = asArray(permission?.options);
  if (!permission || options.length === 0) {
    popover.hidden = true;
    return;
  }
  const signature = `${permission.current}\u0001${options.map((option) => `${option.value}\u0000${option.name}`).join('\u0001')}`;
  if (popover._signature === signature) return;
  popover._signature = signature;
  popover.innerHTML = `<div class="permission-menu-title">审查模式</div>${options.map((option) => {
    const selected = option.value === permission.current;
    return `<button type="button" class="permission-menu-option ${selected ? 'is-selected' : ''}" role="menuitemradio" aria-checked="${selected}" data-action="set-permission" data-permission-value="${esc(option.value)}" title="${esc(option.description || option.name)}">${icon(selected ? 'check' : 'shield', 14)}<span>${esc(option.name)}</span>${selected ? '<span class="permission-menu-check">当前</span>' : ''}</button>`;
  }).join('')}`;
}

function positionPermissionMenu() {
  const trigger = $('#permissionBtn');
  const popover = permissionMenu();
  if (!trigger || !popover || popover.hidden) return;
  const rect = trigger.getBoundingClientRect();
  const margin = 12;
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const left = Math.min(window.innerWidth - width - margin, Math.max(margin, rect.left));
  let top = rect.top - height - 8;
  if (top < margin) top = Math.min(window.innerHeight - height - margin, rect.bottom + 8);
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
}

function openPermissionMenu(trigger) {
  const popover = permissionMenu();
  if (!popover || !state.permission) return;
  renderPermissionMenu();
  popover.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  positionPermissionMenu();
  const selected = popover.querySelector('[aria-checked="true"]');
  (selected || popover.querySelector('.permission-menu-option'))?.focus({ preventScroll: true });
}

function renderPermissionControl() {
  const host = $('#composerPermission');
  const trigger = $('#permissionBtn');
  const value = $('#permissionValue');
  if (!host || !trigger || !value) return;
  const permission = state.permission;
  const options = asArray(permission?.options);
  if (!permission || options.length === 0) {
    host.hidden = true;
    closePermissionMenu();
    return;
  }
  host.hidden = false;
  const current = options.find((option) => option.value === permission.current);
  value.textContent = current?.name || permission.current || '';
  const disabled = !canInteract() || state.permissionBusy;
  trigger.disabled = disabled;
  trigger.title = state.permissionBusy ? '正在切换审查模式…' : '审查模式';
  if (disabled) {
    closePermissionMenu();
    return;
  }
  const popover = permissionMenu();
  if (popover && !popover.hidden) {
    renderPermissionMenu();
    positionPermissionMenu();
  }
}

function fittingSummaryItems(host, items) {
  if (items.length <= 1) return items.slice();
  const style = getComputedStyle(host);
  const probe = document.createElement('span');
  probe.style.position = 'absolute';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.whiteSpace = 'nowrap';
  probe.style.fontFamily = style.fontFamily;
  probe.style.fontSize = style.fontSize;
  probe.style.fontWeight = style.fontWeight;
  probe.style.letterSpacing = style.letterSpacing;
  document.body.append(probe);
  // Reserve the arrow, the flex gap and the bar's horizontal padding.
  const padding = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const available = Math.max(0, host.clientWidth - padding - gap - 24 - 2);
  const chosen = [];
  let used = 0;
  for (const item of items) {
    probe.textContent = item.text;
    const width = Math.ceil(probe.getBoundingClientRect().width) + 11;
    if (chosen.length > 0 && used + width > available) break;
    chosen.push(item);
    used += width;
  }
  probe.remove();
  return chosen.length > 0 ? chosen : items.slice(0, 1);
}

function renderStatsFooter() {
  const host = $('#sessionStats');
  if (!host) return;
  if (state.locked || !isObj(state.stats)) {
    if (state.statsOpen) closeStatsPanel({ restoreFocus: false });
    if (!host.hidden || host.firstElementChild) {
      host.hidden = true;
      host.replaceChildren();
      host._lastHtml = '';
    }
    return;
  }
  const summary = deriveStatsSummary(state.stats);
  if (!summary) {
    if (state.statsOpen) closeStatsPanel({ restoreFocus: false });
    if (!host.hidden || host.firstElementChild) {
      host.hidden = true;
      host.replaceChildren();
      host._lastHtml = '';
    }
    return;
  }
  host.hidden = false;
  const chosen = fittingSummaryItems(host, summary.items);
  const hiddenCount = summary.items.length - chosen.length;
  const groups = chosen
    .map((item) => `<span class="stat-group stat-${esc(item.id)}" title="${esc(item.text)}"><span class="stat-reading">${esc(item.text)}</span></span>`)
    .join('');
  const html = `<span class="stat-summary">${groups}</span><span class="stat-arrow${hiddenCount > 0 ? ' has-more' : ''}" aria-hidden="true">${icon('chevronUp', 15)}</span>`;
  host.setAttribute('aria-label', `会话统计：${summary.items.map((item) => item.text).join('，')}${hiddenCount > 0 ? `；另有 ${hiddenCount} 项未显示` : ''}。点按查看详情`);
  host.setAttribute('aria-expanded', state.statsOpen ? 'true' : 'false');
  if (host._lastHtml !== html) {
    host.innerHTML = html;
    host._lastHtml = html;
  }
  if (state.statsOpen) renderStatsPanel();
}

function normalizeDisplayMode(mode) {
  return DISPLAY_MODES.includes(mode) ? mode : 'compact';
}

function applyDisplayMode(mode) {
  const next = normalizeDisplayMode(mode);
  const changed = state.displayMode !== next;
  state.displayMode = next;
  const app = $('#sessionApp');
  if (app) {
    app.dataset.displayMode = next;
    app.dataset.toolDisplay = next === 'detailed' || next === 'verbose' ? 'detailed' : 'compact';
  }
  if (changed) {
    renderMessagesDom();
    renderStreaming();
    const streamingThink = $('#streamingHost .think-disclosure.is-streaming');
    if (streamingThink) streamingThink.open = next === 'verbose';
  }
  if (state.statsOpen) renderStatsPanel();
}

async function setDisplayModePreference(mode) {
  const next = normalizeDisplayMode(mode);
  if (state.displayMode === next) return;
  const previous = state.displayMode;
  applyDisplayMode(next);
  try {
    const result = await fetchJson(`${API_BASE}/preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ displayMode: next }),
    });
    const applied = normalizeDisplayMode(result?.displayMode);
    if (applied !== next) applyDisplayMode(applied);
  } catch (error) {
    applyDisplayMode(previous);
    showToast(`工作步骤展示设置未保存：${errorText(error, '请稍后重试。')}`, 'error');
  }
}

function handleSettingsMessage(message) {
  const settings = isObj(message.settings) ? message.settings : null;
  const mode = settings ? settings.displayMode : message.displayMode;
  if (DISPLAY_MODES.includes(mode)) applyDisplayMode(mode);
}

function renderStatsPanel() {
  const body = $('#statsPanelBody');
  if (!body || !isObj(state.stats)) return;
  const groups = deriveStatsDetail(state.stats);
  const sessionMeta = `<div class="stats-session">
    <p class="stats-session-kicker">当前会话</p>
    <p class="stats-session-title">${esc(state.title || 'DSH 会话')}</p>
    <p class="stats-session-meta">${state.running ? '运行中' : '空闲'} · 已加载 ${state.messagesMap.size} 条消息${state.sessionId ? ` · <code>${esc(state.sessionId)}</code>` : ''}</p>
  </div>`;
  const modeButtons = DISPLAY_MODES.map((mode) => `<button type="button" class="stats-pref-btn ${state.displayMode === mode ? 'is-active' : ''}" data-action="set-display-mode" data-mode="${mode}" aria-pressed="${state.displayMode === mode}" title="${esc(DISPLAY_MODE_HINTS[mode])}">${esc(DISPLAY_MODE_LABELS[mode])}</button>`).join('');
  const toolPref = `<section class="stats-pref" aria-label="工作步骤展示">
    <div class="stats-pref-copy">
      <span class="stats-pref-title">工作步骤展示</span>
      <span class="stats-pref-hint">全局设置 · 所有会话共用</span>
      <span class="stats-pref-hint">${esc(DISPLAY_MODE_HINTS[state.displayMode])}</span>
    </div>
    <div class="stats-pref-options" role="group" aria-label="工作步骤展示方式">${modeButtons}</div>
  </section>`;
  const html = groups.map((group) => {
    const meter = group.meter
      ? `<div class="stats-meter" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${clamp(Math.round(group.meter.percent), 0, 100)}" aria-label="上下文占用"><i style="width:${clamp(group.meter.percent, 0, 100)}%"></i></div>`
      : '';
    const rows = group.rows.map((row) => `<div class="stats-row"><dt>${esc(row.label)}</dt><dd><span class="stats-row-value">${esc(row.value)}</span>${row.hint ? `<span class="stats-row-hint">${esc(row.hint)}</span>` : ''}</dd></div>`).join('');
    return `<section class="stats-section stats-section-${esc(group.id)}">
      <div class="stats-section-head"><h3>${esc(group.title)}</h3>${group.meter ? `<span class="stats-meter-caption">${esc(group.meter.caption)}</span>` : ''}</div>
      ${meter}
      <dl class="stats-rows">${rows}</dl>
    </section>`;
  }).join('');
  const content = sessionMeta + toolPref + (html || '<p class="stats-empty">暂时没有可显示的会话统计。</p>');
  if (body._lastHtml === content) return;
  body.innerHTML = content;
  body._lastHtml = content;
}

function openStatsPanel() {
  if (state.locked || !isObj(state.stats) || !deriveStatsSummary(state.stats)) return;
  const layer = $('#statsLayer');
  if (!layer) return;
  state.statsOpen = true;
  layer.hidden = false;
  const host = $('#sessionStats');
  if (host) host.setAttribute('aria-expanded', 'true');
  renderStatsPanel();
  window.requestAnimationFrame(() => {
    $('#statsPanel')?.querySelector('.stats-close')?.focus({ preventScroll: true });
  });
}

function closeStatsPanel({ restoreFocus = true } = {}) {
  if (!state.statsOpen) return;
  state.statsOpen = false;
  const layer = $('#statsLayer');
  if (layer) layer.hidden = true;
  const panel = $('#statsPanel');
  if (panel) {
    panel.classList.remove('is-dragging');
    panel.style.transform = '';
  }
  const host = $('#sessionStats');
  if (host) {
    host.setAttribute('aria-expanded', 'false');
    if (restoreFocus) host.focus({ preventScroll: true });
  }
}

function toggleStatsPanel() {
  if (state.statsOpen) closeStatsPanel();
  else openStatsPanel();
}

/* --------------------------------------------------------------------------
   Composer, attachments, notices
   -------------------------------------------------------------------------- */

function revokePreview(att) {
  if (att && att.previewUrl) {
    try { URL.revokeObjectURL(att.previewUrl); } catch { /* no-op */ }
    att.previewUrl = '';
  }
}

function renderAttachments() {
  const tray = $('#attachmentTray');
  if (!tray) return;
  if (!state.attachments.length) {
    if (!tray.hidden || tray.firstElementChild) {
      tray.hidden = true;
      tray.replaceChildren();
      tray._lastHtml = '';
    }
    return;
  }
  const html = state.attachments.map((att) => {
    const isImage = att.kind === 'image' && att.previewUrl;
    let statusText = '待上传';
    if (att.status === 'uploading') statusText = `上传中 ${Math.round(att.progress)}%`;
    else if (att.status === 'ready') statusText = '已就绪，等待发送';
    else if (att.status === 'error') statusText = att.error || '上传失败';
    const meta = `${fmtBytes(att.size)} · ${statusText}`;
    const removeDisabled = state.locked || (state.sending && att.status !== 'uploading');
    const removeLabel = att.status === 'uploading' ? '取消上传并移除附件' : '移除附件';
    const progress = clamp(Math.round(att.progress), 0, 100);
    const progressHtml = att.status === 'uploading'
      ? `<div class="chip-progress" role="progressbar" aria-label="上传进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><i style="width:${progress}%"></i></div>`
      : att.status === 'pending' ? '<div class="chip-progress"><i style="width:0%"></i></div>' : '';
    return `<div class="attachment-chip is-${esc(att.status)}" data-attachment-key="${esc(att.key)}">
      <div class="chip-thumb">${isImage ? `<img src="${esc(att.previewUrl)}" alt="">` : icon(att.kind === 'image' ? 'image' : 'file', 18)}</div>
      <div class="chip-body">
        <span class="chip-name" title="${esc(att.name)}">${esc(att.name)}</span>
        <span class="chip-meta" title="${esc(meta)}">${esc(meta)}</span>
        ${progressHtml}
      </div>
      <button type="button" class="chip-remove" data-action="remove-attachment" data-key="${esc(att.key)}" aria-label="${removeLabel}：${esc(att.name)}" title="${removeLabel}" ${removeDisabled ? 'disabled' : ''}>${icon('x', 14)}</button>
    </div>`;
  }).join('');
  tray.hidden = false;
  if (tray._lastHtml === html) return;
  tray.innerHTML = html;
  tray._lastHtml = html;
}

function clearAttachments() {
  for (const att of state.attachments) revokePreview(att);
  state.attachments = [];
}

function autosizeComposer() {
  const textarea = $('#messageInput');
  if (!textarea) return;
  textarea.style.height = 'auto';
  const target = Math.min(160, Math.max(33, textarea.scrollHeight));
  textarea.style.height = `${target}px`;
}

function syncComposerControls() {
  const textarea = $('#messageInput');
  const send = $('#sendBtn');
  const card = $('#composerCard');
  const locked = Boolean(state.locked);
  const interactive = canInteract();
  const hasPending = state.pending.length > 0;
  const sending = state.sending;
  const canAttach = interactive && !hasPending && !sending;
  if (textarea) {
    textarea.disabled = locked || sending;
    if (locked) textarea.placeholder = '会话链接已失效';
    else if (sending) textarea.placeholder = '正在发送消息，请稍候…';
    else if (hasPending) textarea.placeholder = '会话被阻塞；仍可先写下草稿…';
    else if (!interactive) {
      textarea.placeholder = state.wsState === 'open' && state.awaitingSync
        ? '正在同步会话…'
        : state.online === false ? 'DSH 当前离线，草稿会保留…' : '正在连接会话…';
    } else textarea.placeholder = '写下回复或指令…';
  }
  $all('[data-action="pick-images"], [data-action="pick-files"], [data-action="pick-camera"]').forEach((btn) => { btn.disabled = !canAttach; });
  for (const id of ['imageInput', 'fileInput', 'cameraInput']) {
    const input = document.getElementById(id);
    if (input) input.disabled = !canAttach;
  }
  if (send) {
    const hasContent = state.composerText.trim().length > 0 || state.attachments.length > 0;
    send.disabled = !(interactive && !hasPending && !sending && hasContent);
    if (sending) {
      if (send.dataset.mode !== 'sending') {
        send.innerHTML = `<span class="spinner" aria-hidden="true"></span><span class="send-label">发送中</span>`;
        send.dataset.mode = 'sending';
      }
      send.setAttribute('aria-busy', 'true');
    } else {
      if (send.dataset.mode !== 'normal') {
        send.innerHTML = `<span class="send-label">发送</span>${icon('arrowUp', 16)}`;
        send.dataset.mode = 'normal';
      }
      send.removeAttribute('aria-busy');
    }
  }
  renderComposerMode();
  renderPermissionControl();
  if (card) card.classList.toggle('is-locked', locked || !interactive);
}

function syncComposerNotice() {
  const el = $('#composerNotice');
  if (!el) return;
  let notice = null;
  if (!state.locked) {
    const disconnecting = state.wsState !== 'open' && (state.everOpened || state.reconnectAttempt > 0);
    const syncing = state.wsState === 'open' && state.awaitingSync && (state.hadDisconnect || state.viewLoaded);
    if (disconnecting) notice = { tone: 'error', text: '连接中断，正在重连… 已输入的草稿会保留。' };
    else if (syncing) notice = { tone: 'info', text: '连接已恢复，正在同步会话…' };
    else if (state.wsState === 'open' && !state.awaitingSync && state.online === false) notice = { tone: '', text: 'DSH 当前离线，暂时无法发送或处理请求；草稿会保留。' };
    else if (state.pending.length > 0) {
      notice = {
        tone: '',
        text: '会话已被阻塞：发送与添加附件已暂停，仍可先写下草稿。',
        action: 'open-blocker',
        pendingId: String(state.pending[0]?.id ?? ''),
        actionLabel: state.pending.length > 1 ? `查看 ${state.pending.length} 个请求` : '查看请求',
      };
    } else if (state.composerError) notice = { tone: 'error', text: state.composerError, dismiss: true };
  }
  if (!notice) {
    if (el._noticeKey !== '') {
      el.hidden = true;
      el.replaceChildren();
      el.className = 'composer-notice';
      el._noticeKey = '';
    }
    return;
  }
  const noticeKey = `${notice.tone}|${notice.text}|${notice.dismiss ? '1' : '0'}|${notice.action ?? ''}|${notice.pendingId ?? ''}|${notice.actionLabel ?? ''}`;
  if (el._noticeKey === noticeKey) return;
  el._noticeKey = noticeKey;
  el.hidden = false;
  el.className = `composer-notice${notice.tone ? ` is-${notice.tone}` : ''}`;
  const iconName = notice.tone === 'error' ? 'alert' : notice.tone === 'info' ? 'info' : 'alert';
  const actionHtml = notice.action === 'open-blocker'
    ? `<button type="button" class="notice-action" data-action="open-blocker" data-pending-id="${esc(notice.pendingId ?? '')}">${esc(notice.actionLabel ?? '查看请求')}</button>`
    : '';
  el.innerHTML = `${icon(iconName, 15)}<span>${esc(notice.text)}</span>${actionHtml}${notice.dismiss ? `<button type="button" class="notice-close" data-action="dismiss-composer-error" aria-label="关闭提示" title="关闭提示">${icon('x', 13)}</button>` : ''}`;
}

function updateConnectivityUI() {
  const app = $('#sessionApp');
  const pill = $('#statusPill');
  const statusText = $('#statusText');
  const strip = $('#connectionStrip');
  const banner = $('#offlineBanner');
  if (!app || !pill || !statusText || !strip || !banner) return;
  const offline = !state.locked && state.online === false;
  app.dataset.ws = state.wsState;
  app.dataset.presence = offline ? 'offline' : state.online === true ? 'online' : 'unknown';
  app.dataset.loaded = String(state.viewLoaded);

  let pillState = 'connecting';
  let pillLabel = '连接中';
  if (state.locked) { pillState = 'revoked'; pillLabel = '链接已失效'; }
  else if (state.wsState === 'open' && !state.awaitingSync) {
    if (state.online === true) { pillState = 'live'; pillLabel = '实时'; }
    else if (state.online === false) { pillState = 'offline'; pillLabel = 'DSH 离线'; }
  } else if (state.wsState === 'reconnecting') { pillState = 'reconnecting'; pillLabel = '重连中'; }
  else if (state.wsState === 'open' && state.awaitingSync && (state.hadDisconnect || state.viewLoaded)) { pillState = 'reconnecting'; pillLabel = '同步中'; }
  else if (state.viewLoaded) { pillState = 'connecting'; pillLabel = '本地缓存'; }
  pill.dataset.state = pillState;
  pill.setAttribute('aria-label', `会话状态：${pillLabel}`);
  statusText.textContent = pillLabel;

  const disconnecting = !state.locked && state.wsState !== 'open' && (state.everOpened || state.reconnectAttempt > 0);
  const syncing = !state.locked && state.wsState === 'open' && state.awaitingSync && (state.hadDisconnect || state.viewLoaded);
  if (syncing) {
    strip.hidden = false;
    strip.className = 'connection-strip is-syncing';
    strip.innerHTML = `${icon('checkCircle', 15)}<span><strong>连接已恢复</strong>，正在同步会话…</span>`;
  } else if (disconnecting) {
    strip.hidden = false;
    strip.className = 'connection-strip';
    const attempt = state.reconnectAttempt > 1 ? `（第 ${state.reconnectAttempt} 次尝试）` : '';
    strip.innerHTML = `<span class="spinner spinner-sm" aria-hidden="true"></span><span><strong>连接中断，正在重连…</strong>${attempt}</span>`;
  } else {
    if (!strip.hidden || strip.firstElementChild) {
      strip.hidden = true;
      strip.replaceChildren();
      strip._lastHtml = '';
    }
  }
  banner.hidden = !offline;

  renderThreadState();
  renderTodoDock();
  renderBlockerUi();
  renderQueueDock();
  syncComposerControls();
  syncComposerNotice();
  renderAttachments();
  renderStatsFooter();
}

/* --------------------------------------------------------------------------
   WebSocket lifecycle, streaming & reconnect
   -------------------------------------------------------------------------- */

function wsSend(payload) {
  const ws = state.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try { ws.send(JSON.stringify(payload)); return true; } catch { return false; }
}

function stopHeartbeat() {
  if (state.heartbeatTimer) { window.clearInterval(state.heartbeatTimer); state.heartbeatTimer = null; }
}

function startHeartbeat() {
  stopHeartbeat();
  state.lastServerAt = Date.now();
  state.heartbeatTimer = window.setInterval(() => {
    if (!mounted) return;
    const ws = state.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - state.lastServerAt > 30000) {
      try { ws.close(); } catch { /* no-op */ }
      return;
    }
    if (!wsSend({ type: 'ping' })) {
      try { ws.close(); } catch { /* no-op */ }
    }
  }, 10000);
}

const REQUEST_TIMEOUT_MS = 15000;
const MAX_REQUEST_RETRIES = 2;
let requestWatchdogTimer = null;

/**
 * Keep an action alive across a transport swap (iOS can silently strand the
 * previous socket while its readyState still reads OPEN). The same requestId
 * and payload are replayed when the next connection is welcomed; the relay's
 * browserAction cache and DSH prompt requestId make that idempotent.
 */
function registerPendingRequest(requestId, entry, payload) {
  state.pendingRequests.set(requestId, { ...entry, payload, sentAt: Date.now(), retries: 0 });
  ensureRequestWatchdog();
}

function ensureRequestWatchdog() {
  if (requestWatchdogTimer) return;
  requestWatchdogTimer = window.setInterval(() => {
    if (!mounted) {
      window.clearInterval(requestWatchdogTimer);
      requestWatchdogTimer = null;
      return;
    }
    if (state.pendingRequests.size === 0) {
      window.clearInterval(requestWatchdogTimer);
      requestWatchdogTimer = null;
      return;
    }
    const now = Date.now();
    let reconnect = false;
    for (const [requestId, request] of [...state.pendingRequests.entries()]) {
      if (!Number.isFinite(request.sentAt) || now - request.sentAt < REQUEST_TIMEOUT_MS) continue;
      if (!request.payload || (request.retries || 0) >= MAX_REQUEST_RETRIES || state.locked) {
        failPendingRequest(requestId, request.kind === 'send'
          ? '发送确认超时，消息可能已经送达。请刷新页面确认，再决定是否重试。'
          : '操作确认超时，请检查网络后重试。');
        continue;
      }
      request.retries = (request.retries || 0) + 1;
      request.sentAt = now;
      reconnect = true;
    }
    if (reconnect && !state.locked) openSocket();
  }, 1000);
}

function replayPendingRequests() {
  if (state.locked || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  const now = Date.now();
  for (const request of state.pendingRequests.values()) {
    if (!request.payload) continue;
    if (wsSend(request.payload)) request.sentAt = now;
  }
}

function failPendingRequest(requestId, message) {
  const request = state.pendingRequests.get(requestId);
  if (!request) return;
  state.pendingRequests.delete(requestId);
  const waiter = state.answerWaiters.get(requestId);
  if (waiter) {
    state.answerWaiters.delete(requestId);
    waiter.reject(new Error(message));
  }
  if (request.kind === 'answer') {
    const ui = state.pendingUi[request.pendingId];
    if (ui) {
      ui.submitting = false;
      ui.choice = '';
      ui.error = message;
    }
  } else if (request.kind === 'send') {
    failOptimisticSend(requestId, message);
  } else if (request.kind === 'history') {
    state.historyLoading = false;
    state.historyError = message;
  } else if (request.kind === 'queue-steer') {
    state.queueBusyId = '';
  } else if (request.kind === 'permission') {
    state.permissionBusy = false;
  }
  renderMessagesDom();
  renderBlockerUi();
  renderQueueDock();
  renderHistoryBar();
  renderAttachments();
  syncComposerControls();
  syncComposerNotice();
  if (state.pendingRequests.size === 0 && requestWatchdogTimer) {
    window.clearInterval(requestWatchdogTimer);
    requestWatchdogTimer = null;
  }
}

async function checkLinkStatus() {
  try {
    const res = await fetch(`${API_BASE}/meta`, { method: 'GET', headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 404) return { invalid: true, notFound: true };
    if (res.status === 410) return { invalid: true, notFound: false };
    return { invalid: false };
  } catch { return { invalid: false }; }
}

function scheduleReconnect() {
  if (!mounted || state.locked || state.ws) return;
  if (state.reconnectTimer) return;
  state.reconnectAttempt += 1;
  const attempt = state.reconnectAttempt;
  const delay = Math.min(15000, 800 * (2 ** Math.min(attempt - 1, 4))) + Math.round(Math.random() * 250);
  state.reconnectTimer = window.setTimeout(() => {
    state.reconnectTimer = null;
    if (mounted && !state.locked && !state.ws) openSocket();
  }, delay);
  updateConnectivityUI();
}

function openSocket() {
  if (!mounted || state.locked) return;
  if (state.reconnectTimer) { window.clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
  const previous = state.ws;
  if (previous) {
    previous.onopen = null; previous.onmessage = null; previous.onerror = null; previous.onclose = null;
    try { previous.close(); } catch { /* no-op */ }
    state.ws = null;
  }
  state.wsState = state.everOpened ? 'reconnecting' : 'connecting';
  state.awaitingSync = true;
  updateConnectivityUI();
  let ws;
  try {
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${scheme}//${location.host}${API_BASE}/ws`);
  } catch {
    state.wsState = 'reconnecting';
    scheduleReconnect();
    return;
  }
  state.ws = ws;
  ws.onopen = () => {
    if (state.ws !== ws) return;
    const wasReconnect = state.everOpened || state.reconnectAttempt > 0;
    state.everOpened = true;
    state.wsState = 'open';
    state.awaitingSync = true;
    state.hadDisconnect = wasReconnect;
    state.lastServerAt = Date.now();
    startHeartbeat();
    updateConnectivityUI();
  };
  ws.onmessage = (event) => {
    if (state.ws !== ws) return;
    state.lastServerAt = Date.now();
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (isObj(message)) handleSocketMessage(message);
  };
  ws.onerror = () => { /* onclose drives recovery */ };
  ws.onclose = () => {
    if (state.ws !== ws) return;
    state.ws = null;
    stopHeartbeat();
    handleSocketClosed();
  };
}

function handleSocketClosed() {
  if (!mounted || state.locked) return;
  state.wsState = 'reconnecting';
  state.awaitingSync = true;
  if (state.everOpened) state.hadDisconnect = true;
  state.streaming = null;
  if (state.displayMode === 'compact') renderMessagesDom();
  renderStreaming();
  updateConnectivityUI();
  checkLinkStatus().then((result) => {
    if (!mounted || state.locked) return;
    if (result.invalid) {
      lockSession(result.notFound ? 'invalid' : 'revoked', 'link_unavailable');
      return;
    }
    scheduleReconnect();
  });
}

function failPendingRequests(message) {
  const requests = [...state.pendingRequests.values()];
  state.pendingRequests.clear();
  for (const [requestId, waiter] of state.answerWaiters) {
    state.answerWaiters.delete(requestId);
    waiter.reject(new Error(message));
  }
  for (const req of requests) {
    if (req.kind === 'answer') {
      const ui = state.pendingUi[req.pendingId];
      if (ui) {
        ui.submitting = false;
        ui.choice = '';
        ui.error = message;
      }
    } else if (req.kind === 'send') {
      state.sending = false;
      if (!state.locked) state.composerError = message;
      const echo = findOptimisticEcho(req.requestId);
      if (echo) discardOptimisticEcho(echo);
    } else if (req.kind === 'history') {
      state.historyLoading = false;
      state.historyError = message;
    } else if (req.kind === 'queue-steer') {
      state.queueBusyId = '';
    } else if (req.kind === 'permission') {
      state.permissionBusy = false;
    }
  }
  state.optimistic = [];
  renderMessagesDom();
  renderBlockerUi();
  renderQueueDock();
  renderHistoryBar();
  renderAttachments();
  syncComposerControls();
  syncComposerNotice();
}

function handleSocketMessage(message) {
  if (state.locked) return;
  switch (message.type) {
    case 'welcome': handleWelcome(message); break;
    case 'settings': handleSettingsMessage(message); break;
    case 'presence': handlePresence(message); break;
    case 'view': handleView(message.view); break;
    case 'streaming': handleStreaming(message.streaming); break;
    case 'history': handleHistory(message); break;
    case 'action_result': handleActionResult(message); break;
    case 'error': handleServerError(message); break;
    case 'revoked': lockSession('revoked', String(message.reason || '')); break;
    case 'pong': break;
    default: break;
  }
}

function handleWelcome(message) {
  state.welcome = message;
  let titleChanged = false;
  if (typeof message.title === 'string' && message.title.trim() !== '') {
    if (message.title !== state.title) { state.title = message.title; titleChanged = true; }
  }
  if (typeof message.sessionId === 'string' && message.sessionId) state.sessionId = message.sessionId;
  if (typeof message.instanceId === 'string' && message.instanceId) state.instanceId = message.instanceId;
  if (typeof message.instanceLabel === 'string') state.instanceLabel = message.instanceLabel;
  if (message.generation !== undefined && message.generation !== null) state.generation = message.generation;
  if (DISPLAY_MODES.includes(message.displayMode)) applyDisplayMode(message.displayMode);
  if (typeof message.online === 'boolean') {
    state.online = message.online;
    if (message.online === false) {
      state.awaitingSync = false;
      state.reconnectAttempt = 0;
    }
  }
  if (titleChanged) updateHeader();
  if (typeof message.online === 'boolean' && message.online === false) {
    state.streaming = null;
    if (state.displayMode === 'compact') renderMessagesDom();
    renderStreaming();
  }
  updateConnectivityUI();
  replayPendingRequests();
  announceSessionInfo();
}

function handlePresence(message) {
  const online = Boolean(message.online);
  state.online = online;
  if (online) {
    state.awaitingSync = true;
  } else {
    state.awaitingSync = false;
    state.reconnectAttempt = 0;
    state.streaming = null;
    if (state.displayMode === 'compact') renderMessagesDom();
    renderStreaming();
  }
  updateConnectivityUI();
}

function handleStreaming(streaming) {
  if (state.locked) return;
  const scroller = $('#threadScroll');
  const stick = scroller ? (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 140) : true;
  const prevTop = scroller ? scroller.scrollTop : 0;
  if (isObj(streaming) && (typeof streaming.text === 'string' || typeof streaming.reasoning === 'string') && state.online !== false) {
    state.streaming = {
      attemptId: streaming.attemptId !== undefined && streaming.attemptId !== null ? String(streaming.attemptId) : (state.streaming?.attemptId || ''),
      text: typeof streaming.text === 'string' ? streaming.text : '',
      reasoning: typeof streaming.reasoning === 'string' ? streaming.reasoning : '',
    };
  } else {
    state.streaming = null;
  }
  if (state.displayMode === 'compact') renderMessagesDom();
  renderStreaming();
  if (stick) scrollToBottom(false);
  else if (scroller) { scroller.scrollTop = prevTop; updateScrollButton(); }
}

function handleView(view, { local = false } = {}) {
  if (!isObj(view) || state.locked) return;
  const scroller = $('#threadScroll');
  const wasLoaded = state.viewLoaded;
  const wasNear = scroller ? (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 140) : true;
  const prevTop = scroller ? scroller.scrollTop : 0;
  const force = state.forceScrollOnNextView || !wasLoaded;
  state.forceScrollOnNextView = false;

  const beforeIds = new Set(state.messagesMap.keys());
  const incoming = [];
  for (const raw of asArray(view.messages)) {
    const message = normalizeMessage(raw);
    if (message) incoming.push(message);
  }
  let newAssistant = false;
  let hasNewVisible = false;
  for (const message of incoming) {
    if (!beforeIds.has(message.id) && message.role !== 'context') {
      hasNewVisible = true;
      if (message.role === 'assistant') newAssistant = true;
    }
  }
  for (const message of incoming) state.messagesMap.set(message.id, message);
  const matchedEchoIds = reconcileOptimisticEchoes();
  if (hasNewVisible && matchedEchoIds.size > 0) {
    hasNewVisible = incoming.some((message) => !beforeIds.has(message.id) && message.role !== 'context' && !matchedEchoIds.has(message.id));
  }

  if (typeof view.title === 'string' && view.title.trim() !== '') state.title = view.title;
  if (typeof view.sessionId === 'string' && view.sessionId) state.sessionId = view.sessionId;
  if (typeof view.running === 'boolean') state.running = view.running;
  if (typeof view.hasMore === 'boolean') state.hasMore = view.hasMore;
  state.queue = normalizeQueue(view.queue);
  state.todos = normalizeTodos(view.todos);
  state.stats = isObj(view.stats) ? view.stats : null;
  if (isObj(view.permission)) {
    const permission = normalizePermission(view.permission);
    if (permission) state.permission = permission;
  }
  if (!state.running) state.sendMode = 'queue';
  if (state.queueBusyId && !state.queue.some((item) => item.id === state.queueBusyId)) state.queueBusyId = '';

  const viewStreaming = typeof view.streamingText === 'string' ? view.streamingText : '';
  const viewStreamingReasoning = typeof view.streamingReasoningText === 'string' ? view.streamingReasoningText : '';
  if (state.running === false || newAssistant) state.streaming = null;
  else if (viewStreaming !== '' || viewStreamingReasoning !== '') {
    state.streaming = { attemptId: state.streaming?.attemptId || 'view', text: viewStreaming, reasoning: viewStreamingReasoning };
  }

  if (state.historyCursor === null || state.historyCursor === undefined) {
    const oldest = Number(view.oldestSeq);
    if (Number.isFinite(oldest) && oldest > 0) state.historyCursor = oldest;
    else {
      const first = getCombinedMessages().find((message) => Number.isFinite(message.seq) && message.seq > 0);
      if (first) state.historyCursor = first.seq;
    }
  }

  state.viewLoaded = true;
  if (view.cached !== true) state.awaitingSync = false;
  state.hadDisconnect = false;
  state.reconnectAttempt = 0;
  updateHeader();
  setPending(asArray(view.pending));
  renderMessagesDom();
  renderStreaming();
  renderHistoryBar();
  updateConnectivityUI();
  if (force || wasNear) {
    state.unseen = false;
    scrollToBottom(false);
  } else {
    if (scroller) scroller.scrollTop = prevTop;
    if (hasNewVisible) state.unseen = true;
    updateScrollButton();
  }
  if (!local) scheduleLocalCacheWrite();
}

function loadOlderMessages() {
  if (state.historyLoading || state.locked) return;
  if (state.wsState !== 'open' || !state.viewLoaded) {
    showToast('连接尚未就绪，请稍候再试。', 'info');
    return;
  }
  if (!state.hasMore || state.messagesMap.size >= MAX_DISPLAY_MESSAGES) return;
  let beforeSeq = Number(state.historyCursor);
  if (!Number.isFinite(beforeSeq) || beforeSeq <= 0) {
    const first = getCombinedMessages().find((message) => Number.isFinite(message.seq) && message.seq > 0);
    beforeSeq = first ? first.seq : undefined;
  }
  const requestId = makeRequestId('history');
  const payload = { type: 'history.more', requestId };
  if (Number.isFinite(beforeSeq)) payload.beforeSeq = beforeSeq;
  if (!wsSend(payload)) {
    showToast('连接已断开，无法加载更早消息。', 'error');
    return;
  }
  state.historyLoading = true;
  state.historyError = '';
  registerPendingRequest(requestId, { kind: 'history', requestId, beforeSeq }, payload);
  renderHistoryBar();
}

function handleHistory(message) {
  if (state.locked) return;
  const request = state.pendingRequests.get(message.requestId);
  state.pendingRequests.delete(message.requestId);
  const requestedBefore = request?.beforeSeq;
  state.historyLoading = false;
  state.historyError = '';
  const scroller = $('#threadScroll');
  const prevHeight = scroller ? scroller.scrollHeight : 0;
  const prevTop = scroller ? scroller.scrollTop : 0;
  const hadFocus = document.activeElement instanceof HTMLElement && document.activeElement.id === 'loadOlderBtn';
  const page = asArray(message.messages);
  let added = 0;
  for (const raw of page) {
    const item = normalizeMessage(raw);
    if (item && !state.messagesMap.has(item.id)) {
      state.messagesMap.set(item.id, item);
      added += 1;
    }
  }
  const combined = getCombinedMessages();
  let candidate = Number(message.oldestSeq);
  if (!Number.isFinite(candidate) || candidate <= 0) {
    const oldest = combined.find((item) => Number.isFinite(item.seq) && item.seq > 0);
    candidate = oldest ? oldest.seq : null;
  }
  let hasMore = Boolean(message.hasMore) && page.length > 0;
  if (Number.isFinite(requestedBefore) && candidate !== null && candidate >= requestedBefore) hasMore = false;
  if (added === 0 && page.length === 0) hasMore = false;
  state.hasMore = hasMore;
  if (hasMore && candidate !== null) state.historyCursor = candidate;

  renderMessagesDom();
  renderStreaming();
  renderHistoryBar();
  if (scroller) {
    const growth = Math.max(0, scroller.scrollHeight - prevHeight);
    scroller.scrollTop = prevTop + growth;
  }
  updateScrollButton();
  scheduleLocalCacheWrite();
  window.requestAnimationFrame(() => {
    if (hadFocus) {
      const button = $('#loadOlderBtn');
      if (button && !button.disabled) button.focus({ preventScroll: true });
      else $('#threadScroll')?.focus({ preventScroll: true });
    }
  });
}

function echoFingerprint(blocks) {
  const parts = [];
  for (const block of asArray(blocks)) {
    if (!isObj(block)) continue;
    if (block.type === 'text') parts.push(['text', String(block.text ?? '')]);
    else if (block.type === 'image' || block.type === 'file') parts.push([block.type]);
  }
  return JSON.stringify(parts);
}

function highestAuthoritativeSeq() {
  let highest = 0;
  for (const message of state.messagesMap.values()) {
    if (Number.isFinite(message.seq) && message.seq > highest) highest = message.seq;
  }
  return highest;
}

function nextOptimisticSeq() {
  let highest = highestAuthoritativeSeq();
  for (const echo of state.optimistic) {
    if (Number.isFinite(echo.seq) && echo.seq > highest) highest = echo.seq;
  }
  return highest + 0.5;
}

function createOptimisticEcho(requestId, text, attachments) {
  const blocks = [];
  if (text.trim() !== '') blocks.push({ type: 'text', text });
  for (const att of attachments) {
    if (att.kind === 'image' && att.previewUrl) {
      blocks.push({
        type: 'image',
        attachment: {
          attachmentId: '', name: att.name, mediaType: (att.file && att.file.type) || 'image/*',
          bytes: att.size, previewUrl: att.previewUrl, local: true,
        },
      });
    } else {
      blocks.push({ type: 'file', attachment: { attachmentId: '', name: att.name, bytes: att.size, local: true } });
    }
  }
  return {
    id: `local-${requestId}`, requestId, role: 'user', local: true, delivery: 'sending',
    time: Date.now(), seq: nextOptimisticSeq(), baselineSeq: highestAuthoritativeSeq(),
    blocks, text, attachments: attachments.slice(),
  };
}

function findOptimisticEcho(requestId) {
  return state.optimistic.find((echo) => echo.requestId === requestId) || null;
}

function discardOptimisticEcho(echo) {
  state.optimistic = state.optimistic.filter((entry) => entry !== echo);
}

function transferEchoPreviews(echo, message) {
  const echoImages = echo.blocks.filter((block) => block.type === 'image' && block.attachment?.previewUrl);
  if (!echoImages.length) return;
  const realImages = asArray(message.blocks).filter((block) => block.type === 'image' && block.attachment?.attachmentId);
  const used = new Set();
  for (const image of echoImages) {
    let target = realImages.find((block) => !used.has(block) && String(block.attachment.name ?? '') === String(image.attachment.name ?? ''));
    if (!target) target = realImages.find((block) => !used.has(block));
    if (!target) continue;
    used.add(target);
    state.imagePreviewByAttachmentId.set(String(target.attachment.attachmentId), image.attachment.previewUrl);
  }
}

function restoreDraftFromEcho(echo) {
  state.sending = false;
  state.composerText = echo.text;
  const textarea = $('#messageInput');
  if (textarea) textarea.value = echo.text;
  state.attachments = echo.attachments.slice();
  state.sendMode = 'queue';
  renderAttachments();
  syncComposerControls();
  syncComposerNotice();
  window.requestAnimationFrame(() => { autosizeComposer(); });
}

function failOptimisticSend(requestId, message) {
  const echo = findOptimisticEcho(requestId);
  state.sending = false;
  state.composerError = message;
  if (echo) {
    discardOptimisticEcho(echo);
    restoreDraftFromEcho(echo);
    renderMessagesDom();
  } else {
    syncComposerControls();
    syncComposerNotice();
  }
}

/**
 * Retire a local echo once the authoritative view contains its user message.
 * The matched row skips its entrance animation so the preview swaps to the
 * authoritative copy without a second pop; local image URLs stay on screen
 * until the server image has decoded.
 */
function reconcileOptimisticEchoes() {
  const matchedIds = new Set();
  if (!state.optimistic.length) return matchedIds;
  const messages = [...state.messagesMap.values()].sort(compareMessages);
  let accepted = false;
  for (const echo of [...state.optimistic]) {
    const fingerprint = echoFingerprint(echo.blocks);
    const match = messages.find((message) => message.role === 'user'
      && !state.echoMatchedMessageIds.has(message.id)
      && message.seq > echo.baselineSeq
      && echoFingerprint(message.blocks) === fingerprint);
    if (!match) continue;
    state.echoMatchedMessageIds.add(match.id);
    state.suppressEnterIds.add(match.id);
    matchedIds.add(match.id);
    transferEchoPreviews(echo, match);
    discardOptimisticEcho(echo);
    if (state.pendingRequests.delete(echo.requestId) && state.sending) accepted = true;
  }
  if (accepted) {
    state.sending = false;
    state.sendMode = 'queue';
    state.composerError = '';
    state.forceScrollOnNextView = true;
  }
  if (state.pendingRequests.size === 0 && requestWatchdogTimer) {
    window.clearInterval(requestWatchdogTimer);
    requestWatchdogTimer = null;
  }
  return matchedIds;
}

function handleActionResult(message) {
  const request = state.pendingRequests.get(message.requestId);
  if (!request) return;
  state.pendingRequests.delete(message.requestId);
  const ok = Boolean(message.ok);
  if (request.kind === 'answer') {
    const ui = state.pendingUi[request.pendingId];
    const stillPending = state.pending.some((pending) => String(pending.id) === String(request.pendingId));
    if (ok) {
      if (ui) {
        ui.submitting = false;
        ui.submitted = true;
        ui.error = '';
      }
      if (stillPending) renderBlockerUi();
      const waiter = state.answerWaiters.get(message.requestId);
      if (waiter) {
        state.answerWaiters.delete(message.requestId);
        waiter.resolve(request.outcome);
      }
    } else {
      const reason = localizeError(message.error, '提交失败，请稍后重试。');
      if (ui) {
        ui.submitting = false;
        ui.submitted = false;
        if (request.answerKind === 'approval') ui.choice = '';
        ui.error = reason;
      }
      if (stillPending) renderBlockerUi();
      showToast(`提交失败：${reason}`, 'error');
      const waiter = state.answerWaiters.get(message.requestId);
      if (waiter) {
        state.answerWaiters.delete(message.requestId);
        waiter.reject(Object.assign(new Error(reason), { code: message.error?.code }));
      }
    }
    syncComposerControls();
    syncComposerNotice();
    return;
  }
  if (request.kind === 'send') {
    if (ok) {
      const echo = findOptimisticEcho(request.requestId);
      if (echo) echo.delivery = 'accepted';
      state.sending = false;
      state.sendMode = 'queue';
      state.composerError = '';
      state.forceScrollOnNextView = true;
      renderMessagesDom();
      syncComposerControls();
      syncComposerNotice();
      window.requestAnimationFrame(() => { autosizeComposer(); });
    } else {
      const reason = localizeError(message.error, '请稍后重试。');
      failOptimisticSend(request.requestId, `消息发送失败：${reason}`);
      // A server rejection leaves the draft in the composer; make its
      // attachments re-upload so a later retry cannot reuse a staged upload
      // that expired or was already consumed.
      for (const att of state.attachments) {
        if (att.status === 'ready') { att.status = 'pending'; att.progress = 0; att.uploadId = null; }
      }
      renderAttachments();
      syncComposerControls();
      syncComposerNotice();
      showToast('消息发送失败，草稿与附件已保留。', 'error');
    }
    return;
  }
  if (request.kind === 'queue-steer') {
    if (!ok) {
      state.queueBusyId = '';
      const reason = localizeError(message.error, '请稍后重试。');
      showToast(`强制插队失败：${reason}`, 'error');
      renderMessagesDom();
      renderQueueDock();
    }
    return;
  }
  if (request.kind === 'permission') {
    state.permissionBusy = false;
    if (ok) {
      const result = isObj(message.result) ? message.result : {};
      const permission = isObj(result.permission) ? normalizePermission(result.permission) : null;
      if (permission) state.permission = permission;
      else if (state.permission && typeof result.currentValue === 'string') state.permission.current = result.currentValue;
      syncComposerControls();
      const current = state.permission?.options.find((option) => option.value === state.permission.current)?.name
        || state.permission?.current
        || '';
      if (current) showToast(`审查模式已切换为「${current}」`);
    } else {
      renderPermissionControl();
      syncComposerControls();
      showToast(`切换审查模式失败：${localizeError(message.error, '请稍后重试。')}`, 'error');
    }
    return;
  }
  if (request.kind === 'history') {
    state.historyLoading = false;
    if (!ok) {
      state.historyError = `加载更早消息失败：${localizeError(message.error, '请稍后重试。')}`;
      showToast(state.historyError, 'error');
    }
    renderHistoryBar();
  }
}

function handleServerError(message) {
  const code = String(message.code || '');
  const reason = localizeError({ code, message: message.message }, '会话服务返回了错误，请稍后重试。');
  if (code === 'revoked') { lockSession('revoked', ''); return; }
  if (code === 'history_error' || state.historyLoading) {
    state.historyLoading = false;
    state.historyError = reason;
    renderHistoryBar();
  }
  showToast(reason, 'error');
}

function lockSession(kind, reason = '') {
  if (state.locked) return;
  const lockKind = kind === 'invalid' ? 'invalid' : 'revoked';
  state.locked = { kind: lockKind, reason: String(reason || '') };
  state.wsState = 'revoked';
  state.awaitingSync = false;
  removeSessionCache(state.token);
  if (localCacheTimer) { window.clearTimeout(localCacheTimer); localCacheTimer = 0; }
  state.sending = false;
  state.streaming = null;
  stopHeartbeat();
  if (state.reconnectTimer) { window.clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
  const ws = state.ws;
  state.ws = null;
  if (ws) {
    ws.onopen = null; ws.onmessage = null; ws.onerror = null; ws.onclose = null;
    try { ws.close(); } catch { /* no-op */ }
  }
  const liveAttachments = [...state.attachments, ...state.optimistic.flatMap((echo) => echo.attachments)];
  for (const att of liveAttachments) {
    if (att.status === 'uploading') {
      att.cancelled = true;
      const controller = att.controller;
      att.controller = null;
      try { controller?.abort(); } catch { /* no-op */ }
    }
  }
  failPendingRequests('会话链接已失效，操作已停止。');
  closeBlockerDialog({ restoreFocus: false });
  closeLightbox();
  const reasonMap = {
    link_rotated: '这张会话链接已被重置，旧令牌已作废。请使用重置后的新链接，或等待新的 DSH 通知。',
    link_disabled: '这张会话链接已停用。请返回会话首页选择其他会话，或等待新的通知。',
    instance_revoked: '所属的 DSH 实例已停用，会话入口不再可用。',
    instance_deleted: '所属的 DSH 实例已被删除，会话入口已停用。',
    link_unavailable: '这张会话链接已无法访问，可能已被停用、重置或过期。请等待新的 DSH 通知。',
  };
  let message;
  if (lockKind === 'invalid') message = '这张会话链接无效或已过期。请确认链接是否完整，或等待新的 DSH 通知。';
  else if (reasonMap[state.locked.reason]) message = reasonMap[state.locked.reason];
  else message = '这张会话链接已无法继续使用。请等待新的 DSH 通知，或返回会话首页选择其他会话。';
  const lockMessage = $('#lockMessage');
  if (lockMessage) lockMessage.textContent = message;
  const overlay = $('#lockOverlay');
  if (overlay) overlay.hidden = false;
  syncAppInert();
  renderStreaming();
  updateConnectivityUI();
  window.requestAnimationFrame(() => {
    overlay?.querySelector('.lock-link')?.focus({ preventScroll: true });
  });
}

/* --------------------------------------------------------------------------
   Pending actions (approval / question)
   -------------------------------------------------------------------------- */

function dispatchApproval(pid, outcome) {
  if (state.locked) return Promise.reject(new Error('会话当前已锁定'));
  const pending = findPending(pid);
  const ui = state.pendingUi[pid];
  if (!pending || pending.kind !== 'approval' || !ui) return Promise.reject(new Error('这条审批已经处理或不存在'));
  if (outcome !== 'allowed-once' && outcome !== 'rejected') return Promise.reject(new Error('审批结果无效'));
  if (ui.submitting || ui.submitted) return Promise.reject(new Error('这条审批正在提交或已经处理'));
  if (!canInteract()) {
    showToast(state.online === false ? 'DSH 当前离线，暂时无法处理请求。' : '连接尚未就绪，请稍候再试。', 'error');
    return Promise.reject(new Error('当前无法提交审批结果'));
  }
  const requestId = makeRequestId('approval');
  ui.submitting = true;
  ui.choice = outcome;
  ui.error = '';
  const message = { type: 'answer', requestId, pendingId: pid, payload: { outcome } };
  registerPendingRequest(requestId, { kind: 'answer', pendingId: pid, answerKind: 'approval', outcome }, message);
  renderBlockerUi();
  const sent = wsSend(message);
  if (!sent) {
    state.pendingRequests.delete(requestId);
    ui.submitting = false;
    ui.choice = '';
    ui.error = '连接已断开，请等待重连后再试。';
    renderBlockerUi();
    syncComposerControls();
    syncComposerNotice();
    return Promise.reject(new Error('连接已断开，请等待重连后再试。'));
  }
  return new Promise((resolve, reject) => {
    state.answerWaiters.set(requestId, { resolve, reject });
  });
}

function sendApproval(pid, outcome) {
  void dispatchApproval(pid, outcome).catch(() => {});
}

function submitQuestion(pid) {
  if (state.locked) return;
  const pending = findPending(pid);
  const ui = state.pendingUi[pid];
  if (!pending || pending.kind !== 'question' || !ui) return;
  if (ui.submitting || ui.submitted) return;
  if (!canInteract()) {
    showToast(state.online === false ? 'DSH 当前离线，暂时无法提交回答。' : '连接尚未就绪，请稍候再试。', 'error');
    return;
  }
  const questions = pendingQuestions(pending);
  const answers = [];
  let missing = false;
  for (const question of questions) {
    const qid = String(question.id);
    if (ui.skipped.has(qid)) {
      answers.push({ id: question.id, selected: [] });
      continue;
    }
    const draft = ui.answers[qid] || { selected: [], custom: '' };
    const selected = (Array.isArray(draft.selected) ? draft.selected : []).filter((item) => typeof item === 'string').slice();
    const custom = String(draft.custom || '').trim();
    if (question.multiSelect) {
      if (!selected.length && !custom) { missing = true; break; }
      const answer = { id: question.id, selected };
      if (custom) answer.custom = custom;
      answers.push(answer);
    } else if (custom) {
      answers.push({ id: question.id, selected: [], custom });
    } else if (selected.length > 0) {
      answers.push({ id: question.id, selected: selected.slice(0, 1) });
    } else {
      missing = true;
      break;
    }
  }
  if (missing) {
    ui.error = '请先回答所有问题，或点击「跳过此题」。';
    renderBlockerUi();
    showToast('还有问题未回答，可以填写回答或跳过。', 'error');
    return;
  }
  const requestId = makeRequestId('question');
  ui.submitting = true;
  ui.error = '';
  const message = { type: 'answer', requestId, pendingId: pid, payload: { answers } };
  registerPendingRequest(requestId, { kind: 'answer', pendingId: pid, answerKind: 'question' }, message);
  renderBlockerUi();
  const sent = wsSend(message);
  if (!sent) {
    state.pendingRequests.delete(requestId);
    ui.submitting = false;
    ui.error = '连接已断开，请等待重连后再试。';
    renderBlockerUi();
    syncComposerControls();
    syncComposerNotice();
  }
}

function toggleSkipQuestion(pid, qid) {
  if (state.locked) return;
  const pending = findPending(pid);
  const ui = state.pendingUi[pid];
  if (!pending || pending.kind !== 'question' || !ui) return;
  if (ui.submitting || ui.submitted) return;
  if (!canInteract()) {
    showToast(state.online === false ? 'DSH 当前离线，暂时无法修改回答。' : '连接尚未就绪，请稍候再试。', 'info');
    return;
  }
  const question = pendingQuestions(pending).find((item) => String(item.id) === String(qid));
  if (!question) return;
  if (ui.skipped.has(qid)) {
    ui.skipped.delete(qid);
  } else {
    ui.skipped.add(qid);
    ui.answers[qid] = { selected: [], custom: '' };
  }
  ui.error = '';
  renderBlockerUi();
  window.requestAnimationFrame(() => {
    const block = findQuestionBlock(pid, qid);
    const button = block?.querySelector('.skip-btn');
    if (button && !button.disabled) button.focus({ preventScroll: true });
  });
}

function updateQuestionBlockState(pid, qid) {
  const pending = findPending(pid);
  const ui = state.pendingUi[pid];
  const block = findQuestionBlock(pid, qid);
  if (!pending || !ui || !block) return;
  const draft = ui.answers[qid];
  if (!draft) return;
  $all('.option-item', block).forEach((label) => {
    const input = label.querySelector('input');
    label.classList.toggle('is-selected', Boolean(input?.checked));
  });
  const card = block.closest('.pending-card');
  if (!card) return;
  const questions = pendingQuestions(pending);
  const progress = countAnswered(ui, questions);
  const progressEl = $('.question-progress', card);
  if (progressEl) {
    progressEl.classList.toggle('is-ready', progress.ready);
    const text = progress.ready ? '已回答全部问题' : `已回答 ${progress.answered} / ${progress.total} 题 · 可跳过不想回答的问题`;
    progressEl.innerHTML = `${icon(progress.ready ? 'checkCircle' : 'info', 14)}<span>${esc(text)}</span>`;
  }
  const submit = $('.submit-answer-btn', card);
  if (submit) submit.disabled = !canInteract() || ui.submitting || ui.submitted || !progress.ready;
  ui.error = '';
  const errorEl = $('[data-pending-error]', card);
  if (errorEl) errorEl.innerHTML = '';
}

function handleQuestionOptionChange(input) {
  const pid = input.dataset.pendingId || '';
  const qid = input.dataset.questionId || '';
  const pending = findPending(pid);
  const ui = state.pendingUi[pid];
  if (!pending || pending.kind !== 'question' || !ui || ui.submitting || ui.submitted) return;
  const question = pendingQuestions(pending).find((item) => String(item.id) === qid);
  if (!question) return;
  const draft = ui.answers[qid];
  if (!draft) return;
  const value = input.value;
  if (question.multiSelect) {
    const next = new Set(draft.selected);
    if (input.checked) next.add(value); else next.delete(value);
    draft.selected = normalizeOptions(question).map((option) => option.label).filter((label) => next.has(label));
  } else if (input.checked) {
    draft.selected = [value];
    if (draft.custom) {
      draft.custom = '';
      const block = findQuestionBlock(pid, qid);
      const customInput = block?.querySelector('[data-custom-input]');
      if (customInput) customInput.value = '';
    }
  } else {
    draft.selected = [];
  }
  updateQuestionBlockState(pid, qid);
}

function handleCustomInput(input) {
  const pid = input.dataset.pendingId || '';
  const qid = input.dataset.questionId || '';
  const pending = findPending(pid);
  const ui = state.pendingUi[pid];
  if (!pending || pending.kind !== 'question' || !ui || ui.submitting || ui.submitted) return;
  const question = pendingQuestions(pending).find((item) => String(item.id) === qid);
  if (!question) return;
  const draft = ui.answers[qid];
  if (!draft) return;
  draft.custom = input.value;
  if (!question.multiSelect && input.value.trim() !== '' && draft.selected.length > 0) {
    draft.selected = [];
    const block = findQuestionBlock(pid, qid);
    if (block) $all('[data-question-option]', block).forEach((option) => { if (option.checked) option.checked = false; });
  }
  updateQuestionBlockState(pid, qid);
}

/* --------------------------------------------------------------------------
   Attachments & uploads
   -------------------------------------------------------------------------- */

function canAttachNow() {
  return canInteract() && state.pending.length === 0 && !state.sending;
}

function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  let added = 0;
  let truncated = false;
  const fresh = [];
  for (const file of files) {
    if (state.attachments.length >= MAX_ATTACHMENTS) { truncated = true; break; }
    if (!file || typeof file.size !== 'number') continue;
    if (file.size > MAX_FILE_BYTES) {
      showToast(`「${file.name || '文件'}」超过 128 MB 上限，未添加。`, 'error');
      continue;
    }
    const kind = IMAGE_TYPES.includes(file.type) ? 'image' : 'file';
    let previewUrl = '';
    if (kind === 'image') {
      try { previewUrl = URL.createObjectURL(file); } catch { previewUrl = ''; }
    }
    state.attachmentSeq += 1;
    const att = {
      key: `att-${state.attachmentSeq}`,
      file,
      name: String(file.name || `附件-${state.attachmentSeq}`),
      size: file.size,
      kind,
      previewUrl,
      status: 'pending',
      progress: 0,
      uploadId: null,
      error: '',
      controller: null,
      cancelled: false,
      uploadPromise: null,
    };
    state.attachments.push(att);
    fresh.push(att);
    added += 1;
  }
  if (truncated) showToast(`最多可添加 ${MAX_ATTACHMENTS} 个附件，其余文件已忽略。`, 'error');
  if (added > 0) {
    if (state.composerError) state.composerError = '';
    renderAttachments();
    syncComposerControls();
    syncComposerNotice();
    // Upload as soon as the picker returns; sending later only waits for this
    // same promise rather than starting a second upload.
    for (const att of fresh) void startAttachmentUpload(att);
  }
}

function removeAttachmentFromState(key) {
  const index = state.attachments.findIndex((item) => item.key === key);
  if (index < 0) return null;
  const [att] = state.attachments.splice(index, 1);
  revokePreview(att);
  return att;
}

function cancelUploadOnServer(uploadId) {
  if (!uploadId) return;
  try {
    fetch(`${API_BASE}/uploads/${encodeURIComponent(String(uploadId))}/cancel`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
    }).catch(() => {});
  } catch { /* no-op */ }
}

function removeAttachment(key) {
  if (state.locked) return;
  const att = state.attachments.find((item) => item.key === key);
  if (!att) return;
  if (att.status === 'uploading') {
    att.cancelled = true;
    const controller = att.controller;
    att.controller = null;
    try { controller?.abort(); } catch { /* no-op */ }
    const uploadId = att.uploadId;
    att.uploadId = null;
    removeAttachmentFromState(key);
    if (uploadId) cancelUploadOnServer(uploadId);
    state.composerError = '已取消上传，消息尚未发送。';
    renderAttachments();
    syncComposerControls();
    syncComposerNotice();
    showToast('已取消上传并移除附件', 'info', { duration: 2600 });
    return;
  }
  if (state.sending) {
    showToast('消息正在发送，暂时不能移除该附件。', 'info');
    return;
  }
  const uploadId = att.uploadId;
  removeAttachmentFromState(key);
  if (uploadId) cancelUploadOnServer(uploadId);
  if (state.composerError) state.composerError = '';
  renderAttachments();
  syncComposerControls();
  syncComposerNotice();
}

async function fetchJson(url, options = {}) {
  let res;
  try {
    res = await fetch(url, { ...options, credentials: 'same-origin', cache: 'no-store' });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new Error('网络连接异常，请检查网络后重试。');
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const code = data && typeof data.code === 'string' ? data.code : '';
    const msg = localizeError({ code, message: data?.message || `请求失败（HTTP ${res.status}）` }, `请求失败（HTTP ${res.status}）`);
    const error = new Error(msg);
    error.status = res.status;
    error.code = code;
    throw error;
  }
  if (data === null || typeof data !== 'object') throw new Error('服务器返回了无法识别的响应。');
  return data;
}

async function uploadAttachment(att) {
  if (att.cancelled) return false;
  att.status = 'uploading';
  att.progress = 0;
  att.error = '';
  att.uploadId = null;
  const controller = new AbortController();
  att.controller = controller;
  renderAttachments();
  syncComposerControls();
  let uploadId = '';
  try {
    const init = await fetchJson(`${API_BASE}/uploads/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ name: att.name, size: att.size, kind: att.kind, mediaType: att.file.type || 'application/octet-stream' }),
      signal: controller.signal,
    });
    uploadId = String(init?.id ?? init?.uploadId ?? '');
    if (!uploadId) throw new Error('上传初始化失败：服务器未返回上传 ID。');
    att.uploadId = uploadId;
    if (att.cancelled) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const chunkSize = clamp(Math.round(num(init?.chunkSize, 256 * 1024)), 1024, 1024 * 1024);
    const total = att.size;
    let offset = 0;
    while (offset < total) {
      if (att.cancelled) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const end = Math.min(total, offset + chunkSize);
      const chunk = att.file.slice(offset, end);
      const res = await fetchJson(`${API_BASE}/uploads/${encodeURIComponent(uploadId)}?offset=${offset}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: chunk,
        signal: controller.signal,
      });
      const received = Number(res?.received);
      if (Number.isFinite(received) && received > offset && received <= total) offset = received;
      else offset = end;
      att.progress = total > 0 ? Math.min(99, Math.max(0, Math.round((offset / total) * 100))) : 99;
      renderAttachments();
    }
    att.progress = 99;
    renderAttachments();
    await fetchJson(`${API_BASE}/uploads/${encodeURIComponent(uploadId)}/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: '{}',
      signal: controller.signal,
    });
    if (att.cancelled) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    att.status = 'ready';
    att.progress = 100;
    att.uploadId = uploadId;
    att.error = '';
    att.controller = null;
    renderAttachments();
    return true;
  } catch (error) {
    if (att.controller === controller) att.controller = null;
    if (error?.name === 'AbortError' || att.cancelled) {
      att.cancelled = true;
      if (uploadId) cancelUploadOnServer(uploadId);
      return false;
    }
    if (error?.status === 410 || error?.code === 'revoked') {
      att.status = 'error';
      att.error = '会话链接已失效。';
      att.progress = 0;
      renderAttachments();
      lockSession('revoked', 'link_disabled');
      return false;
    }
    att.status = 'error';
    att.error = errorText(error, '上传失败，请重试。');
    att.progress = 0;
    att.controller = null;
    renderAttachments();
    return false;
  }
}

function startAttachmentUpload(att) {
  if (att.status === 'ready' && att.uploadId) return Promise.resolve(true);
  if (att.uploadPromise) return att.uploadPromise;
  const promise = uploadAttachment(att);
  att.uploadPromise = promise;
  promise.finally(() => {
    if (att.uploadPromise === promise) att.uploadPromise = null;
  }).catch(() => {});
  return promise;
}

function requestPermissionChange(preset) {
  const permission = state.permission;
  const value = String(preset || '');
  if (!permission || !permission.options.some((option) => option.value === value)) {
    renderPermissionControl();
    return;
  }
  if (value === permission.current || state.permissionBusy) return;
  if (!canInteract()) {
    showToast('连接尚未就绪，暂时无法切换审查模式。', 'info');
    renderPermissionControl();
    return;
  }
  const requestId = makeRequestId('permission');
  const message = { type: 'permission', requestId, preset: value };
  state.permissionBusy = true;
  registerPendingRequest(requestId, { kind: 'permission', preset: value }, message);
  if (!wsSend(message)) {
    state.pendingRequests.delete(requestId);
    state.permissionBusy = false;
    showToast('连接已断开，无法切换审查模式。', 'error');
  }
  renderPermissionControl();
}

async function sendCurrentMessage() {
  if (state.sending || state.locked) return;
  if (state.pending.length > 0) { syncComposerNotice(); return; }
  if (!canInteract()) {
    showToast(state.online === false ? 'DSH 当前离线，暂时无法发送消息。' : '连接尚未就绪，请稍候再试。', 'error');
    return;
  }
  if (state.composerText.trim() === '' && state.attachments.length === 0) return;
  state.composerError = '';
  state.sending = true;
  const text = state.composerText;
  const attachments = state.attachments.slice();
  const requestId = makeRequestId('send');
  const echo = createOptimisticEcho(requestId, text, attachments);
  const scroller = $('#threadScroll');
  const stickToBottom = !scroller || (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 200);

  // Clear the composer immediately and let the local echo carry the
  // confirmation; the server view will replace it once it is authoritative.
  state.composerText = '';
  const textarea = $('#messageInput');
  if (textarea) { textarea.value = ''; textarea.style.height = ''; }
  state.attachments = [];
  state.optimistic.push(echo);
  renderAttachments();
  renderMessagesDom();
  renderStreaming();
  syncComposerControls();
  syncComposerNotice();
  if (stickToBottom) scrollToBottom(false);
  else { state.unseen = true; updateScrollButton(); }

  for (const att of attachments) {
    if (att.status === 'ready' && att.uploadId) continue;
    if (att.status !== 'uploading') {
      att.cancelled = false;
      att.uploadId = null;
    }
    const ok = await startAttachmentUpload(att);
    if (!ok) {
      if (state.locked) return;
      if (!att.cancelled) {
        failOptimisticSend(requestId, `附件「${att.name}」上传失败${att.error ? `：${att.error}` : ''}。请移除该附件或重试。`);
        showToast('附件上传失败，消息尚未发送。', 'error');
      }
      return;
    }
    if (state.locked) return;
  }

  if (!canInteract()) {
    failOptimisticSend(requestId, '连接中断，消息尚未发送。草稿与附件已保留。');
    return;
  }
  const uploadIds = attachments.map((att) => att.uploadId).filter((id) => typeof id === 'string' && id);
  if (uploadIds.length !== attachments.length) {
    failOptimisticSend(requestId, '部分附件尚未准备完成，消息未发送。');
    return;
  }
  if (!findOptimisticEcho(requestId)) return;
  const mode = state.running && state.sendMode === 'steer' ? 'steer' : 'queue';
  const message = { type: 'send', requestId, text, uploadIds, mode };
  registerPendingRequest(requestId, { kind: 'send', requestId, mode }, message);
  const sent = wsSend(message);
  if (!sent) {
    state.pendingRequests.delete(requestId);
    failOptimisticSend(requestId, '连接已断开，消息尚未发送。草稿与附件已保留。');
    return;
  }
  syncComposerControls();
}

function steerQueueItem(itemId) {
  const id = String(itemId || '');
  if (!id || state.queueBusyId || state.locked) return;
  const item = state.queue.find((entry) => entry.id === id);
  if (!item || item.placement !== 'queued') return;
  if (!canInteract()) {
    showToast(state.online === false ? 'DSH 当前离线，暂时无法强制插队。' : '连接尚未就绪，请稍候再试。', 'error');
    return;
  }
  if (!state.running) {
    showToast('当前没有运行中的轮次，无法强制插队。', 'info');
    return;
  }
  const requestId = makeRequestId('steer');
  state.queueBusyId = id;
  const message = { type: 'queue.steer', requestId, itemId: id };
  registerPendingRequest(requestId, { kind: 'queue-steer', itemId: id }, message);
  renderMessagesDom();
  renderQueueDock();
  if (!wsSend(message)) {
    state.pendingRequests.delete(requestId);
    state.queueBusyId = '';
    renderMessagesDom();
    renderQueueDock();
    showToast('连接已断开，无法强制插队。', 'error');
  }
}

/* --------------------------------------------------------------------------
   Lightbox
   -------------------------------------------------------------------------- */

function openLightbox(src, alt) {
  if (typeof src !== 'string' || !(src.startsWith(`${API_BASE}/attachments/`) || src.startsWith('blob:'))) return;
  const lightbox = $('#lightbox');
  const image = $('#lightboxImg');
  const caption = $('#lightboxCaption');
  if (!lightbox || !image) return;
  state.lightboxReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  image.src = src;
  image.alt = alt || '图片预览';
  if (caption) caption.textContent = alt || '';
  lightbox.hidden = false;
  document.body.classList.add('lightbox-open');
  window.requestAnimationFrame(() => { lightbox.querySelector('.lightbox-close')?.focus({ preventScroll: true }); });
}

function closeLightbox() {
  const lightbox = $('#lightbox');
  if (!lightbox || lightbox.hidden) return;
  lightbox.hidden = true;
  const image = $('#lightboxImg');
  if (image) image.removeAttribute('src');
  const caption = $('#lightboxCaption');
  if (caption) caption.textContent = '';
  document.body.classList.remove('lightbox-open');
  const previous = state.lightboxReturnFocus;
  state.lightboxReturnFocus = null;
  if (previous && previous.isConnected) {
    try { previous.focus({ preventScroll: true }); } catch { /* no-op */ }
  }
}

/* --------------------------------------------------------------------------
   DOM events & initialization
   -------------------------------------------------------------------------- */

function handleDocumentClick(event) {
  if (!mounted) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const openPermission = permissionMenu();
  if (openPermission && !openPermission.hidden
    && !target.closest('#permissionPopover') && !target.closest('#permissionBtn')) {
    closePermissionMenu();
  }
  if (state.statsOpen && !target.closest('#statsPanel') && !target.closest('#sessionStats')) {
    closeStatsPanel({ restoreFocus: false });
  }
  if (target.closest('[data-lightbox-close]')) {
    event.preventDefault();
    closeLightbox();
    return;
  }
  const actionEl = target.closest('[data-action]');
  if (!actionEl || actionEl.disabled) return;
  const action = actionEl.dataset.action || '';
  switch (action) {
    case 'pick-images':
      event.preventDefault();
      if (canAttachNow()) $('#imageInput')?.click();
      break;
    case 'pick-files':
      event.preventDefault();
      if (canAttachNow()) $('#fileInput')?.click();
      break;
    case 'pick-camera':
      event.preventDefault();
      if (canAttachNow()) $('#cameraInput')?.click();
      break;
    case 'toggle-permission-menu': {
      const popover = permissionMenu();
      if (popover && !popover.hidden) closePermissionMenu({ restoreFocus: true });
      else openPermissionMenu(actionEl);
      break;
    }
    case 'set-permission': {
      const preset = actionEl.dataset.permissionValue || '';
      closePermissionMenu({ restoreFocus: true });
      requestPermissionChange(preset);
      break;
    }
    case 'remove-attachment':
      removeAttachment(actionEl.dataset.key || '');
      break;
    case 'load-older':
      loadOlderMessages();
      break;
    case 'scroll-bottom':
      scrollToBottom(true);
      break;
    case 'toggle-stats':
      toggleStatsPanel();
      break;
    case 'set-display-mode':
      void setDisplayModePreference(actionEl.dataset.mode);
      break;
    case 'close-stats':
      closeStatsPanel();
      break;
    case 'open-blocker':
      openBlockerDialog(actionEl.dataset.pendingId || '');
      break;
    case 'close-blocker':
      if (blockerIsFullscreen()) {
        if (state.reviewFullscreenPid !== '') exitReviewFullscreen();
        else exitBlockerFullscreen();
      } else closeBlockerDialog();
      break;
    case 'open-lightbox':
      openLightbox(actionEl.dataset.src || '', actionEl.dataset.alt || '图片预览');
      break;
    case 'approval-respond':
      sendApproval(actionEl.dataset.pendingId || '', actionEl.dataset.outcome || '');
      break;
    case 'review-expand':
      expandReview(actionEl.dataset.pendingId || '');
      break;
    case 'review-exit-fullscreen':
      exitReviewFullscreen();
      break;
    case 'review-toggle-original':
      toggleReviewOriginal(actionEl.dataset.pendingId || '');
      break;
    case 'review-toggle-reason':
      toggleReviewReason(actionEl.dataset.pendingId || '');
      break;
    case 'review-focus':
      toggleReviewFocus(actionEl.dataset.pendingId || '');
      break;
    case 'review-raw':
      toggleReviewRaw(actionEl.dataset.pendingId || '');
      break;
    case 'review-explain':
      toggleReviewExplain(actionEl.dataset.pendingId || '');
      break;
    case 'review-copy':
      copyReviewCommand(actionEl.dataset.pendingId || '');
      break;
    case 'review-annotation':
      selectReviewAnnotation(actionEl.dataset.pendingId || '', Number(actionEl.dataset.index || 0));
      break;
    case 'review-allow':
      void allowReviewApproval(actionEl.dataset.pendingId || '');
      break;
    case 'review-reject':
      void rejectReviewApproval(actionEl.dataset.pendingId || '', true);
      break;
    case 'review-retry':
      retryReviewApproval(actionEl.dataset.pendingId || '');
      break;
    case 'review-reject-without-note':
      void rejectReviewApproval(actionEl.dataset.pendingId || '', false);
      break;
    case 'submit-question':
      submitQuestion(actionEl.dataset.pendingId || '');
      break;
    case 'toggle-skip-question':
      toggleSkipQuestion(actionEl.dataset.pendingId || '', actionEl.dataset.questionId || '');
      break;
    case 'dismiss-composer-error':
      state.composerError = '';
      syncComposerNotice();
      break;
    case 'toggle-todo':
      state.todoCollapsed = !state.todoCollapsed;
      renderTodoDock();
      break;
    case 'queue-steer':
      steerQueueItem(actionEl.dataset.itemId || '');
      break;
    case 'set-send-mode': {
      const mode = actionEl.dataset.mode === 'steer' ? 'steer' : 'queue';
      if (!state.sending && state.running) {
        state.sendMode = mode;
        renderComposerMode();
      }
      break;
    }
    default:
      break;
  }
}

function handleDocumentSubmit(event) {
  if (!mounted) return;
  const form = event.target;
  if (form instanceof HTMLFormElement && form.id === 'composerForm') {
    event.preventDefault();
    sendCurrentMessage();
  }
}

function handleDocumentInput(event) {
  if (!mounted) return;
  const target = event.target;
  if (target instanceof HTMLTextAreaElement && target.id === 'messageInput') {
    state.composerText = target.value;
    if (state.composerError) {
      state.composerError = '';
      syncComposerNotice();
    }
    autosizeComposer();
    syncComposerControls();
    return;
  }
  if (target instanceof HTMLInputElement && target.matches('[data-custom-input]')) {
    handleCustomInput(target);
    return;
  }
  if (target instanceof HTMLTextAreaElement && target.hasAttribute('data-review-note')) {
    const pid = target.dataset.pendingId || '';
    const ui = reviewUiFor(pid);
    if (!ui) return;
    ui.note = target.value;
    syncReviewNoteUi(pid);
  }
}

function handleDocumentChange(event) {
  if (!mounted) return;
  const target = event.target;
  if (target instanceof HTMLInputElement && target.matches('[data-review-forward]')) {
    const pid = target.dataset.pendingId || '';
    const ui = reviewUiFor(pid);
    if (!ui) return;
    ui.forward = target.checked;
    syncReviewNoteUi(pid);
    return;
  }
  if (target instanceof HTMLInputElement && target.matches('[data-question-option]')) {
    handleQuestionOptionChange(target);
    return;
  }
  if (target instanceof HTMLInputElement && (target.id === 'imageInput' || target.id === 'fileInput' || target.id === 'cameraInput')) {
    addFiles(target.files);
    target.value = '';
  }
}

/** Touch-primary devices use their explicit Send button; Enter always inserts a newline. */
function usesExplicitSend() {
  try {
    return window.matchMedia('(pointer: coarse)').matches
      || (navigator.maxTouchPoints > 0 && window.matchMedia('(hover: none)').matches);
  } catch {
    return false;
  }
}

function isTextEntry(target) {
  return target instanceof HTMLTextAreaElement
    || (target instanceof HTMLInputElement && !['file', 'checkbox', 'radio', 'button', 'submit'].includes(target.type));
}

const REVIEW_KEY_OWNERS = 'a[href], area[href], button, summary, input, select, textarea, [contenteditable="true"], [contenteditable=""], [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="combobox"], [role="textbox"], [role="searchbox"], [role="slider"], [role="spinbutton"]';

function handleReviewShortcut(event) {
  if (!state.blockerOpen || event.key !== 'Enter' || event.defaultPrevented) return false;
  const target = event.target instanceof Element ? event.target : null;
  const card = target ? target.closest('.review-card') : null;
  let pid = card?.dataset.pendingId || '';
  if (pid === '') {
    if (state.reviewFullscreenPid !== '') pid = state.reviewFullscreenPid;
    else {
      const reviews = state.pending.filter((pending) => isReviewPending(pending));
      if (reviews.length !== 1) return false;
      pid = String(reviews[0].id);
    }
  }
  const pending = findPending(pid);
  const ui = reviewUiFor(pid);
  const pendingUi = state.pendingUi[pid];
  if (!pending || !ui || !pendingUi || !isReviewPending(pending)) return false;
  if (target && card === null && target.closest(REVIEW_KEY_OWNERS) !== null) return false;
  if (!reviewEditable(ui, pendingUi, canInteract())) return false;
  const action = approvalShortcutAction({
    meta: event.metaKey,
    control: event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
  });
  if (action === null) return false;
  if (event.repeat || event.isComposing || event.keyCode === 229) return false;
  event.preventDefault();
  event.stopPropagation();
  if (action === 'allow') void allowReviewApproval(pid);
  else void rejectReviewApproval(pid, true);
  return true;
}

function handleReviewPointerOver(event) {
  if (!mounted || !state.blockerOpen) return;
  const annotation = reviewAnnotationFromTarget(event.target);
  if (!annotation) return;
  setReviewHover(annotation.pid, annotation.index);
}

function handleReviewPointerOut(event) {
  if (!mounted || !state.blockerOpen) return;
  const annotation = reviewAnnotationFromTarget(event.target);
  if (!annotation) return;
  const related = event.relatedTarget instanceof Element ? event.relatedTarget : null;
  if (related && annotation.card.contains(related)) return;
  setReviewHover(annotation.pid, null);
}

function handleReviewFocusIn(event) {
  if (!mounted || !state.blockerOpen) return;
  const annotation = reviewAnnotationFromTarget(event.target);
  if (!annotation) return;
  setReviewHover(annotation.pid, annotation.index);
}

function handleReviewFocusOut(event) {
  if (!mounted || !state.blockerOpen) return;
  const annotation = reviewAnnotationFromTarget(event.target);
  if (!annotation) return;
  const related = event.relatedTarget instanceof Element ? event.relatedTarget : null;
  if (related && annotation.card.contains(related)) return;
  setReviewHover(annotation.pid, null);
}

function handleDocumentKeydown(event) {
  if (!mounted) return;
  const permissionPopover = permissionMenu();
  if (permissionPopover && !permissionPopover.hidden) {
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      closePermissionMenu({ restoreFocus: true });
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      const options = [...permissionPopover.querySelectorAll('.permission-menu-option')];
      if (options.length > 0) {
        event.preventDefault();
        const currentIndex = options.indexOf(document.activeElement);
        let nextIndex = currentIndex;
        if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = options.length - 1;
        else if (event.key === 'ArrowDown') nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % options.length;
        else nextIndex = currentIndex < 0 ? options.length - 1 : (currentIndex - 1 + options.length) % options.length;
        options[nextIndex]?.focus({ preventScroll: true });
        return;
      }
    }
  }
  if (state.blockerOpen) {
    const target = event.target instanceof Element ? event.target : null;
    if (event.key === 'Escape' && !event.isComposing && target) {
      const editable = target.closest('textarea, input, select, [contenteditable="true"], [contenteditable=""]');
      if (editable && target.closest('.review-card')) {
        event.preventDefault();
        event.stopPropagation();
        editable.blur();
        return;
      }
    }
    if (handleReviewShortcut(event)) return;
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      if (blockerIsFullscreen()) {
        if (state.reviewFullscreenPid !== '') exitReviewFullscreen();
        else exitBlockerFullscreen();
      } else closeBlockerDialog();
      return;
    }
    if (event.key === 'Tab') {
      trapBlockerFocus(event);
      return;
    }
  }
  if (event.key === 'Escape') {
    if (state.statsOpen) {
      event.preventDefault();
      closeStatsPanel();
      return;
    }
    const lightbox = $('#lightbox');
    if (lightbox && !lightbox.hidden) {
      event.preventDefault();
      closeLightbox();
      return;
    }
  }
  const target = event.target;
  if (target instanceof HTMLTextAreaElement && target.id === 'messageInput' && event.key === 'Enter') {
    if (event.shiftKey || event.isComposing || event.keyCode === 229 || usesExplicitSend()) return;
    const send = $('#sendBtn');
    if (send && !send.disabled) {
      event.preventDefault();
      sendCurrentMessage();
    }
  }
}

function wireSessionElements() {
  const scroller = $('#threadScroll');
  scroller?.addEventListener('scroll', () => {
    if (!mounted) return;
    if (isNearBottom(70)) state.unseen = false;
    updateScrollButton();
  }, { passive: true });
  const statsPanel = $('#statsPanel');
  let statsDrag = null;
  const finishStatsDrag = (event) => {
    if (!statsDrag || (event && event.pointerId !== statsDrag.pointerId)) return;
    const drag = statsDrag;
    statsDrag = null;
    try { statsPanel?.releasePointerCapture(drag.pointerId); } catch { /* no-op */ }
    statsPanel?.classList.remove('is-dragging');
    if (statsPanel) statsPanel.style.transform = '';
    const dy = (event && Number.isFinite(event.clientY) ? event.clientY : drag.lastY) - drag.startY;
    if (drag.dragging && (dy > 96 || (dy > 36 && dy / Math.max(1, performance.now() - drag.startedAt) > 0.4))) {
      closeStatsPanel();
    }
  };
  statsPanel?.addEventListener('pointerdown', (event) => {
    if (!mounted || !state.statsOpen || statsDrag) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('button, a, input, select, textarea, summary')) return;
    if (!(event.target instanceof Element) || !event.target.closest('.stats-panel-head, .stats-sheet-grab')) return;
    statsDrag = { pointerId: event.pointerId, startY: event.clientY, lastY: event.clientY, startedAt: performance.now(), dragging: false };
    try { statsPanel?.setPointerCapture(event.pointerId); } catch { /* no-op */ }
  });
  statsPanel?.addEventListener('pointermove', (event) => {
    if (!statsDrag || event.pointerId !== statsDrag.pointerId) return;
    statsDrag.lastY = event.clientY;
    const dy = event.clientY - statsDrag.startY;
    if (dy < 0) {
      if (statsDrag.dragging) statsPanel.style.transform = 'translateY(0px)';
      return;
    }
    if (!statsDrag.dragging && dy > 8) {
      statsDrag.dragging = true;
      statsPanel?.classList.add('is-dragging');
    }
    if (statsDrag.dragging) {
      if (event.cancelable) event.preventDefault();
      if (statsPanel) statsPanel.style.transform = 'translateY(' + dy + 'px)';
    }
  });
  statsPanel?.addEventListener('pointerup', finishStatsDrag);
  statsPanel?.addEventListener('pointercancel', finishStatsDrag);

  const blockerDialog = $('#blockerDialog');
  let blockerDrag = null;
  // Enter fullscreen as soon as a review drag crosses the threshold, before release.
  const enterReviewFullscreenFromDrag = () => {
    const review = reviewPendingForFullscreen();
    if (!review || !blockerDrag) return false;
    const drag = blockerDrag;
    blockerDrag = null;
    try { blockerDialog?.releasePointerCapture(drag.pointerId); } catch { /* no-op */ }
    blockerDialog?.classList.remove('is-dragging');
    expandReview(String(review.id));
    return true;
  };
  const finishBlockerDrag = (event) => {
    if (!blockerDrag || (event && event.pointerId !== blockerDrag.pointerId)) return;
    const drag = blockerDrag;
    blockerDrag = null;
    try { blockerDialog?.releasePointerCapture(drag.pointerId); } catch { /* no-op */ }
    blockerDialog?.classList.remove('is-dragging');
    if (!blockerDialog) return;
    const dy = (event && Number.isFinite(event.clientY) ? event.clientY : drag.lastY) - drag.startY;
    const elapsed = Math.max(1, performance.now() - drag.startedAt);
    if (drag.mode === 'exit') {
      const exitDrag = drag.dragging && (dy > 72 || (dy > 24 && dy / elapsed > 0.5));
      if (exitDrag && state.reviewFullscreenPid !== '') {
        exitReviewFullscreen();
      } else {
        blockerDialog.classList.add('is-settling');
        blockerDialog.style.transform = '';
        window.setTimeout(() => blockerDialog.classList.remove('is-settling'), 240);
      }
      return;
    }
    blockerDialog.style.transform = '';
    if (drag.mode === 'close') {
      if (drag.dragging && (dy > 96 || (dy > 36 && dy / elapsed > 0.4))) closeBlockerDialog();
      return;
    }
    if (drag.mode !== 'resize') return;
    const height = blockerDialog.getBoundingClientRect().height;
    const available = blockerSheetHeight();
    if (drag.reviewSheet) {
      if (height >= available * BLOCKER_FULL_RATIO) {
        const review = reviewPendingForFullscreen();
        if (review) expandReview(String(review.id));
        else settleReviewSheetBase();
      } else {
        settleReviewSheetBase();
      }
      return;
    }
    if (height >= available * BLOCKER_FULL_RATIO) {
      const review = reviewPendingForFullscreen();
      if (review) expandReview(String(review.id));
      else setBlockerFullscreen(true);
    } else if (state.reviewFullscreenPid !== '') {
      clearReviewFullscreenState();
      if (height <= available * 0.5 + 1) resetBlockerSheet();
      renderBlockerUi();
    } else if (height <= available * 0.5 + 1) {
      resetBlockerSheet();
    }
  };
  blockerDialog?.addEventListener('pointerdown', (event) => {
    if (!mounted || !state.blockerOpen || state.locked || blockerDrag) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('button, a, input, select, textarea, summary')) return;
    if (!event.target.closest('.blocker-grab, .blocker-topbar')) return;
    freezeBlockerSettle();
    const reviewSheet = blockerDialog?.classList.contains('is-review-sheet') === true;
    const fullscreen = blockerDialog?.classList.contains('is-fullscreen') === true;
    const expanded = blockerDialog?.classList.contains('is-expanded') === true;
    const reviewFullscreen = state.reviewFullscreenPid !== '';
    const height = blockerDialog?.getBoundingClientRect().height || 0;
    blockerDialog.classList.remove('is-settling');
    blockerDrag = {
      pointerId: event.pointerId,
      startY: event.clientY,
      lastY: event.clientY,
      startedAt: performance.now(),
      dragging: false,
      reviewFullscreen,
      reviewSheet,
      mode: reviewFullscreen && fullscreen ? 'exit' : (fullscreen || expanded ? 'resize' : 'base'),
      startHeight: fullscreen ? blockerSheetHeight() : height,
    };
    try { blockerDialog?.setPointerCapture(event.pointerId); } catch { /* no-op */ }
  });
  blockerDialog?.addEventListener('pointermove', (event) => {
    if (!blockerDrag || event.pointerId !== blockerDrag.pointerId) return;
    blockerDrag.lastY = event.clientY;
    const dy = event.clientY - blockerDrag.startY;
    if (blockerDrag.mode === 'exit') {
      if (!blockerDrag.dragging && dy > 8) {
        blockerDrag.dragging = true;
        blockerDialog?.classList.add('is-dragging');
      }
      if (!blockerDrag.dragging) return;
      if (event.cancelable) event.preventDefault();
      if (blockerDialog) blockerDialog.style.transform = 'translateY(' + Math.max(0, dy) + 'px)';
      return;
    }
    if (blockerDrag.mode === 'base') {
      if (dy > 8) {
        blockerDrag.mode = 'close';
        blockerDrag.dragging = true;
        blockerDialog?.classList.add('is-dragging');
      } else if (dy < -8) {
        blockerDrag.mode = 'resize';
        blockerDrag.dragging = true;
        blockerDialog?.classList.add('is-dragging');
        if (event.cancelable) event.preventDefault();
        const height = applyBlockerHeight(blockerDrag.startHeight - dy);
        if (blockerDrag.reviewSheet && height >= blockerSheetHeight() * BLOCKER_FULL_RATIO) {
          enterReviewFullscreenFromDrag();
        }
        return;
      } else {
        return;
      }
    }
    if (blockerDrag.mode === 'close') {
      if (event.cancelable) event.preventDefault();
      if (blockerDialog) blockerDialog.style.transform = 'translateY(' + Math.max(0, dy) + 'px)';
      return;
    }
    if (!blockerDrag.dragging) {
      blockerDrag.dragging = true;
      blockerDialog?.classList.add('is-dragging');
    }
    if (event.cancelable) event.preventDefault();
    const height = applyBlockerHeight(blockerDrag.startHeight - dy);
    if (blockerDrag.reviewSheet && height >= blockerSheetHeight() * BLOCKER_FULL_RATIO) {
      enterReviewFullscreenFromDrag();
    }
  });
  blockerDialog?.addEventListener('pointerup', finishBlockerDrag);
  blockerDialog?.addEventListener('pointercancel', finishBlockerDrag);
}

function wireDocumentEvents() {
  document.addEventListener('click', handleDocumentClick);
  document.addEventListener('change', handleDocumentChange);
  document.addEventListener('input', handleDocumentInput);
  document.addEventListener('keydown', handleDocumentKeydown);
  document.addEventListener('submit', handleDocumentSubmit);
  document.addEventListener('pointerover', handleReviewPointerOver);
  document.addEventListener('pointerout', handleReviewPointerOut);
  document.addEventListener('focusin', handleReviewFocusIn);
  document.addEventListener('focusout', handleReviewFocusOut);
  window.addEventListener('online', () => {
    if (!mounted || state.locked || state.ws) return;
    if (state.reconnectTimer) { window.clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
    openSocket();
  });
  window.addEventListener('pagehide', () => {
    if (mounted) flushLocalCache();
  });
  window.addEventListener('orientationchange', () => {
    if (!mounted) return;
    window.setTimeout(scheduleViewportSync, 80);
    window.setTimeout(scheduleViewportSync, 220);
    window.setTimeout(scheduleViewportSync, 520);
  });
  window.addEventListener('resize', scheduleViewportSync, { passive: true });
  window.addEventListener('resize', () => {
    if (!mounted) return;
    syncReviewLayouts();
    const blockerBody = $('#blockerDialogBody');
    if (blockerBody) syncReviewDecorations(blockerBody);
  }, { passive: true });
  let statsFitFrame = 0;
  window.addEventListener('resize', () => {
    if (!mounted || statsFitFrame) return;
    statsFitFrame = window.requestAnimationFrame(() => {
      statsFitFrame = 0;
      if (mounted) renderStatsFooter();
    });
  }, { passive: true });
  const recoverPinnedScroll = () => {
    if (!mounted) return;
    if (appliedViewport.height !== null && appliedViewport.height !== undefined) scheduleViewportSync();
  };
  window.addEventListener('scroll', recoverPinnedScroll, { passive: true });
  window.visualViewport.addEventListener('resize', scheduleViewportSync, { passive: true });
  window.visualViewport.addEventListener('scroll', recoverPinnedScroll, { passive: true });
  const resyncAfterFocusMove = (event) => {
    if (!mounted) return;
    const target = event.target;
    if (!isTextEntry(target)) return;
    if (event.type === 'focusin') cancelKeyboardRelease();
    window.setTimeout(scheduleViewportSync, 60);
    window.setTimeout(scheduleViewportSync, 240);
    window.setTimeout(scheduleViewportSync, 520);
  };
  document.addEventListener('focusin', resyncAfterFocusMove, true);
  document.addEventListener('focusout', resyncAfterFocusMove, true);
  document.addEventListener('pointerdown', (event) => {
    if (!mounted) return;
    if (event.target instanceof Element && (isTextEntry(event.target) || event.target.closest('textarea, input'))) {
      cancelKeyboardRelease();
    }
  }, true);
  document.addEventListener('visibilitychange', () => {
    if (!mounted) return;
    if (document.visibilityState === 'hidden') { flushLocalCache(); return; }
    scheduleViewportSync();
    if (state.locked) return;
    // iOS restores background tabs with half-dead WebSockets whose readyState
    // still reads OPEN. Reopen and resubscribe instead of trusting it.
    openSocket();
  });
  document.addEventListener('error', (event) => {
    if (!mounted) return;
    const target = event.target;
    if (target instanceof HTMLImageElement) {
      const button = target.closest('.image-button');
      if (button) button.classList.add('is-broken');
    }
  }, true);
  document.addEventListener('load', (event) => {
    if (!mounted) return;
    const target = event.target;
    if (target instanceof HTMLImageElement) target.classList.add('is-loaded');
  }, true);
}

let viewportFrame = 0;
const appliedViewport = { height: undefined, keyboard: undefined };
let keyboardReleaseTimer = 0;
function cancelKeyboardRelease() {
  if (!keyboardReleaseTimer) return;
  window.clearTimeout(keyboardReleaseTimer);
  keyboardReleaseTimer = 0;
}

/**
 * Safari updates visualViewport only at the end of the keyboard animation and
 * can emit transient sizes on the way back up. Never blur on one shrunken or
 * expanded frame: wait for a stable full-height viewport, and cancel on any
 * pointer/focus activity so a second tap during the delay is never dismissed.
 */
function scheduleKeyboardRelease() {
  if (keyboardReleaseTimer) return;
  keyboardReleaseTimer = window.setTimeout(() => {
    keyboardReleaseTimer = 0;
    if (!mounted || state.locked || appliedViewport.height !== null) return;
    const height = window.visualViewport.height;
    if (window.innerHeight - height >= 1) return;
    const active = document.activeElement;
    if (isTextEntry(active)) active.blur();
  }, 600);
}

function scheduleViewportSync() {
  if (!mounted || viewportFrame) return;
  viewportFrame = window.requestAnimationFrame(() => {
    viewportFrame = 0;
    syncViewportHeight();
  });
}

/**
 * Safari on iOS overlays the keyboard without shrinking the layout viewport,
 * then scrolls the page up to reveal the focused field. While a text control
 * is focused, pin the document root to the keyboard-free visual height so the
 * page has no overflow to scroll. Releasing the pinned height on blur also
 * clears Safari's stale visual-viewport state after dismissal. Pinch zoom
 * leaves the previous geometry untouched.
 */
function syncViewportHeight() {
  if (!mounted) return;
  const vv = window.visualViewport;
  const frame = computeViewportFrame({
    visualHeight: vv.height,
    layoutHeight: window.innerHeight,
    scale: vv.scale,
    editableFocused: isTextEntry(document.activeElement),
  });
  if (!frame) return;
  const root = document.documentElement;
  const wasPinned = appliedViewport.height !== null && appliedViewport.height !== undefined;
  if (appliedViewport.height !== frame.height) {
    if (frame.height === null) root.style.removeProperty('--app-height');
    else root.style.setProperty('--app-height', `${frame.height}px`);
    appliedViewport.height = frame.height;
  }
  if (appliedViewport.keyboard !== frame.keyboard) {
    root.classList.toggle('keyboard-open', frame.keyboard);
    appliedViewport.keyboard = frame.keyboard;
  }
  if (frame.height !== null) {
    cancelKeyboardRelease();
    // Safari can auto-scroll the page before our resize handler gets the
    // shrunken height. Put the document back at the origin so the pinned app
    // always fills the visible viewport from its top edge.
    if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
  } else if (wasPinned) {
    if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    // iOS Safari can keep its previous/next/Done input assistant bar after
    // hiding the keyboard while the textarea still owns focus. Release that
    // focus only after a stable full-height period; immediate blur here made
    // the keyboard collapse again during a second open animation.
    scheduleKeyboardRelease();
  }
  syncSessionTopbarHeight();
}

function localCacheView() {
  return {
    sessionId: state.sessionId,
    title: state.title,
    hasMore: state.hasMore,
    messages: getCombinedMessages(),
  };
}

function flushLocalCache() {
  if (localCacheTimer) { window.clearTimeout(localCacheTimer); localCacheTimer = 0; }
  if (!mounted || state.locked) return;
  writeSessionCache(state.token, localCacheView(), state.displayMode);
}

function scheduleLocalCacheWrite() {
  if (!mounted || state.locked) return;
  if (localCacheTimer) window.clearTimeout(localCacheTimer);
  localCacheTimer = window.setTimeout(() => {
    localCacheTimer = 0;
    if (mounted && !state.locked) writeSessionCache(state.token, localCacheView(), state.displayMode);
  }, 350);
}

function hydrateLocalSession() {
  const cached = readSessionCache(state.token);
  if (!cached || cached.view.messages.length === 0) return false;
  applyDisplayMode(cached.displayMode);
  handleView(cached.view, { local: true });
  return true;
}

/** Mount the session view for one token. Called by the app router. */
export function mountSession(token) {
  unmountSession();
  const host = $('#sessionView');
  if (!host) return;
  if (!sessionTemplate) sessionTemplate = host.innerHTML;
  else host.innerHTML = sessionTemplate;
  mounted = true;
  mountSeq += 1;
  const normalizedToken = normalizeSessionToken(token);
  state = createSessionState(normalizedToken);
  API_BASE = '/s/' + encodeURIComponent(normalizedToken);
  syncViewportHeight();
  wireSessionElements();
  hydrateLocalSession();
  updateHeader();
  updateConnectivityUI();
  openSocket();
}

/** Detach the session socket/timers so the user can move to another view. */
export function unmountSession() {
  if (!mounted) return;
  flushLocalCache();
  mounted = false;
  mountSeq += 1;
  const previous = state;
  closePermissionMenu();
  if (previous.ws) {
    previous.ws.onopen = null; previous.ws.onmessage = null; previous.ws.onerror = null; previous.ws.onclose = null;
    try { previous.ws.close(); } catch { /* no-op */ }
  }
  if (previous.reconnectTimer) window.clearTimeout(previous.reconnectTimer);
  if (previous.heartbeatTimer) window.clearInterval(previous.heartbeatTimer);
  if (requestWatchdogTimer) { window.clearInterval(requestWatchdogTimer); requestWatchdogTimer = null; }
  if (localCacheTimer) { window.clearTimeout(localCacheTimer); localCacheTimer = 0; }
  for (const att of previous.attachments) {
    if (att.status === 'uploading') { try { att.controller?.abort(); } catch { /* no-op */ } }
  }
  if (viewportFrame) { window.cancelAnimationFrame(viewportFrame); viewportFrame = 0; }
  cancelKeyboardRelease();
  document.documentElement.style.removeProperty('--app-height');
  document.documentElement.style.removeProperty('--session-topbar-height');
  document.documentElement.classList.remove('keyboard-open');
  document.body.classList.remove('blocker-open', 'lightbox-open', 'modal-open');
  state = createSessionState();
  API_BASE = '';
  lastSessionInfoKey = '';
  appliedViewport.height = undefined;
  appliedViewport.keyboard = undefined;
}

export function mountedSession() { return mounted }
export function resyncSession() { if (mounted && !state.locked) openSocket() }

wireDocumentEvents();
if (document.readyState === 'loading') {
  // DOM is already present at module evaluation time because the module is imported
  // by the app router after the shell has loaded. Nothing else to wait for.
}
