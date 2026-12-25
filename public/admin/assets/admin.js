/* DSH Relay Server — unified workspace app
 * Pure ES module. No external dependencies. All API data is treated as untrusted.
 * One router and one shell cover the session directory, sessions, and management.
 */

import { initTheme, renderThemeSettings } from '/relay/assets/theme.js';

const VIEW_META = {
  sessions: { title: '会话', kicker: 'SESSIONS', desc: '选择一台在线的 DSH 实例，进入工作区继续已有会话，或新建一个会话。' },
  newSession: { title: '新建会话', kicker: 'NEW SESSION', desc: '选择工作区、审查模式和模型，创建一个不携带当前上下文的新会话。' },
  instances: { title: '实例', kicker: 'INSTANCES', desc: '查看每台已接入的 DSH 实例、插件版本和连接状态。重命名只影响这里显示的名称。' },
  keys: { title: '连接密钥', kicker: 'ENROLLMENT KEYS', desc: '生成一次性连接密钥，让新的 DSH 实例安全接入中继。密钥明文只在创建时显示一次。' },
  links: { title: '会话链接', kicker: 'SESSION LINKS', desc: '管理发送到 DSH 通知中的会话链接。链接默认脱敏显示，可随时重置或停用。' },
  storage: { title: '实例存储', kicker: 'SESSION STORAGE', desc: '查看中继为每台 DSH 实例保存的会话快照与占用空间，并清理单个会话、单台实例或全部缓存。' },
  audit: { title: '审计日志', kicker: 'AUDIT TRAIL', desc: '追踪账号操作、实例接入与链接变更。事件详情以 JSON 记录，便于核对与排查。' },
  settings: { title: '设置', kicker: 'SETTINGS', desc: '管理外观主题、管理员名称、中继公开地址、临时上传时限，以及通行密钥与登录会话。' },
};

const VIEW_PATHS = {
  sessions: '/', newSession: '/new', instances: '/instances', keys: '/keys', links: '/links',
  storage: '/storage', audit: '/audit', settings: '/settings',
};
const PATH_VIEWS = Object.fromEntries(Object.entries(VIEW_PATHS).map(([view, path]) => [path, view]));
const LEGACY_VIEWS = { overview: 'sessions', remote: 'sessions', new: 'newSession', ...Object.fromEntries(Object.keys(VIEW_META).map(view => [view, view])) };

const PERMISSION_META = {
  'read-only': {
    name: '仅只读',
    description: '只能读取文件与分析内容，不能修改工作区，也不能执行写入操作。',
  },
  'workspace-write': {
    name: '工作区可写',
    description: '可以在当前工作区内修改文件；越界操作和更高权限申请仍需要审批。',
  },
  'danger-full-access': {
    name: '完全访问',
    description: '拥有完整的文件与命令权限，不再逐次询问。请仅在信任任务时选择。',
  },
  auto: {
    name: '自动审查',
    description: '每次工具调用前由模型逐项审查；仍可能误放行、误拒绝，并会额外消耗 Token。',
  },
};

const AUDIT_META = {
  'admin.created': { label: '完成首次初始化', category: 'auth' },
  'admin.logged_in': { label: '登录成功', category: 'auth' },
  'admin.logged_out': { label: '退出登录', category: 'auth' },
  'admin.login_failed': { label: '登录失败', category: 'auth', danger: true },
  'admin.setup_failed': { label: '初始化码验证失败', category: 'auth', danger: true },
  'admin.passkey_added': { label: '添加通行密钥', category: 'auth' },
  'admin.passkey_removed': { label: '删除通行密钥', category: 'auth', danger: true },
  'admin.passkey_renamed': { label: '重命名通行密钥', category: 'auth' },
  'admin.renamed': { label: '修改管理员名称', category: 'auth' },
  'admin.password_changed': { label: '修改密码', category: 'auth' },
  'admin.session_revoked': { label: '撤销登录会话', category: 'auth', danger: true },
  'admin.totp_enabled': { label: '启用二次验证', category: 'auth' },
  'admin.totp_disabled': { label: '关闭二次验证', category: 'auth', danger: true },
  'enrollment_key.created': { label: '生成连接密钥', category: 'key' },
  'enrollment_key.revoked': { label: '撤销连接密钥', category: 'key', danger: true },
  'enrollment_key.deleted': { label: '删除连接密钥', category: 'key', danger: true },
  'instance.enrolled': { label: 'DSH 实例完成接入', category: 'instance' },
  'instance.enroll_failed': { label: 'DSH 实例接入失败', category: 'instance', danger: true },
  'instance.auth_failed': { label: 'DSH 实例认证失败', category: 'instance', danger: true },
  'instance.connected': { label: 'DSH 实例已连接', category: 'instance' },
  'instance.disconnected': { label: 'DSH 实例已断开', category: 'instance' },
  'instance.renamed': { label: '重命名 DSH 实例', category: 'instance' },
  'instance.revoked': { label: '撤销 DSH 实例', category: 'instance', danger: true },
  'instance.restored': { label: '恢复 DSH 实例', category: 'instance' },
  'instance.deleted': { label: '删除 DSH 实例', category: 'instance', danger: true },
  'link.created': { label: '创建会话链接', category: 'link' },
  'link.rotated': { label: '重置会话链接', category: 'link' },
  'link.disabled': { label: '停用会话链接', category: 'link', danger: true },
  'link.disabled_for_instance': { label: '随实例撤销停用链接', category: 'link', danger: true },
  'session.created': { label: '远程创建 DSH 会话', category: 'link' },
  'session.permission_changed': { label: '切换会话审查模式', category: 'link' },
  'session_cache.cleared': { label: '清理会话缓存', category: 'system', danger: true },
  'session_page.opened': { label: '打开会话页面', category: 'link' },
  'settings.updated': { label: '更新系统设置', category: 'system' },
};

const ICONS = {
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowUpRight: '<path d="M7 17 17 7M8 7h9v9"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.8-4M4 4v4h4M4 13a8 8 0 0 0 14.8 4M20 20v-4h-4"/>',
  logout: '<path d="M10 5H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l7.5-7.5M15.5 7.5l2.5 2.5M18 5l2 2"/>',
  link: '<path d="M10 13.5a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1.5 1.5"/><path d="M14 10.5a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1.5-1.5"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.2 12.3 2.6 2.6 5-5.3"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.7"/>',
  eyeOff: '<path d="m3 3 18 18M10.6 6.2c.5-.1.9-.2 1.4-.2 6 0 9.5 6 9.5 6a17 17 0 0 1-2.6 3.4M6.3 7.5A17 17 0 0 0 2.5 12s3.5 6 9.5 6c1.3 0 2.5-.3 3.6-.7M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  external: '<path d="M14 5h5v5M19 5l-8 8M10 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/>',
  shield: '<path d="M12 3 5 6v5c0 4.4 2.9 8 7 10 4.1-2 7-5.6 7-10V6l-7-3Z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
  lock: '<rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  alert: '<path d="M12 3 2.8 19h18.4L12 3Z"/><path d="M12 9v4.5M12 16.5h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  trash: '<path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
  edit: '<path d="M4 20h4L18.5 9.5a2.8 2.8 0 0 0-4-4L4 16v4Z"/><path d="m13 7 4 4"/>',
  server: '<rect x="4" y="4" width="16" height="6" rx="2"/><rect x="4" y="14" width="16" height="6" rx="2"/><path d="M8 7h.01M8 17h.01M12 7h4M12 17h4"/>',
  activity: '<path d="M3 12h4l2.5-7 5 14 2.5-7h4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/>',
  fileText: '<path d="M6 3h8l4 4v14H6V3Z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  settings: '<path d="M4 7h8M16 7h4M4 17h4M12 17h8"/><circle cx="14" cy="7" r="2.2"/><circle cx="10" cy="17" r="2.2"/>',
  rotate: '<path d="M20 11a8 8 0 0 0-14.8-4M4 4v4h4M4 13a8 8 0 0 0 14.8 4M20 20v-4h-4"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="m5.5 5.5 13 13"/>',
  shieldCheck: '<path d="M12 3 5 6v5c0 4.4 2.9 8 7 10 4.1-2 7-5.6 7-10V6l-7-3Z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
  wifiOff: '<path d="m3 3 18 18M8.5 14.5a5 5 0 0 1 7 0M5 11a10 10 0 0 1 3-2M14.5 8.9A10 10 0 0 1 19 11M12 19h.01"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="m7 4 13 8-13 8V4Z"/>',
  lockOpen: '<rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 7.4-2"/>',
  database: '<ellipse cx="12" cy="5.5" rx="7" ry="3"/><path d="M5 5.5v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6M5 11.5v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z"/>',
  messagePlus: '<path d="M4 5h16v11H9l-5 4V5Z"/><path d="M12 8.5v5M9.5 11h5"/>',
};

const state = {
  boot: null,
  authenticated: false,
  csrf: '',
  passkeyCount: 0,
  passkeys: null,
  username: '',
  role: '',
  directory: { instanceId: '', workspaceId: '', workspaceQuery: '', catalog: null, loading: false, error: '', busySessionId: '', loadedOnce: false },
  creation: {
    instanceId: '', workspaceQuery: '', permissionPreset: '', modelKey: '', modelQuery: '',
    reasoningEffort: '', submitting: false, error: '',
  },
  storage: null,
  currentView: 'sessions',
  currentToken: '',
  activeSession: null,
  routeSeq: 0,
  navSeq: 0,
  viewLoading: false,
  viewError: null,
  overview: null,
  recentAudit: [],
  auditTotal: 0,
  instances: null,
  keys: null,
  links: null,
  settingsData: null,
  audit: { events: [], total: 0, query: '', type: '', loading: false, error: null, expanded: new Set(), loaded: false },
  filters: { linksQuery: '', linksFilter: 'all', linksInstance: null, keysQuery: '', keysFilter: 'all' },
  revealedTokens: new Set(),
  lastUpdated: null,
  lastLiveFp: '',
  live: { ws: null, status: 'connecting', retry: 0, reconnectTimer: null, pingTimer: null },
  modal: null,
  expiring: false,
  refreshing: false,
};

const SESSION_NOTICE_KEY = 'dsh-relay-admin-notice';
const SESSION_CACHE_PREFIX = 'dsh-relay.session.v1:';
let embeddedBootConsumed = false;
let auditFetchSeq = 0;
let auditDebounce = null;
let auditLiveDebounce = null;

/* --------------------------------------------------------------------------
   Basic helpers
   -------------------------------------------------------------------------- */

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
}
function clearStoredSessionCaches() {
  try {
    const storage = window.localStorage;
    const keys = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && key.startsWith(SESSION_CACHE_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch { /* storage can be unavailable */ }
}
function takeEmbeddedBoot() {
  if (embeddedBootConsumed) return null;
  embeddedBootConsumed = true;
  const element = document.getElementById('relayBoot');
  if (!element) return null;
  try {
    const value = JSON.parse(element.textContent || '{}');
    return value && typeof value === 'object' && Object.keys(value).length > 0 ? value : null;
  } catch { return null; }
}
function icon(name, size = 18, className = '') {
  const body = ICONS[name] || ICONS.info;
  return `<svg${className ? ` class="${className}"` : ''} viewBox="0 0 24 24" width="${Number(size) || 18}" height="${Number(size) || 18}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
function $(selector, root = document) { return root.querySelector(selector); }
function $all(selector, root = document) { return [...root.querySelectorAll(selector)]; }
function isObj(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function asArray(value) { return Array.isArray(value) ? value : []; }
function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }
function cleanAdminUsername(value) {
  const username = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!username) return { error: '管理员名称不能为空。' };
  if ([...username].length > 32) return { error: '管理员名称不能超过 32 个字符。' };
  return { username };
}

function fmtBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[i]}`;
}

function fmtDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(num(totalSeconds)));
  const days = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const clock = [h, m, sec].map((v) => String(v).padStart(2, '0')).join(':');
  return days > 0 ? `${days} 天 ${clock}` : clock;
}

function fmtCpu(ms) {
  const n = num(ms);
  if (n < 1000) return `${n} ms`;
  return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)} s`;
}

const dtfFull = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const dtfShort = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const dtfClock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
function validDate(ms) { return Number.isFinite(Number(ms)) && Number(ms) > 0; }
function fmtFull(ms) { return validDate(ms) ? dtfFull.format(new Date(Number(ms))) : '—'; }
function fmtShort(ms) {
  if (!validDate(ms)) return '—';
  const d = new Date(Number(ms));
  if (d.getFullYear() !== new Date().getFullYear()) return dtfFull.format(d).replace(/:\d{2}$/, '');
  return dtfShort.format(d);
}
function fmtClock(ms) { return validDate(ms) ? dtfClock.format(new Date(Number(ms))) : '—'; }
function fmtDateTime(ms) { return validDate(ms) ? dtfFull.format(new Date(Number(ms))).replace(/\//g, '-') : '—'; }

function relTime(ms) {
  if (!validDate(ms)) return '—';
  const target = Number(ms);
  const diff = target - Date.now();
  const abs = Math.abs(diff);
  const suffix = diff >= 0 ? '后' : '前';
  if (abs < 45_000) return diff >= 0 ? '即将' : '刚刚';
  if (abs < 3_600_000) return `${Math.max(1, Math.round(abs / 60_000))} 分钟${suffix}`;
  if (abs < 86_400_000) return `${Math.max(1, Math.round(abs / 3_600_000))} 小时${suffix}`;
  if (abs < 30 * 86_400_000) return `${Math.max(1, Math.round(abs / 86_400_000))} 天${suffix}`;
  return fmtShort(target);
}

function relTag(ms, fallback = '—') {
  if (!validDate(ms)) return `<span class="muted">${esc(fallback)}</span>`;
  return `<span data-reltime="${Number(ms)}" title="${esc(fmtFull(ms))}">${esc(relTime(ms))}</span>`;
}
function relTextTag(ms, fallback = '—') {
  if (!validDate(ms)) return `<span class="muted">${esc(fallback)}</span>`;
  return `<span data-reltime="${Number(ms)}" title="${esc(fmtFull(ms))}">${esc(relTime(ms))}</span>`;
}

function updateRelativeTimes() {
  $all('[data-reltime]').forEach((el) => {
    const ms = Number(el.dataset.reltime);
    if (Number.isFinite(ms)) el.textContent = relTime(ms);
  });
}

function shortId(value, length = 8) {
  const s = String(value ?? '');
  if (!s) return '—';
  return s.length > length ? `${s.slice(0, length)}…` : s;
}

function maskToken(token) {
  const s = String(token ?? '');
  if (!s) return '—';
  if (s.length <= 10) return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  return `${s.slice(0, 4)}••••••••••${s.slice(-4)}`;
}

function labelOfInstance(inst) {
  const label = String(inst?.label ?? '').trim();
  return label || '未命名实例';
}

function linkUrl(link) {
  if (link && typeof link.url === 'string' && link.url) return link.url;
  const base = String(state.overview?.publicUrl || state.boot?.publicUrl || location.origin).replace(/\/+$/, '');
  return `${base}/s/${encodeURIComponent(String(link?.token ?? ''))}`;
}

function normalizeSessionToken(value) {
  return String(value ?? '').trim().toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
}

function linkTitle(link) {
  return String(link?.title ?? '').trim() || '未命名会话';
}

function actorLabel(actor) {
  switch (actor) {
    case 'admin': return '管理员';
    case 'instance': return 'DSH 实例';
    case 'link': return '会话链接';
    case 'system': return '系统';
    case 'anonymous': return '匿名请求';
    default: return String(actor || '系统');
  }
}
function actorClass(actor) {
  return ['admin', 'instance', 'link', 'anonymous'].includes(actor) ? actor : 'other';
}
function getAuditMeta(event) {
  const known = AUDIT_META[event?.type];
  if (known) return known;
  const raw = String(event?.type || 'unknown');
  return { label: raw.replace(/[._]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()), category: 'system' };
}
function auditCategoryClass(meta) {
  return meta.danger ? 'danger' : (['auth', 'link', 'instance', 'key'].includes(meta.category) ? meta.category : 'system');
}
function auditIconName(meta) {
  if (meta.danger) return 'alert';
  switch (meta.category) {
    case 'auth': return 'shield';
    case 'key': return 'key';
    case 'instance': return 'server';
    case 'link': return 'link';
    default: return 'activity';
  }
}
function auditContext(event) {
  const parts = [];
  if (event?.instanceId) parts.push(`实例 ${shortId(event.instanceId, 10)}`);
  if (event?.sessionId) parts.push(`会话 ${shortId(event.sessionId, 10)}`);
  if (!parts.length && event?.detail && typeof event.detail === 'object' && event.detail.ip) parts.push(`IP ${event.detail.ip}`);
  return parts.join(' · ');
}

function prettyDetail(detail) {
  if (detail === undefined || detail === null) return '{}';
  if (typeof detail === 'string') return detail || '{}';
  try { return JSON.stringify(detail, null, 2); } catch { return String(detail); }
}

/* --------------------------------------------------------------------------
   Clipboard, toasts, API
   -------------------------------------------------------------------------- */

async function copyText(text, sourceEl = null) {
  const value = String(text ?? '');
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      ok = true;
    }
  } catch { ok = false; }
  if (!ok) {
    try {
      const area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      area.style.pointerEvents = 'none';
      document.body.appendChild(area);
      area.select();
      ok = document.execCommand('copy');
      area.remove();
    } catch { ok = false; }
  }
  if (!ok) {
    showToast('复制失败，请手动选择文本后复制。', 'error');
    return false;
  }
  showToast('已复制到剪贴板', 'success', { duration: 2400 });
  if (sourceEl && sourceEl.isConnected) {
    if (sourceEl.dataset.copyBusy === '1') return true;
    sourceEl.dataset.copyBusy = '1';
    const oldHtml = sourceEl.innerHTML;
    const oldLabel = sourceEl.getAttribute('aria-label');
    const labelled = sourceEl.hasAttribute('data-copy-label') || sourceEl.classList.contains('secret-copy');
    sourceEl.classList.add('copied');
    sourceEl.innerHTML = `${icon('check', 15)}${labelled ? '<span>已复制</span>' : ''}`;
    if (!labelled) sourceEl.setAttribute('aria-label', '已复制');
    window.setTimeout(() => {
      if (sourceEl.isConnected) {
        sourceEl.innerHTML = oldHtml;
        sourceEl.classList.remove('copied');
        if (!labelled) {
          if (oldLabel !== null) sourceEl.setAttribute('aria-label', oldLabel);
          else sourceEl.removeAttribute('aria-label');
        }
      }
      delete sourceEl.dataset.copyBusy;
    }, 1500);
  }
  return true;
}

function downloadText(filename, content) {
  try {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    return true;
  } catch {
    showToast('下载失败，请复制内容后手动保存。', 'error');
    return false;
  }
}

function showToast(message, tone = 'success', { duration = 4600 } = {}) {
  const region = $('#toasts');
  if (!region) return;
  const node = document.createElement('div');
  node.className = `toast ${tone}`;
  node.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  const iconName = tone === 'error' ? 'alert' : tone === 'info' ? 'info' : 'checkCircle';
  node.innerHTML = `<span class="toast-icon">${icon(iconName, 17)}</span><span class="toast-text">${esc(message)}</span><button type="button" class="toast-close" aria-label="关闭提示">${icon('x', 14)}</button>`;
  const close = () => {
    if (!node.isConnected || node.classList.contains('is-leaving')) return;
    node.classList.add('is-leaving');
    window.setTimeout(() => node.remove(), 210);
  };
  node.querySelector('.toast-close')?.addEventListener('click', close);
  region.appendChild(node);
  while (region.children.length > 4) region.firstElementChild?.remove();
  window.setTimeout(close, Math.max(1500, duration));
}

function setFormAlert(container, message = '', tone = 'error') {
  if (!container) return;
  if (!message) {
    container.innerHTML = '';
    container.className = 'form-alert';
    container.hidden = true;
    return;
  }
  container.hidden = false;
  container.className = `form-alert ${tone === 'error' ? '' : tone}`.trim();
  const iconName = tone === 'error' || tone === 'warning' ? 'alert' : tone === 'success' ? 'checkCircle' : 'info';
  container.innerHTML = `${icon(iconName, 16)}<span>${esc(message)}</span>`;
}

function setBusy(button, busy, busyText = '处理中…') {
  if (!button) return;
  if (busy) {
    if (button.dataset.busy === '1') return;
    button.dataset.busy = '1';
    button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    const spinnerClass = button.classList.contains('btn-sm') ? 'spinner spinner-sm' : 'spinner';
    button.innerHTML = `<span class="${spinnerClass}" aria-hidden="true"></span><span>${esc(busyText)}</span>`;
  } else {
    if (button.dataset.busy !== '1') return;
    button.disabled = false;
    delete button.dataset.busy;
    button.removeAttribute('aria-busy');
    if (button.dataset.originalHtml !== undefined) button.innerHTML = button.dataset.originalHtml;
    delete button.dataset.originalHtml;
  }
}

class UiError extends Error {
  constructor(message, status = 0, code = 'error', data = null) {
    super(message);
    this.name = 'UiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

async function parseResponse(res) {
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return data;
}

async function api(path, { method = 'GET', body, csrf = false, signal, quietAuth = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrf) {
    if (!state.csrf) {
      expireSession('登录状态已更新，请重新登录。');
      throw new UiError('登录状态已失效，请重新登录。', 401, 'unauthorized');
    }
    headers['x-csrf-token'] = state.csrf;
  }
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new UiError('无法连接到中继服务，请检查网络后重试。', 0, 'network');
  }
  const data = await parseResponse(res);
  if (!res.ok) {
    const message = (data && typeof data.message === 'string' && data.message) || `请求失败（HTTP ${res.status}）`;
    const code = data && typeof data.code === 'string' ? data.code : 'http_error';
    const authLost = res.status === 401 && code === 'unauthorized';
    if (authLost && !quietAuth) expireSession('登录已过期，请重新登录。');
    const error = new UiError(message, res.status, code, data);
    error.isAuth = authLost;
    throw error;
  }
  if (data === null || typeof data !== 'object') throw new UiError('服务器返回了无法识别的数据。', res.status, 'bad_response');
  return data;
}

function expireSession(notice = '登录已过期，请重新登录。') {
  if (state.expiring) return;
  state.expiring = true;
  state.authenticated = false;
  state.csrf = '';
  clearStoredSessionCaches();
  try { sessionStorage.setItem(SESSION_NOTICE_KEY, notice); } catch { /* storage can be unavailable */ }
  disconnectLive();
  closeModal({ silent: true, restoreFocus: false, skipOnClose: true });
  window.location.replace('/');
}

/* --------------------------------------------------------------------------
   Modal system (focus management, Escape, focus trap, restore focus)
   -------------------------------------------------------------------------- */

function modalMarkup({ title = '', eyebrow = '', body = '', footer = '', size = '', dismissible = true }) {
  const wideClass = size ? ` modal-${esc(size)}` : '';
  return `
    <div class="modal-backdrop" data-modal-backdrop></div>
    <section class="modal-card${wideClass}" role="dialog" aria-modal="true" aria-labelledby="modalTitle" tabindex="-1">
      <div class="modal-head">
        <div class="modal-head-copy">
          ${eyebrow ? `<span class="modal-eyebrow">${esc(eyebrow)}</span>` : ''}
          <h2 class="modal-title" id="modalTitle">${esc(title)}</h2>
        </div>
        ${dismissible ? `<button type="button" class="modal-close" data-modal-close aria-label="关闭对话框" title="关闭（Esc）">${icon('x', 18)}</button>` : ''}
      </div>
      <div class="modal-body" data-modal-body>${body}</div>
      ${footer ? `<div class="modal-foot" data-modal-footer>${footer}</div>` : ''}
    </section>`;
}

function currentModalRoot() { return $('#modalRoot'); }

function wireModalRoot() {
  const root = currentModalRoot();
  if (!root) return;
  root.querySelector('[data-modal-backdrop]')?.addEventListener('click', () => {
    if (state.modal?.dismissible) closeModal();
  });
  root.querySelector('[data-modal-close]')?.addEventListener('click', () => closeModal());
}

function focusModalStart(initialFocus = null) {
  const root = currentModalRoot();
  if (!root || !state.modal) return;
  const card = root.querySelector('.modal-card');
  window.requestAnimationFrame(() => {
    if (!state.modal || !root.querySelector('.modal-card')) return;
    const target = (initialFocus && card.querySelector(initialFocus))
      || card.querySelector('[data-autofocus]')
      || card.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])')
      || card;
    if (target) {
      try { target.focus({ preventScroll: true }); } catch { target.focus(); }
    }
  });
}

function openModal({ title = '', eyebrow = '', body = '', footer = '', size = '', dismissible = true, onClose = null, initialFocus = null, keepLastFocus = false }) {
  const root = currentModalRoot();
  if (!root) return;
  const previous = state.modal;
  const originalFocus = keepLastFocus && previous ? previous.lastFocus : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  if (previous) {
    previous.onClose = null;
    previous.lastFocus = null;
  }
  root.innerHTML = modalMarkup({ title, eyebrow, body, footer, size, dismissible });
  root.hidden = false;
  document.body.classList.add('modal-open');
  state.modal = { lastFocus: originalFocus, dismissible: Boolean(dismissible), onClose };
  wireModalRoot();
  focusModalStart(initialFocus);
}

function closeModal({ silent = false, restoreFocus = true, skipOnClose = false } = {}) {
  const root = currentModalRoot();
  const current = state.modal;
  if (!current || !root) return;
  state.modal = null;
  root.hidden = true;
  root.innerHTML = '';
  document.body.classList.remove('modal-open');
  if (restoreFocus && !silent && current.lastFocus instanceof HTMLElement && current.lastFocus.isConnected) {
    try { current.lastFocus.focus({ preventScroll: true }); } catch { /* no-op */ }
  }
  if (!skipOnClose && typeof current.onClose === 'function') {
    try { current.onClose(); } catch (error) { console.error(error); }
  }
}

function replaceModalContent({ title = '', eyebrow = '', body = '', footer = '', size = '', dismissible = true, initialFocus = null }) {
  const root = currentModalRoot();
  const current = state.modal;
  if (!root || !current) { openModal({ title, eyebrow, body, footer, size, dismissible, initialFocus, keepLastFocus: true }); return; }
  current.dismissible = Boolean(dismissible);
  root.innerHTML = modalMarkup({ title, eyebrow, body, footer, size, dismissible });
  state.modal = current;
  wireModalRoot();
  focusModalStart(initialFocus);
}

function confirmDialog({ title, eyebrow = '请确认', message, confirmText = '确认', cancelText = '取消', tone = 'danger', warning = '' }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      const current = state.modal;
      if (current) current.onClose = null;
      closeModal();
      resolve(value);
    };
    openModal({
      title,
      eyebrow,
      size: 'sm',
      dismissible: true,
      body: `<p class="confirm-copy">${message}</p>${warning ? `<div class="confirm-warning">${icon('alert', 17)}<span>${warning}</span></div>` : ''}`,
      footer: `<button type="button" class="btn btn-ghost" data-confirm-cancel>${esc(cancelText)}</button><button type="button" class="btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}" data-confirm-ok data-autofocus>${esc(confirmText)}</button>`,
      onClose: () => finish(false),
    });
    const root = currentModalRoot();
    root.querySelector('[data-confirm-cancel]')?.addEventListener('click', () => finish(false));
    root.querySelector('[data-confirm-ok]')?.addEventListener('click', () => finish(true));
  });
}

function onGlobalKeydown(event) {
  if (state.modal) {
    const root = currentModalRoot();
    const card = root?.querySelector('.modal-card');
    if (!card) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (state.modal.dismissible) closeModal();
      return;
    }
    if (event.key === 'Tab') {
      const focusable = $all('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', card)
        .filter((el) => !el.hidden && el.getClientRects().length > 0);
      if (!focusable.length) { event.preventDefault(); card.focus(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !card.contains(active)) { event.preventDefault(); last.focus(); }
      } else if (active === last || !card.contains(active)) {
        event.preventDefault(); first.focus();
      }
    }
    return;
  }
  if (event.key === 'Escape' && document.body.classList.contains('nav-open')) {
    closeNav();
  }
}

/* --------------------------------------------------------------------------
   Auth screens
   -------------------------------------------------------------------------- */

function hideBoot() { const el = $('#bootScreen'); if (el) el.hidden = true; }
function showAuthShell() {
  hideBoot();
  const shell = $('#appShell'); if (shell) shell.hidden = true;
  const auth = $('#authView'); if (auth) auth.hidden = false;
  document.body.classList.remove('nav-open', 'modal-open');
}
function revealAppShell() {
  hideBoot();
  const auth = $('#authView'); if (auth) auth.hidden = true;
  const shell = $('#appShell'); if (shell) shell.hidden = false;
}

function setAuthVersion(version) {
  const el = $('#authVersion');
  if (el) el.textContent = version ? `· v${version}` : '';
}

function passkeySupported() {
  return typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function'
    && typeof navigator !== 'undefined' && Boolean(navigator.credentials);
}

function base64UrlToBuffer(value) {
  const normalized = String(value ?? '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function bufferToBase64Url(value) {
  const bytes = new Uint8Array(value);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function creationOptionsToPublicKey(options) {
  return {
    publicKey: {
      ...options,
      challenge: base64UrlToBuffer(options.challenge),
      user: { ...options.user, id: base64UrlToBuffer(options.user.id) },
      excludeCredentials: asArray(options.excludeCredentials).map((item) => ({ ...item, id: base64UrlToBuffer(item.id) })),
    },
  };
}

function requestOptionsToPublicKey(options) {
  return {
    publicKey: {
      ...options,
      challenge: base64UrlToBuffer(options.challenge),
      allowCredentials: asArray(options.allowCredentials).map((item) => ({ ...item, id: base64UrlToBuffer(item.id) })),
    },
  };
}

function registrationCredentialJSON(credential) {
  const response = credential.response;
  return {
    id: credential.id,
    rawId: bufferToBase64Url(credential.rawId),
    type: credential.type,
    ...(credential.authenticatorAttachment ? { authenticatorAttachment: credential.authenticatorAttachment } : {}),
    clientExtensionResults: credential.getClientExtensionResults?.() || {},
    response: {
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      attestationObject: bufferToBase64Url(response.attestationObject),
      ...(typeof response.getTransports === 'function' ? { transports: response.getTransports() } : {}),
    },
  };
}

function assertionCredentialJSON(credential) {
  const response = credential.response;
  return {
    id: credential.id,
    rawId: bufferToBase64Url(credential.rawId),
    type: credential.type,
    ...(credential.authenticatorAttachment ? { authenticatorAttachment: credential.authenticatorAttachment } : {}),
    clientExtensionResults: credential.getClientExtensionResults?.() || {},
    response: {
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      authenticatorData: bufferToBase64Url(response.authenticatorData),
      signature: bufferToBase64Url(response.signature),
      ...(response.userHandle ? { userHandle: bufferToBase64Url(response.userHandle) } : {}),
    },
  };
}

function passkeyErrorMessage(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return '已取消通行密钥操作。';
  if (error?.name === 'InvalidStateError') return '这个通行密钥已经注册过了。';
  if (error?.name === 'SecurityError') return '当前页面地址与中继公开地址不一致，无法使用通行密钥。';
  return error?.message || '通行密钥操作失败，请重试。';
}

function safeNextPath() {
  try {
    const next = new URLSearchParams(location.search).get('next') || '';
    if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return '';
    return next;
  } catch { return ''; }
}

function finishSignIn(data, { toast = '' } = {}) {
  const next = safeNextPath();
  if (next) history.replaceState(null, '', next);
  normalizeAppLocation();
  if (typeof data?.username === 'string' && data.username) {
    state.boot = { ...(state.boot || {}), username: data.username };
  }
  enterAdmin({ csrf: data.csrf, passkeyCount: data.passkeyCount, username: data.username, role: data.role });
  if (toast) showToast(toast, 'success');
}

/** Map legacy `/admin/#view` bookmarks onto the unified path routes. */
function normalizeAppLocation() {
  let path = location.pathname.replace(/\/+$/, '') || '/';
  let search = location.search;
  const hash = location.hash.replace(/^#\/?/, '');
  if (path === '/admin') path = '/';
  else if (path.startsWith('/admin/')) {
    const rest = path.slice('/admin/'.length);
    path = rest && PATH_VIEWS[`/${rest}`] ? `/${rest}` : '/';
  }
  if (hash) {
    const view = LEGACY_VIEWS[hash];
    if (view) {
      path = VIEW_PATHS[view] || '/';
      search = '';
    }
  }
  if (path === '/sessions') path = '/';
  const target = `${path}${search}`;
  if (target !== `${location.pathname}${location.search}${location.hash}`) {
    history.replaceState(null, '', target);
  }
}

function readSessionNotice() {
  try {
    const notice = sessionStorage.getItem(SESSION_NOTICE_KEY);
    if (notice) sessionStorage.removeItem(SESSION_NOTICE_KEY);
    return notice || '';
  } catch { return ''; }
}

function renderLogin(notice = '') {
  showAuthShell();
  const card = $('#authCard');
  if (!card) return;
  card.className = 'auth-card';
  card.innerHTML = `
    <form id="loginForm" class="auth-form" novalidate>
      <div class="auth-card-head">
        <p class="auth-card-eyebrow">Passkey sign in</p>
        <h2>欢迎回来</h2>
        <p class="auth-card-sub">使用密码管理器或设备中的通行密钥登录，不需要再输入密码或动态验证码。</p>
      </div>
      <div id="loginAlert" class="form-alert" role="alert" aria-live="assertive" ${notice ? '' : 'hidden'}>${notice ? `${icon('info', 16)}<span>${esc(notice)}</span>` : ''}</div>
      <div class="field">
        <span class="field-label" id="loginUsernameLabel">管理员名称</span>
        <output class="input auth-account-value" id="loginUsername" aria-labelledby="loginUsernameLabel">${esc(state.boot?.username || '')}</output>
        <p class="field-hint">当前中继只有一个统一管理员账号；登录后可在设置中修改名称。</p>
      </div>
      <button class="btn btn-primary btn-block btn-lg auth-submit" type="submit" id="loginPasskeyBtn">
        ${icon('shieldCheck', 18)}<span>使用通行密钥登录</span>${icon('arrowRight', 17, 'arrow')}
      </button>
      <div class="auth-hint-box">
        ${icon('info', 16)}
        <p>首次使用请在服务器终端执行 <code>npm run cli -- bootstrap</code>，再刷新本页用初始化码创建第一个通行密钥。</p>
      </div>
    </form>
    <p class="auth-footnote">通行密钥由浏览器或密码管理器保存，私钥不会发送到中继服务器。连续尝试次数受限。</p>`;
  const form = $('#loginForm', card);
  form.addEventListener('submit', handleLoginSubmit);
  if (!passkeySupported()) setFormAlert($('#loginAlert', card), '当前浏览器不支持通行密钥（WebAuthn），请更换浏览器后重试。', 'warning');
  const submit = $('#loginPasskeyBtn', card);
  if (submit) window.setTimeout(() => { try { submit.focus({ preventScroll: true }); } catch { /* no-op */ } }, 60);
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const alertBox = $('#loginAlert', form);
  const submit = form.querySelector('button[type="submit"]');
  const username = String(state.boot?.username || '').trim();
  if (!username) { setFormAlert(alertBox, '无法获取当前管理员名称，请刷新页面后重试。'); return; }
  if (!passkeySupported()) { setFormAlert(alertBox, '当前浏览器不支持通行密钥（WebAuthn），请更换浏览器后重试。'); return; }
  setFormAlert(alertBox, '');
  setBusy(submit, true, '等待通行密钥…');
  try {
    const options = await api('/admin/api/login/passkey/options', { method: 'POST', body: { username } });
    let credential;
    try { credential = await navigator.credentials.get(requestOptionsToPublicKey(options.options)); }
    catch (error) { throw new UiError(passkeyErrorMessage(error), 0, error?.name || 'passkey_cancelled'); }
    if (!credential) throw new UiError('已取消通行密钥登录。', 0, 'passkey_cancelled');
    const data = await api('/admin/api/login/passkey/verify', {
      method: 'POST', body: { flowId: options.flowId, response: assertionCredentialJSON(credential) },
    });
    if (submit?.isConnected) setBusy(submit, false);
    finishSignIn(data);
  } catch (error) {
    if (submit?.isConnected) setBusy(submit, false);
    if (error?.status === 409 && error?.code === 'setup-required') {
      try { await boot(); } catch { /* boot renders its own error */ }
      return;
    }
    setFormAlert(alertBox, error?.message || '登录失败，请稍后重试。');
    if (submit?.isConnected) submit.focus();
  }
}

function renderSetup() {
  showAuthShell();
  const card = $('#authCard');
  if (!card) return;
  card.className = 'auth-card auth-card-wide';
  card.innerHTML = `
    <form id="setupForm" class="auth-form" novalidate>
      <div class="auth-card-head">
        <p class="auth-card-eyebrow">First-run setup</p>
        <h2>创建通行密钥</h2>
        <p class="auth-card-sub">这是第一次启动。输入服务器终端显示的一次性初始化码，设置管理员名称，然后创建第一个通行密钥。</p>
      </div>
      <div id="setupAlert" class="form-alert" role="alert" aria-live="assertive" hidden></div>
      <div class="field">
        <label class="field-label" for="setupUsername">管理员名称</label>
        <input class="input" id="setupUsername" name="username" type="text" value="${esc(state.boot?.username || '')}" autocomplete="username" autocapitalize="off" spellcheck="false" required maxlength="32">
        <p class="field-hint">用于登录页显示和账号识别，首个通行密钥创建后仍可在设置中修改。</p>
      </div>
      <div class="field">
        <label class="field-label" for="setupCode">一次性初始化码</label>
        <input class="input" id="setupCode" name="code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="从服务器终端获取的初始化码" required maxlength="128">
        <p class="field-hint">在部署主机执行 <code>npm run cli -- bootstrap</code> 获取，仅可使用一次。</p>
      </div>
      <button class="btn btn-primary btn-block btn-lg auth-submit" type="submit">
        ${icon('shieldCheck', 18)}<span>创建通行密钥并进入</span>${icon('arrowRight', 17, 'arrow')}
      </button>
      <p class="auth-footnote">之后登录只使用通行密钥。通行密钥全部丢失时，可在服务器上运行 <code>npm run cli -- reset-admin</code> 重新开始。</p>
    </form>`;
  const form = $('#setupForm', card);
  form.addEventListener('submit', handleSetupSubmit);
  if (!passkeySupported()) setFormAlert($('#setupAlert', card), '当前浏览器不支持通行密钥（WebAuthn），请更换浏览器后重试。', 'warning');
  window.setTimeout(() => { try { form.querySelector('[name="code"]')?.focus({ preventScroll: true }); } catch { /* no-op */ } }, 60);
}

async function handleSetupSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const alertBox = $('#setupAlert', form);
  const submit = form.querySelector('button[type="submit"]');
  const parsedUsername = cleanAdminUsername(form.querySelector('[name="username"]')?.value);
  if (parsedUsername.error) {
    setFormAlert(alertBox, parsedUsername.error);
    form.querySelector('[name="username"]')?.focus();
    return;
  }
  const code = String(form.querySelector('[name="code"]')?.value || '').trim();
  if (!code) { setFormAlert(alertBox, '请输入一次性初始化码。'); form.querySelector('[name="code"]')?.focus(); return; }
  if (!passkeySupported()) { setFormAlert(alertBox, '当前浏览器不支持通行密钥（WebAuthn），请更换浏览器后重试。'); return; }
  setFormAlert(alertBox, '');
  setBusy(submit, true, '等待创建通行密钥…');
  try {
    const options = await api('/admin/api/setup/passkey/options', {
      method: 'POST', body: { code, username: parsedUsername.username },
    });
    let credential;
    try { credential = await navigator.credentials.create(creationOptionsToPublicKey(options.options)); }
    catch (error) { throw new UiError(passkeyErrorMessage(error), 0, error?.name || 'passkey_cancelled'); }
    if (!credential) throw new UiError('已取消通行密钥注册。', 0, 'passkey_cancelled');
    const data = await api('/admin/api/setup/passkey/verify', {
      method: 'POST', body: { flowId: options.flowId, response: registrationCredentialJSON(credential) },
    });
    if (submit?.isConnected) setBusy(submit, false);
    finishSignIn(data, { toast: '通行密钥已创建，欢迎使用 DSH Relay Server。' });
  } catch (error) {
    if (submit?.isConnected) setBusy(submit, false);
    if (error?.status === 409 && error?.code === 'already-setup') {
      showToast('已经初始化，请直接登录。', 'info');
      await boot();
      return;
    }
    setFormAlert(alertBox, error?.message || '初始化失败，请稍后重试。');
    if (submit?.isConnected) form.querySelector('[name="code"]')?.focus();
  }
}

function renderAuthError(error) {
  showAuthShell();
  const card = $('#authCard');
  if (!card) return;
  card.className = 'auth-card';
  card.innerHTML = `
    <div class="auth-card-head">
      <span class="auth-card-error-icon">${icon('wifiOff', 22)}</span>
      <p class="auth-card-eyebrow">Connection problem</p>
      <h2>暂时无法连接</h2>
      <p class="auth-card-sub">${esc(error?.message || '无法连接到中继服务。')} 请确认服务正在运行，并检查当前网络后重试。</p>
    </div>
    <div class="auth-form">
      <button type="button" class="btn btn-primary btn-block btn-lg auth-submit" data-action="retry-boot">${icon('refresh', 17)}<span>重新连接</span></button>
    </div>
    <p class="auth-footnote">如果你正在配置反向代理，请确认应用页面与 /admin/api/ 均已正确转发。</p>`;
}

async function rawBootstrap() {
  let res;
  try {
    res = await fetch('/admin/api/bootstrap-state', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
  } catch {
    throw new UiError('无法连接到中继服务，请检查网络或服务状态。', 0, 'network');
  }
  const data = await parseResponse(res);
  if (!res.ok || !data || typeof data !== 'object') {
    throw new UiError((data && data.message) || `无法获取 DSH Relay Server 状态（HTTP ${res.status}）。`, res.status, 'bootstrap_failed');
  }
  return data;
}

async function boot() {
  const bootEl = $('#bootScreen');
  if (bootEl) bootEl.hidden = false;
  const authEl = $('#authView'); if (authEl) authEl.hidden = true;
  const shellEl = $('#appShell'); if (shellEl) shellEl.hidden = true;
  state.authenticated = false;
  state.expiring = false;
  state.modal = null;
  try {
    const embedded = takeEmbeddedBoot();
    if (embedded) {
      state.boot = embedded;
      setAuthVersion(embedded.version);
      if (embedded.setupRequired === true) {
        renderSetup();
        return;
      }
      if (embedded.authenticated === true && typeof embedded.csrf === 'string' && embedded.csrf !== '') {
        const next = safeNextPath();
        if (next) history.replaceState(null, '', next);
        normalizeAppLocation();
        enterAdmin({
          csrf: embedded.csrf,
          passkeyCount: embedded.passkeyCount,
          username: embedded.username,
          role: embedded.role,
        });
        return;
      }
      if (embedded.authenticated === false) {
        renderLogin(readSessionNotice());
        return;
      }
    }
    const info = await rawBootstrap();
    state.boot = info;
    setAuthVersion(info.version);
    if (info.setupRequired) {
      renderSetup();
      return;
    }
    if (info.authenticated) {
      const next = safeNextPath();
      if (next) history.replaceState(null, '', next);
      normalizeAppLocation();
      try {
        const me = await api('/admin/api/me', { quietAuth: true });
        enterAdmin(me);
        return;
      } catch (error) {
        if (error?.status !== 401) throw error;
      }
    }
    renderLogin(readSessionNotice());
  } catch (error) {
    renderAuthError(error);
  }
}

function enterAdmin(me) {
  state.authenticated = true;
  state.expiring = false;
  state.csrf = String(me?.csrf || '');
  state.passkeyCount = Number(me?.passkeyCount) || 0;
  state.username = String(me?.username || state.username || '');
  state.role = String(me?.role || state.role || 'admin');
  if (state.username) state.boot = { ...(state.boot || {}), username: state.username };
  if (!state.csrf) {
    expireSession('登录状态已失效，请重新登录。');
    return;
  }
  revealAppShell();
  updateSidebarMeta();
  normalizeAppLocation();
  connectLive();
  void handleRoute({ initial: true });
}

/* --------------------------------------------------------------------------
   Sidebar, top bar, navigation and live connection
   -------------------------------------------------------------------------- */

function openNav() {
  document.body.classList.add('nav-open');
  const menuBtn = $('#menuBtn');
  if (menuBtn) menuBtn.setAttribute('aria-expanded', 'true');
  window.setTimeout(() => { try { $('#sidebarClose')?.focus({ preventScroll: true }); } catch { /* no-op */ } }, 120);
}

function closeNav() {
  if (!document.body.classList.contains('nav-open')) return;
  document.body.classList.remove('nav-open');
  const menuBtn = $('#menuBtn');
  if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
}

function updateSidebarMeta() {
  const ov = state.overview;
  const sideUrl = $('#sideUrl');
  const sideVersion = $('#sideVersion');
  if (sideUrl) sideUrl.textContent = String(ov?.publicUrl || state.boot?.publicUrl || '—');
  if (sideVersion) sideVersion.textContent = `v${String(ov?.version || state.boot?.version || '—')}`;
  const instanceCount = $('#navInstanceCount');
  if (instanceCount) {
    const total = num(ov?.counts?.instances);
    const online = num(ov?.counts?.instancesOnline);
    instanceCount.textContent = `${online}/${total}`;
    instanceCount.hidden = total <= 0;
    instanceCount.title = `${online} 个在线，共 ${total} 个实例`;
  }
  const linkCount = $('#navLinkCount');
  if (linkCount) {
    const active = num(ov?.counts?.linksActive);
    linkCount.textContent = String(active);
    linkCount.hidden = active <= 0;
    linkCount.title = `${active} 条已启用的会话链接`;
  }
  if (!ov && state.boot?.version) setAuthVersion(state.boot.version);
}

function updateLastUpdated() {
  const el = $('#lastUpdated');
  if (!el) return;
  el.textContent = state.lastUpdated ? `更新于 ${fmtClock(state.lastUpdated)}` : '';
  el.title = state.lastUpdated ? `最近同步：${fmtFull(state.lastUpdated)}` : '';
}

function applyOverviewMeta(overview) {
  if (!isObj(overview)) return;
  state.overview = overview;
  state.lastUpdated = Date.now();
  if (overview.admin && typeof overview.admin.passkeyCount === 'number') state.passkeyCount = overview.admin.passkeyCount;
  if (overview.admin && typeof overview.admin.username === 'string' && overview.admin.username) {
    state.username = overview.admin.username;
    state.boot = { ...(state.boot || {}), username: overview.admin.username };
  }
  if (overview.version || overview.publicUrl) {
    state.boot = { ...(state.boot || {}), version: overview.version || state.boot?.version, publicUrl: overview.publicUrl || state.boot?.publicUrl };
  }
  updateSidebarMeta();
  updateLastUpdated();
}

function setLiveState(status) {
  state.live.status = status;
  const pill = $('#livePill');
  const text = $('#liveText');
  const labels = { connected: '实时同步', connecting: '正在连接', reconnecting: '重连中' };
  if (pill) {
    pill.dataset.state = status;
    pill.setAttribute('aria-label', `${labels[status] || status}，点击刷新数据`);
    pill.title = status === 'connected' ? '实时连接正常，点击刷新数据' : '实时连接暂时中断，点击重试并刷新数据';
  }
  if (text) text.textContent = labels[status] || status;
}

function clearLiveTimers() {
  if (state.live.reconnectTimer) { window.clearTimeout(state.live.reconnectTimer); state.live.reconnectTimer = null; }
  if (state.live.pingTimer) { window.clearInterval(state.live.pingTimer); state.live.pingTimer = null; }
}

function disconnectLive() {
  clearLiveTimers();
  const ws = state.live.ws;
  state.live.ws = null;
  if (ws) {
    ws.onopen = null; ws.onmessage = null; ws.onerror = null; ws.onclose = null;
    try { ws.close(); } catch { /* already closed */ }
  }
}

function scheduleReconnect() {
  if (!state.authenticated) return;
  if (state.live.reconnectTimer) window.clearTimeout(state.live.reconnectTimer);
  const delay = Math.min(20000, 1000 * (2 ** Math.min(state.live.retry, 4))) + Math.round(Math.random() * 320);
  state.live.retry += 1;
  state.live.reconnectTimer = window.setTimeout(() => {
    state.live.reconnectTimer = null;
    if (state.authenticated) connectLive();
  }, delay);
}

function connectLive() {
  if (!state.authenticated) return;
  clearLiveTimers();
  const previous = state.live.ws;
  if (previous) {
    previous.onopen = null; previous.onmessage = null; previous.onerror = null; previous.onclose = null;
    try { previous.close(); } catch { /* no-op */ }
  }
  setLiveState(state.live.retry > 0 ? 'reconnecting' : 'connecting');
  let ws;
  try {
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${scheme}//${location.host}/admin/api/live`);
  } catch {
    scheduleReconnect();
    return;
  }
  state.live.ws = ws;
  ws.onopen = () => {
    if (state.live.ws !== ws) return;
    state.live.retry = 0;
    setLiveState('connected');
    if (state.live.pingTimer) window.clearInterval(state.live.pingTimer);
    state.live.pingTimer = window.setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify({ type: 'ping' })); } catch { /* no-op */ }
      }
    }, 20000);
  };
  ws.onmessage = (event) => {
    if (state.live.ws !== ws) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    handleLiveMessage(message);
  };
  ws.onerror = () => { /* onclose schedules reconnect */ };
  ws.onclose = () => {
    if (state.live.ws !== ws) return;
    state.live.ws = null;
    if (state.live.pingTimer) { window.clearInterval(state.live.pingTimer); state.live.pingTimer = null; }
    if (!state.authenticated) return;
    setLiveState('reconnecting');
    scheduleReconnect();
    api('/admin/api/me', { quietAuth: false }).then((me) => {
      if (!state.authenticated) return;
      if (me && typeof me.csrf === 'string' && me.csrf) state.csrf = me.csrf;
    }).catch(() => { /* network failure: backoff handles it; auth failure redirects */ });
  };
}

function canLiveRerender() {
  if (state.modal) return false;
  const active = document.activeElement;
  if (active && active !== document.body) {
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) return false;
  }
  return true;
}

function handleLiveMessage(message) {
  if (!isObj(message)) return;
  if (message.type === 'overview' && isObj(message.data)) {
    if (message.admin && typeof message.admin.csrf === 'string' && message.admin.csrf) state.csrf = message.admin.csrf;
    const fingerprint = overviewFingerprint(message.data);
    const changed = fingerprint !== state.lastLiveFp;
    state.lastLiveFp = fingerprint;
    const beforeInstances = asArray(state.instances).map((item) => `${item.id}:${item.online ? 1 : 0}:${item.plugin_version || ''}`).join('|');
    applyOverviewMeta(message.data);
    if (Array.isArray(message.data.instances)) state.instances = message.data.instances;
    if (Array.isArray(message.data.links)) state.links = message.data.links;
    const afterInstances = asArray(state.instances).map((item) => `${item.id}:${item.online ? 1 : 0}:${item.plugin_version || ''}`).join('|');
    if (beforeInstances !== afterInstances) scheduleDirectoryRefresh();
    if (!state.authenticated || state.viewLoading) return;
    const view = state.currentView;
    if ((view === 'instances' || view === 'links') && canLiveRerender()) {
      renderCurrentView();
    } else if ((view === 'sessions' || view === 'newSession') && changed && canLiveRerender()) {
      renderCurrentView();
    } else if (view === 'audit' && changed) {
      scheduleAuditLiveRefresh();
    } else if (view === 'settings' && changed) {
      updateSettingsBadges();
    } else if (view === 'session' && changed) {
      renderSidebarDirectory();
    }
  } else if (message.type === 'pong') {
    // Keepalive acknowledgement; nothing to render.
  }
}

function updateSettingsBadges() {
  const accountBadge = $('#settingsAccountBadge');
  if (accountBadge) accountBadge.textContent = `账号 ${state.username} · 管理员`;
  const badge = $('#settingsPasskeyBadge');
  if (!badge) return;
  badge.className = `status-pill ${state.passkeyCount > 0 ? 'tone-online' : 'tone-offline'}`;
  badge.textContent = `${state.passkeyCount} 个通行密钥`;
}

let sessionModulePromise = null;

function getSessionModule() {
  if (!sessionModulePromise) {
    const versioned = state.boot && state.boot.assets && typeof state.boot.assets.session === 'string'
      ? state.boot.assets.session
      : '';
    sessionModulePromise = import(versioned || '/relay/assets/session.js');
  }
  return sessionModulePromise;
}

function parseAppRoute() {
  let path = location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/admin') path = '/';
  else if (path.startsWith('/admin/')) {
    const rest = path.slice('/admin/'.length);
    path = rest ? `/${rest}` : '/';
  }
  if (path === '/sessions') path = '/';
  const tokenMatch = /^\/s(?:\/([^/]*))?$/.exec(path);
  if (tokenMatch) {
    let token = tokenMatch[1] ?? '';
    try { token = decodeURIComponent(token); } catch { /* keep raw */ }
    return { name: 'session', token: normalizeSessionToken(token) };
  }
  if (path === '/') return { name: 'sessions' };
  if (PATH_VIEWS[path]) return { name: PATH_VIEWS[path] };
  return { name: 'sessions', unknown: true };
}

async function navigate(target, { replace = false } = {}) {
  if (typeof target !== 'string' || !target.startsWith('/') || target.startsWith('//')) return;
  let url;
  try { url = new URL(target, location.origin); } catch { return; }
  if (url.origin !== location.origin) return;
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (replace) history.replaceState(null, '', next);
  else history.pushState(null, '', next);
  await handleRoute();
}

function updateNav(view) {
  $all('.nav-link').forEach((link) => {
    const active = link.dataset.view === view;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  });
  const sessionTitleLink = $('#sideSessionsTitle');
  if (sessionTitleLink) sessionTitleLink.classList.toggle('active', view === 'session' || view === 'sessions' || view === 'newSession');
  if (view === 'session') {
    const section = $('#topbarSection');
    if (section) section.textContent = state.activeSession?.instanceLabel || '会话';
    return;
  }
  const meta = VIEW_META[view] || VIEW_META.sessions;
  const section = $('#topbarSection');
  const title = $('#topbarTitle');
  if (section) section.textContent = meta.title;
  if (title) title.textContent = meta.title;
  document.title = `${meta.title} · DSH Relay Server`;
}

function applySessionChrome(active) {
  const stylesheet = $('#sessionStylesheet');
  if (stylesheet) stylesheet.media = active ? 'all' : 'not all';
  document.body.classList.toggle('relay-body', active);
  document.body.classList.toggle('session-active', active);
  const viewRoot = $('#viewRoot');
  const sessionView = $('#sessionView');
  if (viewRoot) viewRoot.hidden = active;
  if (sessionView) sessionView.hidden = !active;
  const livePill = $('#livePill');
  const statusPill = $('#statusPill');
  const lastUpdated = $('#lastUpdated');
  const topbarTitle = $('#topbarTitle');
  const sessionTitle = $('#sessionTitle');
  const kicker = $('#topbarKicker');
  if (livePill) livePill.hidden = active;
  if (statusPill) statusPill.hidden = !active;
  if (lastUpdated) lastUpdated.hidden = active;
  if (topbarTitle) topbarTitle.hidden = active;
  if (sessionTitle) sessionTitle.hidden = !active;
  if (kicker) kicker.textContent = 'DSH Relay Server';
}

function leaveSessionRoute() {
  const wasSession = state.currentView === 'session' || Boolean(state.currentToken);
  if (!wasSession) return;
  if (state.sessionApi) state.sessionApi.unmountSession();
  state.currentToken = '';
  state.activeSession = null;
  applySessionChrome(false);
}

async function enterSessionRoute(token, seq) {
  if (state.currentView === 'session' && state.currentToken === token && state.sessionApi?.mountedSession?.()) return;
  state.currentView = 'session';
  state.currentToken = token;
  state.activeSession = null;
  state.viewError = null;
  state.viewLoading = false;
  updateNav('session');
  let moduleApi;
  try {
    moduleApi = await getSessionModule();
  } catch (error) {
    if (seq !== state.routeSeq) return;
    showToast(error?.message || '无法加载会话页面，请刷新后重试。', 'error');
    return;
  }
  if (seq !== state.routeSeq || state.currentToken !== token || state.currentView !== 'session') return;
  state.sessionApi = moduleApi;
  applySessionChrome(true);
  moduleApi.mountSession(token);
  renderSidebarDirectory();
}

async function handleRoute({ initial = false } = {}) {
  if (!state.authenticated) return;
  closeNav();
  const seq = ++state.routeSeq;
  const route = parseAppRoute();
  if (route.name === 'session') {
    await enterSessionRoute(route.token, seq);
    return;
  }
  leaveSessionRoute();
  if (route.unknown) {
    history.replaceState(null, '', '/');
    route.name = 'sessions';
  }
  if (route.name === 'newSession') {
    let params;
    try { params = new URLSearchParams(location.search); } catch { params = new URLSearchParams(); }
    const wantedInstance = String(params.get('instance') || '');
    const wantedWorkspace = String(params.get('workspace') || '');
    if (wantedInstance && wantedInstance !== state.directory.instanceId) {
      state.directory.instanceId = wantedInstance;
      state.directory.workspaceId = '';
      state.directory.workspaceQuery = '';
      state.directory.catalog = null;
      state.directory.error = '';
      state.creation.instanceId = '';
    }
    if (wantedWorkspace) {
      state.directory.workspaceId = wantedWorkspace;
      state.directory.workspaceQuery = '';
    }
  }
  if (!initial && route.name === state.currentView) {
    updateNav(route.name);
    if (route.name === 'newSession') {
      state.creation.error = '';
      await loadView('newSession', { skeleton: false });
    }
    return;
  }
  state.currentView = route.name;
  state.currentToken = '';
  state.viewError = null;
  state.viewLoading = false;
  if (route.name === 'newSession') state.creation.error = '';
  updateNav(route.name);
  renderSidebarDirectory();
  if (route.name === 'sessions' || route.name === 'newSession') {
    await loadView(route.name, { skeleton: true });
  } else {
    await loadView(route.name, { skeleton: true });
    if (seq === state.routeSeq && state.authenticated) void loadDirectory();
  }
}

function handleSessionInfo(event) {
  if (state.currentView !== 'session') return;
  const detail = event.detail && typeof event.detail === 'object' ? event.detail : null;
  if (!detail || detail.token !== state.currentToken) return;
  const previous = state.activeSession || {};
  state.activeSession = {
    ...previous,
    token: detail.token,
    title: typeof detail.title === 'string' && detail.title ? detail.title : previous.title,
    sessionId: typeof detail.sessionId === 'string' && detail.sessionId ? detail.sessionId : previous.sessionId,
    instanceId: typeof detail.instanceId === 'string' && detail.instanceId ? detail.instanceId : previous.instanceId,
    instanceLabel: typeof detail.instanceLabel === 'string' ? detail.instanceLabel : previous.instanceLabel,
  };
  const section = $('#topbarSection');
  if (section) section.textContent = state.activeSession.instanceLabel || '会话';
  renderSidebarDirectory();
  if (state.activeSession.instanceId && state.activeSession.instanceId !== state.directory.instanceId) {
    state.directory.instanceId = state.activeSession.instanceId;
    state.directory.workspaceId = '';
    state.directory.workspaceQuery = '';
    state.directory.catalog = null;
    state.directory.error = '';
    renderDirectorySurfaces();
    void loadDirectory();
  } else if (state.activeSession.instanceId && !state.directory.catalog && !state.directory.loading) {
    void loadDirectory();
  }
}

/* --------------------------------------------------------------------------
   View loading, skeletons and errors
   -------------------------------------------------------------------------- */

function skeletonLine(width = '100%', height = 12) {
  return `<span class="skeleton skel-line" style="display:block;width:${esc(width)};height:${Number(height)}px"></span>`;
}

function renderSkeleton(view) {
  const meta = VIEW_META[view] || VIEW_META.sessions;
  if (view === 'overview') {
    return `
      <div class="skeleton-page" aria-busy="true" aria-label="正在加载概览">
        <div class="skeleton skel-hero"></div>
        <div class="skel-cards">
          <div class="skeleton skel-card"></div><div class="skeleton skel-card"></div>
          <div class="skeleton skel-card"></div><div class="skeleton skel-card"></div>
        </div>
        <div class="overview-layout">
          <div class="overview-col"><div class="skeleton skel-panel"></div><div class="skeleton" style="height:220px;border-radius:22px"></div></div>
          <div class="overview-col"><div class="skeleton" style="height:330px;border-radius:22px"></div><div class="skeleton" style="height:190px;border-radius:22px"></div></div>
        </div>
      </div>`;
  }
  return `
    <div class="view-head">
      <div class="view-head-copy">
        <p class="eyebrow">${esc(meta.kicker)}</p>
        <h1>${esc(meta.title)}</h1>
        <p>${esc(meta.desc)}</p>
      </div>
    </div>
    <div class="skeleton-page" aria-busy="true" aria-label="正在加载${esc(meta.title)}">
      <div class="skeleton" style="height:60px;border-radius:18px;margin-bottom:18px"></div>
      <div class="panel" style="overflow:hidden">
        <div class="skel-row"><span class="skeleton"></span><div>${skeletonLine('42%', 13)}${skeletonLine('26%', 10)}</div><span class="skeleton" style="width:68px;height:22px;border-radius:999px"></span></div>
        <div class="skel-row"><span class="skeleton"></span><div>${skeletonLine('54%', 13)}${skeletonLine('30%', 10)}</div><span class="skeleton" style="width:68px;height:22px;border-radius:999px"></span></div>
        <div class="skel-row"><span class="skeleton"></span><div>${skeletonLine('35%', 13)}${skeletonLine('22%', 10)}</div><span class="skeleton" style="width:68px;height:22px;border-radius:999px"></span></div>
        <div class="skel-row"><span class="skeleton"></span><div>${skeletonLine('48%', 13)}${skeletonLine('28%', 10)}</div><span class="skeleton" style="width:68px;height:22px;border-radius:999px"></span></div>
      </div>
    </div>`;
}

function renderViewError(view, error) {
  const meta = VIEW_META[view] || VIEW_META.sessions;
  return `
    <div class="view-head">
      <div class="view-head-copy">
        <p class="eyebrow">${esc(meta.kicker)}</p>
        <h1>${esc(meta.title)}</h1>
        <p>${esc(meta.desc)}</p>
      </div>
    </div>
    <div class="panel">
      <div class="empty-state">
        <span class="empty-icon orange">${icon('wifiOff', 25)}</span>
        <h3>数据加载失败</h3>
        <p>${esc(error || '暂时无法获取数据，请稍后重试。')}</p>
        <button type="button" class="btn btn-primary btn-sm" data-action="retry-view">${icon('refresh', 15)}<span>重新加载</span></button>
      </div>
    </div>`;
}

function directoryInstances() {
  return asArray(state.instances).length > 0 ? asArray(state.instances) : asArray(state.overview?.instances);
}

function activeDirectoryInstances() {
  return directoryInstances().filter((item) => item && item.status !== 'revoked');
}

function directorySessionTitle(session) {
  return String(session?.title || '').trim() || '未命名会话';
}

function directorySessionMeta(session) {
  const bits = [];
  if (session.running) bits.push('运行中');
  else if (session.blank) bits.push('新会话');
  if (session.updatedAt) bits.push(`更新于 ${fmtShort(session.updatedAt)}`);
  return bits.join(' · ') || '已有会话';
}

function searchTokens(query) {
  return String(query ?? '').normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesSearchText(text, tokens) {
  if (tokens.length === 0) return true;
  const haystack = String(text ?? '').normalize('NFKC').toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function directoryWorkspaceTitle(workspace) {
  return String(workspace?.title || '').trim() || String(workspace?.path || '').trim() || '未命名工作区';
}

function workspaceMatchesQuery(workspace, query) {
  return matchesSearchText(`${workspace?.title || ''}\n${workspace?.path || ''}\n${workspace?.id || ''}`, searchTokens(query));
}

function flattenDirectorySessions(catalog) {
  const sessions = [];
  const seen = new Set();
  for (const workspace of asArray(catalog?.workspaces)) {
    for (const session of asArray(workspace.sessions)) {
      const sessionId = String(session?.sessionId || '');
      if (!sessionId || seen.has(sessionId)) continue;
      seen.add(sessionId);
      sessions.push({
        ...session,
        workspaceId: String(workspace?.id || ''),
        workspaceTitle: directoryWorkspaceTitle(workspace),
      });
    }
  }
  for (const session of asArray(catalog?.otherSessions)) {
    const sessionId = String(session?.sessionId || '');
    if (!sessionId || seen.has(sessionId)) continue;
    seen.add(sessionId);
    sessions.push({ ...session, workspaceId: '', workspaceTitle: '' });
  }
  sessions.sort((left, right) => {
    const delta = (Number(right.updatedAt) || 0) - (Number(left.updatedAt) || 0);
    if (delta !== 0) return delta;
    return String(left.sessionId || '').localeCompare(String(right.sessionId || ''));
  });
  return sessions;
}

function renderWorkspaceSearchField({ id, value, placeholder, clearAction }) {
  return `<div class="search-box workspace-search">
    ${icon('search', 15)}
    <label class="sr-only" for="${esc(id)}">搜索工作区</label>
    <input class="input" id="${esc(id)}" type="search" value="${esc(value || '')}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false">
    <button type="button" class="search-clear" id="${esc(id)}Clear" data-action="${esc(clearAction)}" aria-label="清除工作区搜索" title="清除搜索" ${String(value || '').trim() ? '' : 'hidden'}>${icon('x', 14)}</button>
  </div>`;
}

function renderDirectoryInstanceCard(instance) {
  const active = instance.id === state.directory.instanceId;
  const versions = [
    instance.plugin_version ? `插件 ${instance.plugin_version}` : '',
    instance.dsh_version ? `DSH ${instance.dsh_version}` : '',
  ].filter(Boolean).join(' · ') || '版本未上报';
  const initial = Array.from(labelOfInstance(instance).trim())[0] || 'D';
  return `<button type="button" class="instance-card ${active ? 'is-active' : ''}" data-action="select-directory-instance" data-id="${esc(instance.id)}" aria-pressed="${active ? 'true' : 'false'}">
    <span class="instance-card-avatar" aria-hidden="true">${esc(initial.toUpperCase())}</span>
    <span class="instance-card-copy">
      <strong title="${esc(labelOfInstance(instance))}">${esc(labelOfInstance(instance))}</strong>
      <span>${esc(versions)}</span>
    </span>
    <span class="instance-card-side">
      <span class="status-pill tone-online">在线</span>
      <span class="instance-card-go">${active ? '已进入' : '进入'}${icon('arrowRight', 12)}</span>
    </span>
  </button>`;
}

function renderRemoteWorkspaceButton(workspace, active) {
  const count = asArray(workspace.sessions).length;
  return `<button type="button" class="remote-workspace ${active ? 'is-active' : ''}" data-action="select-remote-workspace" data-id="${esc(workspace.id)}" aria-pressed="${active ? 'true' : 'false'}">
    <span class="remote-workspace-icon">${icon('folder', 17)}</span>
    <span class="remote-workspace-copy">
      <strong>${esc(directoryWorkspaceTitle(workspace))}</strong>
      <span class="remote-workspace-path" title="${esc(workspace.path || '')}">${esc(workspace.path || '')}</span>
      <span class="remote-workspace-count">${count} 个会话</span>
    </span>
  </button>`;
}

function renderRemoteSessionButton(session, instanceId = state.directory.instanceId) {
  const title = directorySessionTitle(session);
  return `<button type="button" class="remote-session" data-action="open-remote-session" data-instance-id="${esc(instanceId)}" data-session-id="${esc(session.sessionId)}" data-title="${esc(title)}">
    <span class="remote-session-dot ${session.running ? 'is-running' : ''}" aria-hidden="true"></span>
    <span class="remote-session-copy">
      <strong>${esc(title)}</strong>
      <span>${esc(directorySessionMeta(session))}</span>
    </span>
    ${icon('chevronRight', 17)}
  </button>`;
}

function renderDirectoryLoading(label = '') {
  return `<div class="empty-state directory-state" aria-busy="true"><span class="spinner" aria-hidden="true"></span><h3>正在读取${label ? `「${esc(label)}」的` : ''}工作区…</h3><p>工作区与会话目录由在线的 DSH 实例实时提供。</p></div>`;
}

function renderRemoteSessionsColumn(workspace, otherSessions, selectedInstance, query = '') {
  const sessionButtons = workspace ? asArray(workspace.sessions).map((item) => renderRemoteSessionButton(item)).join('') : '';
  if (!workspace) {
    const searching = searchTokens(query).length > 0;
    return `<div class="empty-state"><span class="empty-icon">${icon(searching ? 'search' : 'folder', 24)}</span><h3>${searching ? '没有匹配的工作区' : '选择左侧工作区'}</h3><p>${searching ? '试试工作区名称或路径的其他关键词，或清除搜索查看全部工作区。' : '选中后可以查看该工作区里的会话，或新建一个会话。'}</p>${searching ? '<button type="button" class="btn btn-soft btn-sm" data-action="clear-workspace-search">清除搜索</button>' : ''}</div>`;
  }
  return `<div class="remote-session-head">
      <div class="remote-session-head-copy">
        <p class="remote-kicker">当前工作区</p>
        <h2>${esc(directoryWorkspaceTitle(workspace))}</h2>
        <p class="remote-workspace-path" title="${esc(workspace.path || '')}">${esc(workspace.path || '')}</p>
      </div>
      <button type="button" class="btn btn-primary remote-create-btn" data-action="new-remote-session" data-instance-id="${esc(selectedInstance.id)}" data-workspace-id="${esc(workspace.id)}">${icon('messagePlus', 16)}<span>新建会话</span></button>
    </div>
    <div class="remote-session-list">
      ${sessionButtons || `<div class="remote-session-empty"><strong>这个工作区还没有会话</strong><span>点击「新建会话」选择审查模式与模型，创建一个不带当前上下文的新对话。</span></div>`}
    </div>
    ${otherSessions.length ? `<div class="remote-other">
      <div class="remote-section-head"><div><p class="remote-kicker">未归入工作区</p><h2>其他会话</h2></div><span class="remote-count-pill">${otherSessions.length}</span></div>
      <div class="remote-session-list">${otherSessions.map((item) => renderRemoteSessionButton(item)).join('')}</div>
    </div>` : ''}`;
}

function renderDirectoryBody(selectedInstance) {
  const dir = state.directory;
  const catalog = dir.catalog;
  const workspaces = asArray(catalog?.workspaces);
  const otherSessions = asArray(catalog?.otherSessions);
  if (!selectedInstance.online) {
    return `<div class="empty-state"><span class="empty-icon">${icon('wifiOff', 24)}</span><h3>${esc(labelOfInstance(selectedInstance))} 当前离线</h3><p>离线时无法读取实时的<strong>工作区与会话列表</strong>。已缓存的会话历史仍可从会话链接查看；实例重新上线后这里会自动恢复。</p><button type="button" class="btn btn-primary btn-sm" data-action="refresh-remote">${icon('refresh', 15)}<span>重新检查</span></button></div>`;
  }
  if (dir.error && !catalog) {
    return `<div class="empty-state"><span class="empty-icon orange">${icon('alert', 24)}</span><h3>无法读取工作区</h3><p>${esc(dir.error)}</p><button type="button" class="btn btn-primary btn-sm" data-action="refresh-remote">${icon('refresh', 15)}<span>重试</span></button></div>`;
  }
  if (!catalog) return renderDirectoryLoading(labelOfInstance(selectedInstance));
  const query = String(dir.workspaceQuery || '');
  const searching = searchTokens(query).length > 0;
  const filteredWorkspaces = workspaces.filter((item) => workspaceMatchesQuery(item, query));
  const workspace = filteredWorkspaces.find((item) => item.id === dir.workspaceId) || filteredWorkspaces[0] || null;
  const workspaceButtons = filteredWorkspaces.map((item) => renderRemoteWorkspaceButton(item, workspace?.id === item.id)).join('');
  const workspaceEmpty = searching
    ? `<div class="remote-empty remote-workspace-empty"><strong>没有匹配的工作区</strong><span>试试名称或路径的其他关键词。</span><button type="button" class="link-btn" data-action="clear-workspace-search">清除搜索</button></div>`
    : `<p class="remote-empty">这个实例还没有登记的工作区。<br>在 DSH 中添加并打开一个工作区后，再回到这里刷新。</p>`;
  return `<div class="remote-layout">
    <aside class="remote-workspaces" aria-label="工作区">
      <div class="remote-section-head">
        <div><p class="remote-kicker">工作区</p><h2>选择工作区</h2></div>
        <span class="remote-count-pill" id="remoteWorkspaceCount">${searching ? `${filteredWorkspaces.length}/${workspaces.length}` : workspaces.length}</span>
      </div>
      ${workspaces.length ? renderWorkspaceSearchField({
        id: 'workspaceSearch', value: query, placeholder: '搜索工作区名称或路径', clearAction: 'clear-workspace-search',
      }) : ''}
      <div class="remote-workspace-list" id="remoteWorkspaceList">
        ${workspaceButtons || workspaceEmpty}
      </div>
    </aside>
    <div class="remote-sessions-col" id="remoteSessionsCol">
      ${renderRemoteSessionsColumn(workspace, otherSessions, selectedInstance, query)}
    </div>
  </div>`;
}

function updateRemoteWorkspaceBrowser() {
  const dir = state.directory;
  const selectedInstance = activeDirectoryInstances().find((item) => item.id === dir.instanceId);
  const list = $('#remoteWorkspaceList');
  if (!selectedInstance || !dir.catalog || !list) return;
  const workspaces = asArray(dir.catalog.workspaces);
  const query = String(dir.workspaceQuery || '');
  const searching = searchTokens(query).length > 0;
  const filteredWorkspaces = workspaces.filter((item) => workspaceMatchesQuery(item, query));
  const workspace = filteredWorkspaces.find((item) => item.id === dir.workspaceId) || filteredWorkspaces[0] || null;
  list.innerHTML = filteredWorkspaces.length
    ? filteredWorkspaces.map((item) => renderRemoteWorkspaceButton(item, workspace?.id === item.id)).join('')
    : (searching
      ? `<div class="remote-empty remote-workspace-empty"><strong>没有匹配的工作区</strong><span>试试名称或路径的其他关键词。</span><button type="button" class="link-btn" data-action="clear-workspace-search">清除搜索</button></div>`
      : `<p class="remote-empty">这个实例还没有登记的工作区。<br>在 DSH 中添加并打开一个工作区后，再回到这里刷新。</p>`);
  const count = $('#remoteWorkspaceCount');
  if (count) count.textContent = String(searching ? `${filteredWorkspaces.length}/${workspaces.length}` : workspaces.length);
  const clear = $('#workspaceSearchClear');
  if (clear) clear.hidden = !searching;
  const column = $('#remoteSessionsCol');
  if (column) column.innerHTML = renderRemoteSessionsColumn(workspace, asArray(dir.catalog.otherSessions), selectedInstance, query);
}

function createPermissionChoices(catalog) {
  const permission = catalog?.createOptions?.permission;
  const options = [];
  for (const raw of asArray(permission?.options)) {
    const value = String(raw?.value || '').trim();
    if (!value || value === 'custom' || options.some((item) => item.value === value)) continue;
    const known = PERMISSION_META[value];
    options.push({
      value,
      name: known?.name || String(raw?.name || value),
      description: known?.description || String(raw?.description || ''),
    });
  }
  return {
    available: options.length > 0,
    options,
    autoAvailable: options.some((item) => item.value === 'auto'),
  };
}

function modelChoiceKey(provider, model) {
  return `${encodeURIComponent(String(provider))}/${encodeURIComponent(String(model))}`;
}

function createModelChoices(catalog) {
  const source = catalog?.createOptions?.models;
  const groups = [];
  const choices = [];
  const byKey = new Map();
  for (const rawGroup of asArray(source?.groups)) {
    const groupId = String(rawGroup?.id || '');
    if (!groupId) continue;
    const groupName = String(rawGroup?.name || groupId);
    const models = [];
    for (const rawModel of asArray(rawGroup?.models)) {
      const modelId = String(rawModel?.id || '');
      if (!modelId) continue;
      const key = modelChoiceKey(groupId, modelId);
      if (byKey.has(key)) continue;
      const efforts = asArray(rawModel?.reasoning?.efforts)
        .map((effort) => ({ id: String(effort?.id || ''), name: String(effort?.name || effort?.id || '') }))
        .filter((effort) => effort.id);
      const defaultEffort = String(rawModel?.reasoning?.defaultEffort || '');
      const badge = isObj(rawModel?.badge) && rawModel.badge.text
        ? { text: String(rawModel.badge.text), tone: ['neutral', 'info', 'success', 'warning'].includes(rawModel.badge.tone) ? rawModel.badge.tone : 'neutral' }
        : null;
      const choice = {
        key,
        provider: groupId,
        providerName: groupName,
        model: modelId,
        name: String(rawModel?.name || modelId),
        description: String(rawModel?.description || ''),
        badge,
        efforts,
        defaultEffort: efforts.some((effort) => effort.id === defaultEffort) ? defaultEffort : '',
      };
      choices.push(choice);
      models.push(choice);
      byKey.set(key, choice);
    }
    if (models.length) groups.push({ id: groupId, name: groupName, models });
  }
  return {
    available: Boolean(source),
    groups,
    choices,
    byKey,
    failures: asArray(source?.failures)
      .map((failure) => ({ id: String(failure?.id || ''), name: String(failure?.name || failure?.id || ''), message: String(failure?.message || '') }))
      .filter((failure) => failure.id),
  };
}

function ensureCreationState() {
  const dir = state.directory;
  const catalog = dir.catalog;
  const creation = state.creation;
  if (!catalog) return creation;
  if (creation.instanceId !== dir.instanceId) {
    creation.instanceId = dir.instanceId;
    creation.workspaceQuery = '';
    creation.permissionPreset = '';
    creation.modelKey = '';
    creation.modelQuery = '';
    creation.reasoningEffort = '';
    creation.submitting = false;
    creation.error = '';
  }
  const permission = createPermissionChoices(catalog);
  if (!permission.available || !permission.options.some((item) => item.value === creation.permissionPreset)) {
    creation.permissionPreset = '';
  }
  const models = createModelChoices(catalog);
  if (!models.choices.length) {
    creation.modelKey = '';
    creation.reasoningEffort = '';
  } else if (creation.modelKey && !models.byKey.has(creation.modelKey)) {
    creation.modelKey = '';
    creation.reasoningEffort = '';
  } else if (creation.modelKey) {
    const choice = models.byKey.get(creation.modelKey);
    if (creation.reasoningEffort && !choice.efforts.some((effort) => effort.id === creation.reasoningEffort)) {
      creation.reasoningEffort = choice.defaultEffort || '';
    }
    if (typeof creation.reasoningEffort !== 'string') creation.reasoningEffort = '';
  } else {
    creation.reasoningEffort = '';
  }
  if (!asArray(catalog.workspaces).some((workspace) => workspace.id === dir.workspaceId)) {
    dir.workspaceId = asArray(catalog.workspaces)[0]?.id || '';
  }
  return creation;
}

function creationPermissionWarning(value) {
  if (value === 'danger-full-access') return '完全访问会跳过逐次审批，允许模型读写任意文件并执行命令。请只在信任当前任务时使用。';
  if (value === 'auto') return '自动审查仍可能误放行或误拒绝，并会为每次工具调用额外消耗 Token。';
  return '';
}

function renderCreateWorkspaceSelected(catalog, selectedId) {
  const workspace = asArray(catalog?.workspaces).find((item) => item.id === selectedId);
  if (!workspace) return '<span class="create-selected-label">已选工作区</span><strong>尚未选择</strong>';
  return `<span class="create-selected-label">已选工作区</span><strong>${esc(directoryWorkspaceTitle(workspace))}</strong><span class="remote-workspace-path" title="${esc(workspace.path || '')}">${esc(workspace.path || '')}</span>`;
}

function renderCreateWorkspaceList(catalog, query, selectedId, submitting) {
  const workspaces = asArray(catalog?.workspaces);
  if (!workspaces.length) {
    return '<div class="create-empty"><strong>这个实例还没有登记的工作区</strong><span>在 DSH 中添加并打开一个工作区后，再回到这里刷新。</span></div>';
  }
  const filtered = workspaces.filter((workspace) => workspaceMatchesQuery(workspace, query));
  if (!filtered.length) {
    return '<div class="create-empty"><strong>没有匹配的工作区</strong><span>试试名称或路径的其他关键词。</span><button type="button" class="link-btn" data-action="clear-create-workspace-search">清除搜索</button></div>';
  }
  return filtered.map((workspace) => {
    const selected = workspace.id === selectedId;
    const count = asArray(workspace.sessions).length;
    return `<label class="create-choice create-workspace-choice ${selected ? 'is-selected' : ''}">
      <input type="radio" name="workspaceId" value="${esc(workspace.id)}" ${selected ? 'checked' : ''} ${submitting ? 'disabled' : ''}>
      <span class="create-choice-indicator" aria-hidden="true"></span>
      <span class="create-workspace-icon">${icon('folder', 16)}</span>
      <span class="create-choice-copy">
        <strong>${esc(directoryWorkspaceTitle(workspace))}</strong>
        <span class="remote-workspace-path" title="${esc(workspace.path || '')}">${esc(workspace.path || '')}</span>
        <span class="create-choice-meta">${count} 个会话</span>
      </span>
    </label>`;
  }).join('');
}

function renderCreateModelList(models, query, selectedKey, submitting) {
  if (!models.available) {
    return '<div class="create-empty"><strong>暂不可选择模型</strong><span>当前实例没有提供模型目录；创建后将沿用 DSH 的默认模型。</span></div>';
  }
  if (!models.choices.length) {
    return '<div class="create-empty"><strong>当前实例没有可用模型</strong><span>请先在 DSH 配置模型或登录账号，然后刷新目录。</span></div>';
  }
  const tokens = searchTokens(query);
  const matchingGroups = models.groups
    .map((group) => ({
      ...group,
      models: group.models.filter((choice) => matchesSearchText(`${choice.provider}\n${choice.providerName}\n${choice.model}\n${choice.name}\n${choice.description}`, tokens)),
    }))
    .filter((group) => group.models.length);
  if (!matchingGroups.length) {
    return '<div class="create-empty"><strong>没有匹配的模型</strong><span>试试模型名或提供方名称。</span><button type="button" class="link-btn" data-action="clear-create-model-search">清除搜索</button></div>';
  }
  return matchingGroups.map((group) => `<div class="create-model-group">
    <div class="create-model-provider">${esc(group.name)}</div>
    <div class="create-model-grid">${group.models.map((choice) => {
      const selected = choice.key === selectedKey;
      return `<label class="create-choice create-model-choice ${selected ? 'is-selected' : ''}">
        <input type="radio" name="modelKey" value="${esc(choice.key)}" data-provider="${esc(choice.provider)}" data-model="${esc(choice.model)}" ${selected ? 'checked' : ''} ${submitting ? 'disabled' : ''}>
        <span class="create-choice-indicator" aria-hidden="true"></span>
        <span class="create-choice-copy">
          <strong>${esc(choice.name)}${choice.badge ? `<em class="create-model-badge tone-${esc(choice.badge.tone)}">${esc(choice.badge.text)}</em>` : ''}</strong>
          ${choice.description ? `<span>${esc(choice.description)}</span>` : ''}
        </span>
      </label>`;
    }).join('')}</div>
  </div>`).join('');
}

function renderCreateModelExtras(models, creation) {
  const selected = models.byKey.get(creation.modelKey);
  if (!selected) return '';
  if (!selected.efforts.length) return '<p class="field-hint create-effort-empty">此模型没有可选的推理强度。</p>';
  const options = [];
  if (!selected.defaultEffort) options.push('<option value="">使用模型默认强度</option>');
  for (const effort of selected.efforts) {
    options.push(`<option value="${esc(effort.id)}" ${effort.id === creation.reasoningEffort ? 'selected' : ''}>${esc(effort.name)}</option>`);
  }
  return `<div class="field create-effort-field">
    <label class="field-label" for="createEffortSelect">推理强度</label>
    <select class="input" id="createEffortSelect" name="reasoningEffort" ${creation.submitting ? 'disabled' : ''}>${options.join('')}</select>
    <p class="field-hint">用于这个新会话的后续请求；DSH 也会把它保存为之后新会话的默认模型。</p>
  </div>`;
}

function renderNewSession() {
  const meta = VIEW_META.newSession;
  const dir = state.directory;
  const instances = activeDirectoryInstances();
  const online = instances.filter((item) => item.online);
  const selectedInstance = instances.find((item) => item.id === dir.instanceId) || null;
  const back = `<a class="btn btn-ghost btn-sm" href="/">${icon('arrowRight', 15, 'flip-x')}<span>返回会话</span></a>`;
  const head = `<div class="view-head new-session-head">
    <div class="view-head-copy">
      <p class="eyebrow">${esc(meta.kicker)}</p>
      <h1>${esc(meta.title)}</h1>
      <p>${esc(meta.desc)}</p>
    </div>
    <div class="view-actions">${back}</div>
  </div>`;
  if (!state.instances) {
    return `<div class="new-session-page">${head}<div class="panel"><div class="empty-state"><span class="spinner" aria-hidden="true"></span><h3>正在读取实例…</h3></div></div></div>`;
  }
  if (instances.length === 0) {
    return `<div class="new-session-page">${head}<section class="panel sessions-empty"><div class="empty-state"><span class="empty-icon">${icon('server', 24)}</span><h3>还没有已接入的 DSH 实例</h3><p>先在 DSH 的通知设置里连接中继并完成配对，再回来新建会话。</p><a class="btn btn-primary btn-sm" href="/keys">${icon('key', 15)}<span>生成连接密钥</span></a></div></section></div>`;
  }
  const instanceSelect = `<div class="field create-instance-field">
    <label class="field-label" for="createInstanceSelect">DSH 实例</label>
    <select class="input" id="createInstanceSelect" name="instanceId">
      ${instances.map((item) => `<option value="${esc(item.id)}" ${item.id === dir.instanceId ? 'selected' : ''} ${item.online ? '' : 'disabled'}>${esc(labelOfInstance(item))}${item.online ? '' : ' · 离线'}</option>`).join('')}
    </select>
    <p class="field-hint">工作区、审查模式和模型都由所选实例实时提供。</p>
  </div>`;
  if (!selectedInstance) {
    return `<div class="new-session-page">${head}<section class="panel"><div class="create-page-pad">${instanceSelect}</div><div class="empty-state"><h3>请选择一个 DSH 实例</h3></div></section></div>`;
  }
  if (!selectedInstance.online) {
    return `<div class="new-session-page">${head}<section class="panel"><div class="create-page-pad">${instanceSelect}</div><div class="empty-state"><span class="empty-icon">${icon('wifiOff', 24)}</span><h3>${esc(labelOfInstance(selectedInstance))} 当前离线</h3><p>只有在线实例可以创建会话。请切换在线实例，或等待它重新连接。</p><button type="button" class="btn btn-primary btn-sm" data-action="refresh-directory">${icon('refresh', 15)}<span>重新检查</span></button></div></section></div>`;
  }
  if (dir.error && !dir.catalog) {
    return `<div class="new-session-page">${head}<section class="panel"><div class="create-page-pad">${instanceSelect}</div><div class="empty-state"><span class="empty-icon orange">${icon('alert', 24)}</span><h3>无法读取创建选项</h3><p>${esc(dir.error)}</p><button type="button" class="btn btn-primary btn-sm" data-action="refresh-directory">${icon('refresh', 15)}<span>重试</span></button></div></section></div>`;
  }
  if (!dir.catalog) {
    return `<div class="new-session-page">${head}<section class="panel"><div class="create-page-pad">${instanceSelect}</div><div class="empty-state directory-state" aria-busy="true"><span class="spinner" aria-hidden="true"></span><h3>正在读取工作区、审查模式和模型…</h3><p>这些选项由在线的 DSH 实例实时提供。</p></div></section></div>`;
  }
  ensureCreationState();
  const catalog = dir.catalog;
  const creation = state.creation;
  const workspaces = asArray(catalog.workspaces);
  const selectedWorkspace = workspaces.find((item) => item.id === dir.workspaceId) || null;
  const permission = createPermissionChoices(catalog);
  const models = createModelChoices(catalog);
  const legacyPlugin = !isObj(catalog.createOptions);
  const warning = creationPermissionWarning(creation.permissionPreset);
  const followPermission = creation.permissionPreset === '';
  const followPermissionCard = permission.available
    ? `<label class="create-choice create-permission-choice create-follow-choice ${followPermission ? 'is-selected' : ''}">
        <input type="radio" name="permissionPreset" value="" ${followPermission ? 'checked' : ''} ${creation.submitting ? 'disabled' : ''}>
        <span class="create-choice-indicator" aria-hidden="true"></span>
        <span class="create-choice-copy"><strong>跟随实例默认</strong><span>不覆盖 DSH 为新会话设置的默认权限；已启用「始终自动审查」时沿用自动审查。</span></span>
      </label>`
    : '';
  const permissionCards = permission.options.map((option) => {
    const selected = option.value === creation.permissionPreset;
    return `<label class="create-choice create-permission-choice ${selected ? 'is-selected' : ''}">
      <input type="radio" name="permissionPreset" value="${esc(option.value)}" ${selected ? 'checked' : ''} ${creation.submitting ? 'disabled' : ''}>
      <span class="create-choice-indicator" aria-hidden="true"></span>
      <span class="create-choice-copy"><strong>${esc(option.name)}</strong>${option.description ? `<span>${esc(option.description)}</span>` : ''}</span>
    </label>`;
  }).join('');
  const autoPlaceholder = permission.available && !permission.autoAvailable
    ? `<label class="create-choice create-permission-choice is-disabled">
        <input type="radio" name="permissionPreset" value="auto" disabled>
        <span class="create-choice-indicator" aria-hidden="true"></span>
        <span class="create-choice-copy"><strong>自动审查</strong><span>当前实例未启用自动审查插件；在 DSH 中加载后刷新即可选择。</span></span>
      </label>`
    : '';
  const permissionContent = permission.available
    ? `<div class="create-choice-grid create-permission-grid" role="radiogroup" aria-labelledby="createPermissionHeading">${followPermissionCard}${permissionCards}${autoPlaceholder}</div>
       <div class="create-risk-note" id="createPermissionWarning" ${warning ? '' : 'hidden'}>${warning ? `${icon('alert', 16)}<span>${esc(warning)}</span>` : ''}</div>`
    : `<div class="form-alert warning">${icon('info', 16)}<span>${legacyPlugin ? '当前实例的 dsh-relay 插件版本较旧，暂时无法在创建时选择审查模式。' : '当前 DSH 实例没有提供可用的审查模式目录，创建后将沿用 DSH 默认设置。'}</span></div>`;
  const followModel = creation.modelKey === '';
  const followModelCard = models.available
    ? `<div class="create-model-follow"><label class="create-choice create-model-choice ${followModel ? 'is-selected' : ''}">
        <input type="radio" name="modelKey" value="" ${followModel ? 'checked' : ''} ${creation.submitting ? 'disabled' : ''}>
        <span class="create-choice-indicator" aria-hidden="true"></span>
        <span class="create-choice-copy"><strong>跟随本机排班与默认模型</strong><span>不覆盖 DSH 的模型排班或默认模型；由实例决定新会话使用哪个模型。</span></span>
      </label></div>`
    : '';
  const modelContent = !models.available
    ? `<div class="form-alert warning">${icon('info', 16)}<span>${legacyPlugin ? '当前实例的 dsh-relay 插件版本较旧，暂时无法在创建时选择模型。' : '当前 DSH 实例没有提供模型目录，创建后将沿用 DSH 默认模型。'}</span></div>`
    : `${followModelCard}<div class="create-model-tools">
         <div class="search-box create-search">
           ${icon('search', 15)}
           <label class="sr-only" for="createModelSearch">搜索模型</label>
           <input class="input" id="createModelSearch" type="search" value="${esc(creation.modelQuery || '')}" placeholder="搜索模型或提供方" autocomplete="off" spellcheck="false" ${creation.submitting ? 'disabled' : ''}>
           <button type="button" class="search-clear" id="createModelSearchClear" data-action="clear-create-model-search" aria-label="清除模型搜索" title="清除搜索" ${String(creation.modelQuery || '').trim() ? '' : 'hidden'}>${icon('x', 14)}</button>
         </div>
         <span class="create-choice-meta">${models.choices.length} 个可选模型</span>
       </div>
       <div class="create-model-list" id="createModelList">${renderCreateModelList(models, creation.modelQuery, creation.modelKey, creation.submitting)}</div>
       ${models.failures.length ? `<p class="field-hint create-model-failures">部分提供方暂不可用：${esc(models.failures.map((item) => item.name || item.id).join('、'))}</p>` : ''}
       <div id="createModelExtras">${renderCreateModelExtras(models, creation)}</div>`;
  const formDisabled = creation.submitting;
  return `<div class="new-session-page">
    ${head}
    <form id="createSessionForm" class="create-form" data-form="create-session" novalidate>
      ${legacyPlugin ? `<div class="form-alert warning create-upgrade-note">${icon('info', 16)}<span>当前实例的 dsh-relay 插件不支持创建选项。仍可先选择工作区并创建；把实例插件升级到 0.6.5 或更高版本后刷新，即可选择审查模式与模型。</span></div>` : ''}
      <div class="create-layout">
        <div class="create-column">
          <section class="panel create-card">
            <header class="create-card-head">
              <div><p class="section-kicker">WORKSPACE</p><h2>工作区</h2></div>
              ${instanceSelect}
            </header>
            <div class="create-selected-workspace" id="createWorkspaceSelected">${renderCreateWorkspaceSelected(catalog, dir.workspaceId)}</div>
            ${renderWorkspaceSearchField({
              id: 'createWorkspaceSearch', value: creation.workspaceQuery, placeholder: '搜索工作区名称或路径', clearAction: 'clear-create-workspace-search',
            })}
            <div class="create-workspace-list" id="createWorkspaceList" role="radiogroup" aria-label="工作区">
              ${renderCreateWorkspaceList(catalog, creation.workspaceQuery, dir.workspaceId, creation.submitting)}
            </div>
          </section>
        </div>
        <div class="create-column">
          <section class="panel create-card">
            <header class="create-card-head">
              <div><p class="section-kicker">PERMISSION</p><h2 id="createPermissionHeading">审查模式</h2></div>
            </header>
            <p class="create-card-desc">默认沿用 DSH 的新会话权限；也可以为这次创建显式选择，创建后仍可在 DSH 中切换。</p>
            ${permissionContent}
          </section>
          <section class="panel create-card">
            <header class="create-card-head">
              <div><p class="section-kicker">MODEL</p><h2>模型选择器</h2></div>
            </header>
            <p class="create-card-desc">默认沿用实例的模型排班与默认模型；也可以为这个新会话显式选择模型和推理强度。</p>
            ${modelContent}
          </section>
        </div>
      </div>
      <div id="createFormAlert" class="form-alert create-form-alert" role="alert" ${creation.error ? '' : 'hidden'}>${creation.error ? `${icon('alert', 16)}<span>${esc(creation.error)}</span>` : ''}</div>
      <footer class="create-actions">
        <div class="create-actions-copy">${icon('info', 16)}<span>新会话不携带当前上下文，也不会修改现有会话。${selectedWorkspace ? `创建于「${esc(directoryWorkspaceTitle(selectedWorkspace))}」。` : ''}</span></div>
        <div class="create-actions-buttons">
          <a class="btn btn-ghost" href="/">取消</a>
          <button type="submit" class="btn btn-primary" id="createSubmitBtn" ${formDisabled || !selectedWorkspace ? 'disabled' : ''}>
            ${formDisabled ? '<span class="spinner spinner-sm" aria-hidden="true"></span><span>正在创建…</span>' : `${icon('messagePlus', 16)}<span>创建并进入会话</span>`}
          </button>
        </div>
      </footer>
    </form>
  </div>`;
}

function updateCreateWorkspacePanel() {
  const catalog = state.directory.catalog;
  const creation = state.creation;
  if (!catalog) return;
  const list = $('#createWorkspaceList');
  if (list) list.innerHTML = renderCreateWorkspaceList(catalog, creation.workspaceQuery, state.directory.workspaceId, creation.submitting);
  const selected = $('#createWorkspaceSelected');
  if (selected) selected.innerHTML = renderCreateWorkspaceSelected(catalog, state.directory.workspaceId);
  const clear = $('#createWorkspaceSearchClear');
  if (clear) clear.hidden = !searchTokens(creation.workspaceQuery).length;
  const form = $('#createSessionForm');
  if (form) {
    $all('input[name="workspaceId"]', form).forEach((input) => {
      const label = input.closest('.create-choice');
      if (label) label.classList.toggle('is-selected', input.checked);
    });
  }
}

function updateCreateModelList() {
  const catalog = state.directory.catalog;
  const creation = state.creation;
  const list = $('#createModelList');
  if (!catalog || !list) return;
  const models = createModelChoices(catalog);
  list.innerHTML = renderCreateModelList(models, creation.modelQuery, creation.modelKey, creation.submitting);
  const clear = $('#createModelSearchClear');
  if (clear) clear.hidden = !searchTokens(creation.modelQuery).length;
}

function updateCreateModelSelection() {
  const catalog = state.directory.catalog;
  const creation = state.creation;
  if (!catalog) return;
  const models = createModelChoices(catalog);
  const form = $('#createSessionForm');
  if (form) {
    $all('input[name="modelKey"]', form).forEach((input) => {
      const label = input.closest('.create-choice');
      if (label) label.classList.toggle('is-selected', input.checked);
    });
  }
  const extras = $('#createModelExtras');
  if (extras) extras.innerHTML = renderCreateModelExtras(models, creation);
}

function updateCreatePermissionUi() {
  const creation = state.creation;
  const form = $('#createSessionForm');
  if (form) {
    $all('input[name="permissionPreset"]', form).forEach((input) => {
      const label = input.closest('.create-choice');
      if (label) label.classList.toggle('is-selected', input.checked);
    });
  }
  const warning = creationPermissionWarning(creation.permissionPreset);
  const node = $('#createPermissionWarning');
  if (!node) return;
  node.hidden = !warning;
  node.innerHTML = warning ? `${icon('alert', 16)}<span>${esc(warning)}</span>` : '';
}

async function submitCreateSession(form) {
  const dir = state.directory;
  const catalog = dir.catalog;
  const creation = state.creation;
  if (creation.submitting) return;
  const showError = (message) => {
    creation.error = message;
    renderCurrentView();
    const alertBox = $('#createFormAlert');
    if (alertBox) {
      try { alertBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* no-op */ }
    }
  };
  if (!catalog) {
    showError('会话目录尚未准备好，请稍后重试。');
    return;
  }
  const workspaceId = String(dir.workspaceId || '');
  if (!workspaceId || !asArray(catalog.workspaces).some((workspace) => workspace.id === workspaceId)) {
    showError('请选择一个有效的工作区。');
    return;
  }
  const permission = createPermissionChoices(catalog);
  let permissionPreset = '';
  if (permission.available) {
    const checked = form.querySelector('input[name="permissionPreset"]:checked');
    permissionPreset = String(checked ? checked.value : (creation.permissionPreset || ''));
    if (permissionPreset !== '' && !permission.options.some((option) => option.value === permissionPreset)) {
      showError('请选择一个可用的审查模式。');
      return;
    }
  }
  const models = createModelChoices(catalog);
  let selectedModel = null;
  let reasoningEffort = '';
  if (models.available && models.choices.length > 0) {
    const checked = form.querySelector('input[name="modelKey"]:checked');
    const key = String(checked ? checked.value : (creation.modelKey || ''));
    if (key !== '') {
      selectedModel = models.byKey.get(key) || null;
      if (!selectedModel) {
        showError('请选择一个可用的模型。');
        return;
      }
      const effortSelect = $('#createEffortSelect');
      reasoningEffort = String(effortSelect instanceof HTMLSelectElement ? effortSelect.value : (creation.reasoningEffort || ''));
      if (reasoningEffort && !selectedModel.efforts.some((effort) => effort.id === reasoningEffort)) {
        showError('所选模型不支持这个推理强度，请重新选择。');
        return;
      }
    }
  }
  const body = {
    instanceId: dir.instanceId,
    workspaceId,
    ...(permissionPreset ? { permissionPreset } : {}),
    ...(selectedModel ? {
      model: {
        provider: selectedModel.provider,
        model: selectedModel.model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
      },
    } : {}),
  };
  creation.submitting = true;
  creation.error = '';
  renderCurrentView();
  try {
    const data = await api('/admin/api/remote/create', { method: 'POST', csrf: true, body });
    if (!data?.token) throw new Error('没有取得新会话的链接。');
    state.creation.instanceId = '';
    state.creation.submitting = false;
    state.creation.error = '';
    await navigate(`/s/${encodeURIComponent(data.token)}`);
  } catch (error) {
    state.creation.submitting = false;
    if (error?.isAuth) return;
    showError(error?.message || '无法创建会话，请稍后重试。');
  }
}

function renderSessions() {
  const meta = VIEW_META.sessions;
  const instances = activeDirectoryInstances();
  const online = instances.filter((item) => item.online);
  const offline = instances.filter((item) => !item.online);
  const selected = instances.find((item) => item.id === state.directory.instanceId) || null;
  const summaryText = instances.length === 0 ? '等待实例接入' : `${online.length} 台在线 · ${instances.length} 台已接入`;
  const head = `
    <div class="view-head sessions-head">
      <div class="view-head-copy">
        <p class="eyebrow">${esc(meta.kicker)}</p>
        <h1>${esc(meta.title)}</h1>
        <p>${esc(meta.desc)}</p>
      </div>
      <div class="view-actions">
        <span class="sessions-summary ${online.length ? '' : 'is-empty'}"><i aria-hidden="true"></i>${esc(summaryText)}</span>
        <button type="button" class="btn btn-soft btn-sm" data-action="refresh-directory">${icon('refresh', 15)}<span>刷新目录</span></button>
      </div>
    </div>`;

  if (instances.length === 0) {
    return `<div class="sessions-home">${head}
      <section class="panel sessions-empty">
        <div class="empty-state">
          <span class="empty-icon">${icon('server', 24)}</span>
          <h3>还没有已接入的 DSH 实例</h3>
          <p>生成一次连接密钥，在 DSH 的通知设置里完成配对。实例上线后，这里会显示它的工作区和会话。</p>
          <a class="btn btn-primary btn-sm" href="/keys">${icon('key', 15)}<span>生成连接密钥</span></a>
        </div>
      </section>
    </div>`;
  }

  const picker = `<section class="instance-picker" aria-labelledby="instancePickerTitle">
    <div class="section-line">
      <div class="section-heading"><p class="section-kicker">在线实例</p><h2 id="instancePickerTitle">选择在线实例</h2></div>
      <span class="section-note">只有在线实例可以读取工作区与新建会话</span>
    </div>
    ${online.length
      ? `<div class="instance-cards">${online.map(renderDirectoryInstanceCard).join('')}</div>`
      : `<div class="panel sessions-empty"><div class="empty-state"><span class="empty-icon">${icon('wifiOff', 24)}</span><h3>当前没有在线的 DSH 实例</h3><p>实例重新连接后，这里会自动出现它的工作区和会话。已缓存的会话仍可从会话链接查看。</p><button type="button" class="btn btn-primary btn-sm" data-action="refresh-directory">${icon('refresh', 15)}<span>重新检查</span></button></div></div>`}
    ${offline.length ? `<div class="instance-card-offline"><span class="instance-card-offline-label">离线实例</span>${offline.map((item) => `<span class="instance-offline-chip"><i aria-hidden="true"></i>${esc(labelOfInstance(item))}</span>`).join('')}</div>` : ''}
  </section>`;

  let directory = '';
  if (selected?.online) {
    directory = `<section class="directory-panel" aria-labelledby="directoryPanelTitle">
      <header class="directory-panel-head">
        <div class="directory-panel-copy">
          <p class="section-kicker">工作区与会话</p>
          <h2 id="directoryPanelTitle">${esc(labelOfInstance(selected))}</h2>
          <p>选择工作区，继续已有会话或新建会话。</p>
        </div>
        <div class="directory-panel-meta"><span class="remote-presence is-online"><i aria-hidden="true"></i>在线 · 实时目录</span></div>
      </header>
      ${renderDirectoryBody(selected)}
    </section>`;
  } else if (selected && !selected.online) {
    directory = `<section class="directory-panel" aria-labelledby="directoryPanelTitle">
      <header class="directory-panel-head">
        <div class="directory-panel-copy">
          <p class="section-kicker">工作区与会话</p>
          <h2 id="directoryPanelTitle">${esc(labelOfInstance(selected))}</h2>
        </div>
        <div class="directory-panel-meta"><span class="remote-presence"><i aria-hidden="true"></i>离线</span></div>
      </header>
      ${renderDirectoryBody(selected)}
    </section>`;
  }
  return `<div class="sessions-home">${head}${picker}${directory}</div>`;
}

let directorySeq = 0;
let directoryLiveTimer = 0;

async function loadDirectory({ render = true } = {}) {
  if (!state.authenticated) return false;
  const seq = ++directorySeq;
  state.directory.loading = true;
  state.directory.error = '';
  if (render) renderDirectorySurfaces();
  try {
    const overview = await api('/admin/api/overview');
    if (seq !== directorySeq) return false;
    applyOverviewMeta(overview);
    if (Array.isArray(overview.instances)) state.instances = overview.instances;
    if (Array.isArray(overview.links)) state.links = overview.links;
    const instances = activeDirectoryInstances();
    let chosen = instances.find((item) => item.id === state.directory.instanceId);
    if (!chosen) {
      let preferred = '';
      if (state.currentView === 'sessions' || state.currentView === 'newSession') {
        try { preferred = new URLSearchParams(location.search).get('instance') || ''; } catch { /* ignore */ }
      }
      chosen = instances.find((item) => item.id === preferred)
        || instances.find((item) => item.online)
        || instances[0]
        || null;
      state.directory.instanceId = chosen?.id || '';
      state.directory.workspaceId = '';
      state.directory.workspaceQuery = '';
      state.directory.catalog = null;
    }
    if (!chosen || !chosen.online) {
      state.directory.catalog = null;
      if (chosen) state.directory.error = '这个实例当前离线，暂时无法读取工作区与会话。重新上线后这里会自动恢复。';
    } else {
      try {
        const catalog = await api(`/admin/api/remote/catalog?instanceId=${encodeURIComponent(chosen.id)}`);
        if (seq !== directorySeq) return false;
        if (state.directory.instanceId !== chosen.id) return false;
        state.directory.catalog = catalog;
        const workspaces = asArray(catalog.workspaces);
        if (!workspaces.some((item) => item.id === state.directory.workspaceId)) {
          state.directory.workspaceId = workspaces[0]?.id || '';
        }
      } catch (error) {
        if (seq !== directorySeq) return false;
        if (error?.isAuth) return false;
        state.directory.error = error?.message || '无法读取工作区与会话，请稍后重试。';
      }
    }
  } catch (error) {
    if (seq !== directorySeq) return false;
    if (error?.isAuth) return false;
    state.directory.error = error?.message || '无法读取会话目录，请稍后重试。';
  }
  if (seq !== directorySeq) return false;
  state.directory.loading = false;
  state.directory.loadedOnce = true;
  renderDirectorySurfaces();
  return true;
}

function renderDirectorySurfaces() {
  renderSidebarDirectory();
  if ((state.currentView === 'sessions' || state.currentView === 'newSession') && state.authenticated) renderCurrentView();
}

function scheduleDirectoryRefresh(delay = 360) {
  if (!state.authenticated) return;
  if (directoryLiveTimer) window.clearTimeout(directoryLiveTimer);
  directoryLiveTimer = window.setTimeout(() => {
    directoryLiveTimer = 0;
    if (state.authenticated) void loadDirectory();
  }, delay);
}

async function selectDirectoryInstance(value) {
  if (!value || state.directory.instanceId === value && state.directory.catalog && !state.directory.loading) return;
  const instance = activeDirectoryInstances().find((item) => item.id === value);
  if (!instance) return;
  state.directory.instanceId = value;
  state.directory.workspaceId = '';
  state.directory.workspaceQuery = '';
  state.directory.catalog = null;
  state.directory.error = '';
  if ((state.currentView === 'sessions' && location.pathname === '/') || (state.currentView === 'newSession' && location.pathname === '/new')) {
    history.replaceState(null, '', `${state.currentView === 'newSession' ? '/new' : '/'}?instance=${encodeURIComponent(value)}`);
  }
  await loadDirectory();
}

async function selectRemoteWorkspaceFlow(value) {
  if (!value) return;
  state.directory.workspaceId = value;
  renderCurrentView();
}

async function openRemoteSessionFlow(btn) {
  const sessionId = btn.dataset.sessionId || '';
  const instanceId = btn.dataset.instanceId || state.directory.instanceId;
  if (!sessionId || !instanceId) return;
  if (state.directory.busySessionId) return;
  state.directory.busySessionId = `${instanceId}:${sessionId}`;
  if (btn.classList.contains('side-session')) {
    btn.disabled = true;
    renderSidebarDirectory();
  } else {
    setBusy(btn, true, '正在进入…');
  }
  try {
    const data = await api('/admin/api/remote/open', {
      method: 'POST', csrf: true, body: { instanceId, sessionId, title: btn.dataset.title || '' },
    });
    state.directory.busySessionId = '';
    if (!data?.token) throw new Error('没有取得会话链接。');
    await navigate(`/s/${encodeURIComponent(data.token)}`);
  } catch (error) {
    state.directory.busySessionId = '';
    if (!error?.isAuth) showToast(error?.message || '无法进入会话，请稍后重试。', 'error');
    renderDirectorySurfaces();
  }
}

async function newRemoteSessionFlow(btn) {
  const instanceId = btn?.dataset.instanceId || state.directory.instanceId;
  const workspaceId = btn?.dataset.workspaceId || '';
  const params = new URLSearchParams();
  if (instanceId) params.set('instance', instanceId);
  if (workspaceId) params.set('workspace', workspaceId);
  const query = params.toString();
  await navigate(`/new${query ? `?${query}` : ''}`);
}

function renderSidebarDirectory() {
  const host = $('#sideSessions');
  const select = $('#sideInstanceSelect');
  const onlineCount = $('#sideOnlineCount');
  const instances = activeDirectoryInstances();
  const online = instances.filter((item) => item.online).length;
  if (onlineCount) onlineCount.textContent = instances.length ? `${online} 在线` : '';
  const refreshing = $('[data-action="refresh-directory"]');
  if (refreshing) refreshing.classList.toggle('is-spinning', Boolean(state.directory.loading));
  if (select) {
    const previous = select.value;
    const options = instances.map((item) => `<option value="${esc(item.id)}" ${item.id === state.directory.instanceId ? 'selected' : ''}>${esc(labelOfInstance(item))}${item.online ? '' : ' · 离线'}</option>`).join('');
    select.innerHTML = options || '<option value="">没有可用的实例</option>';
    select.disabled = instances.length === 0;
    const wanted = state.directory.instanceId || previous;
    if (instances.some((item) => item.id === wanted)) select.value = wanted;
  }
  if (!host) return;
  const titleEl = $('#sideSessionsTitle');
  if (titleEl) titleEl.classList.toggle('active', state.currentView === 'sessions' || state.currentView === 'session' || state.currentView === 'newSession');
  if (!state.instances) {
    host.innerHTML = `<div class="side-state"><span class="spinner spinner-xs" aria-hidden="true"></span><span>正在读取会话目录…</span></div>`;
    return;
  }
  if (instances.length === 0) {
    host.innerHTML = `<div class="side-state"><strong>还没有已接入的 DSH 实例</strong><p>生成连接密钥，在 DSH 中完成配对后，这里会出现它的工作区和会话。</p><a class="side-state-action" href="/keys">生成连接密钥</a></div>`;
    return;
  }
  const selected = instances.find((item) => item.id === state.directory.instanceId) || null;
  if (!selected) {
    host.innerHTML = `<div class="side-state"><span>请选择一个 DSH 实例。</span></div>`;
    return;
  }
  if (!selected.online) {
    host.innerHTML = `<div class="side-state"><strong>${esc(labelOfInstance(selected))} 当前离线</strong><p>实例重新上线后，工作区与会话会自动出现在这里。</p><button type="button" class="side-state-action" data-action="refresh-directory">重新检查</button></div>`;
    return;
  }
  if (!state.directory.catalog) {
    host.innerHTML = state.directory.error
      ? `<div class="side-state is-error"><strong>读取会话失败</strong><p>${esc(state.directory.error)}</p><button type="button" class="side-state-action" data-action="refresh-directory">重试</button></div>`
      : `<div class="side-state"><span class="spinner spinner-xs" aria-hidden="true"></span><span>正在读取工作区与会话…</span></div>`;
    return;
  }
  const catalog = state.directory.catalog;
  const current = state.activeSession;
  const sessions = flattenDirectorySessions(catalog);
  const renderSidebarSession = (session) => {
    const title = directorySessionTitle(session);
    const isCurrent = Boolean(current && current.instanceId === selected.id && current.sessionId === session.sessionId);
    const busy = state.directory.busySessionId === `${selected.id}:${session.sessionId}`;
    const meta = [];
    if (session.workspaceTitle) meta.push(session.workspaceTitle);
    meta.push(directorySessionMeta(session));
    return `<button type="button" class="side-session ${isCurrent ? 'is-current' : ''}" data-action="side-open-session" data-instance-id="${esc(selected.id)}" data-session-id="${esc(session.sessionId)}" data-title="${esc(title)}" ${isCurrent ? 'aria-current="true"' : ''} ${busy ? 'disabled' : ''}>
      <span class="side-session-dot ${session.running ? 'is-running' : ''}" aria-hidden="true"></span>
      <span class="side-session-copy">
        <strong>${esc(title)}</strong>
        <span>${esc(busy ? '正在进入…' : meta.join(' · '))}</span>
      </span>
      ${isCurrent ? '<em class="side-session-current">当前</em>' : icon('chevronRight', 13)}
    </button>`;
  };
  if (sessions.length === 0) {
    host.innerHTML = `<div class="side-state"><strong>还没有可显示的会话</strong><p>新建一个会话，它会出现在这里。</p><button type="button" class="side-state-action" data-action="new-remote-session" data-instance-id="${esc(selected.id)}">新建会话</button></div>`;
    return;
  }
  host.innerHTML = `<div class="side-flat-head"><span>所有会话</span><span>${sessions.length} 个 · 最新在前</span></div>
    <div class="side-session-list">${sessions.map(renderSidebarSession).join('')}</div>`;
}

function renderStorage() {
  if (!state.storage) return renderSkeleton('storage');
  const meta = VIEW_META.storage;
  const total = isObj(state.storage.total) ? state.storage.total : {};
  const database = isObj(state.storage.database) ? state.storage.database : {};
  const instances = asArray(state.storage.instances);
  const cacheBytes = num(total.bytes);
  const cacheSessions = num(total.sessions);
  const cacheMessages = num(total.messages);
  const cards = `
    <section class="stats-grid storage-stats" aria-label="会话缓存用量">
      <article class="stat-card accent-mint">
        <span class="stat-icon">${icon('database', 19)}</span>
        <div class="stat-content"><span class="stat-label">会话缓存占用</span><span class="stat-value">${esc(fmtBytes(cacheBytes))}</span><span class="stat-note">relay.sqlite 中的会话快照</span></div>
      </article>
      <article class="stat-card accent-orange">
        <span class="stat-icon">${icon('message', 19)}</span>
        <div class="stat-content"><span class="stat-label">已缓存会话</span><span class="stat-value">${cacheSessions}<small>个</small></span><span class="stat-note">覆盖 ${instances.filter((item) => item.sessionCount > 0).length} 个 DSH 实例</span></div>
      </article>
      <article class="stat-card accent-blue">
        <span class="stat-icon">${icon('layers', 19)}</span>
        <div class="stat-content"><span class="stat-label">已缓存消息</span><span class="stat-value">${cacheMessages}<small>条</small></span><span class="stat-note">用于加速打开与离线查看历史</span></div>
      </article>
      <article class="stat-card accent-gold">
        <span class="stat-icon">${icon('server', 19)}</span>
        <div class="stat-content"><span class="stat-label">数据库文件</span><span class="stat-value">${esc(fmtBytes(num(database.bytes)))}</span><span class="stat-note">含实例、链接、审计与设置</span></div>
      </article>
    </section>`;

  const instanceBlocks = instances.map((instance) => {
    const sessions = asArray(instance.sessions);
    const stateLabel = instance.status === 'revoked' ? '已失效' : instance.online ? '在线' : '离线';
    const stateTone = instance.status === 'revoked' ? 'revoked' : instance.online ? 'online' : 'offline';
    const rows = sessions.map((item) => `
      <div class="storage-session">
        <div class="storage-session-copy">
          <strong>${esc(item.title || 'DSH 会话')}</strong>
          <span class="mono">${esc(item.sessionId)}</span>
          <span>${num(item.messageCount)} 条消息 · 更新于 ${esc(fmtShort(item.updatedAt))}${item.reachedStart ? '' : ' · 含更早记录'}</span>
        </div>
        <span class="storage-session-size">${esc(fmtBytes(item.bytes))}</span>
        <button type="button" class="btn btn-outline-danger btn-sm" data-action="clear-session-cache" data-instance-id="${esc(instance.id)}" data-session-id="${esc(item.sessionId)}" data-title="${esc(item.title || 'DSH 会话')}">${icon('trash', 14)}<span>清除</span></button>
      </div>`).join('');
    return `
      <section class="panel storage-instance" aria-labelledby="storage-${esc(instance.id)}">
        <div class="storage-instance-head">
          <div class="storage-instance-copy">
            <div class="storage-instance-title-row">
              <h2 id="storage-${esc(instance.id)}">${esc(instance.label || '未命名实例')}</h2>
              <span class="status-pill tone-${stateTone}">${stateLabel}</span>
            </div>
            <span class="storage-instance-id mono">${esc(instance.id)}</span>
            <span class="storage-instance-meta">最近缓存 ${instance.lastUpdatedAt ? esc(fmtShort(instance.lastUpdatedAt)) : '尚无'}</span>
          </div>
          <div class="storage-instance-figures">
            <div><strong>${esc(fmtBytes(instance.bytes))}</strong><span>占用</span></div>
            <div><strong>${num(instance.sessionCount)}</strong><span>会话</span></div>
            <div><strong>${num(instance.messageCount)}</strong><span>消息</span></div>
          </div>
          <button type="button" class="btn btn-outline-danger btn-sm" data-action="clear-instance-cache" data-id="${esc(instance.id)}" data-label="${esc(instance.label || '未命名实例')}" ${sessions.length === 0 ? 'disabled' : ''}>${icon('trash', 14)}<span>清除此实例缓存</span></button>
        </div>
        ${rows ? `<div class="storage-session-list">${rows}</div>` : `<p class="storage-empty">这个实例还没有缓存的会话快照。</p>`}
      </section>`;
  }).join('');

  return `
    <div class="view-head">
      <div class="view-head-copy">
        <p class="eyebrow">${esc(meta.kicker)}</p>
        <h1>${esc(meta.title)}</h1>
        <p>${esc(meta.desc)}</p>
      </div>
      <div class="view-actions">
        <button type="button" class="btn btn-outline-danger btn-sm" data-action="clear-all-cache" ${cacheSessions === 0 ? 'disabled' : ''}>${icon('trash', 15)}<span>清除全部缓存</span></button>
      </div>
    </div>
    ${cards}
    <div class="settings-note storage-note">${icon('info', 16)}<p>中继会把每个会话的最新视图与已加载的分页消息保存在服务器 SQLite 中，打开会话时先显示缓存，再在实例在线时实时校正；实例离线时仍可查看已缓存的会话历史。清除缓存不会删除 DSH 中的原始会话，下一次在线同步会重新写入。</p></div>
    <div class="storage-instance-list">
      ${instanceBlocks || `<div class="panel"><div class="empty-state"><span class="empty-icon">${icon('database', 24)}</span><h3>还没有已配对的 DSH 实例</h3><p>完成实例配对后，这里会按实例显示会话缓存的占用。</p></div></div>`}
    </div>`;
}

async function clearStorageCacheFlow(btn, body, dialog) {
  const confirmed = await confirmDialog(dialog);
  if (!confirmed) return;
  setBusy(btn, true, '正在清理…');
  try {
    const data = await api('/admin/api/storage/clear', { method: 'POST', csrf: true, body });
    showToast(`已清理 ${num(data.removed)} 个会话缓存，释放 ${fmtBytes(num(data.bytes))}。`, 'success');
    await loadView('storage', { skeleton: false, quiet: true });
  } catch (error) {
    if (btn?.isConnected) setBusy(btn, false);
    if (!error?.isAuth) showToast(error?.message || '清理缓存失败，请稍后重试。', 'error');
  }
}

async function clearInstanceCacheFlow(btn) {
  const instanceId = btn.dataset.id || '';
  const label = btn.dataset.label || '此实例';
  if (!instanceId) return;
  await clearStorageCacheFlow(btn, { instanceId }, {
    title: '清除这个实例的会话缓存？',
    eyebrow: '清理实例存储',
    message: `将删除实例「<strong>${esc(label)}</strong>」在服务器上的全部会话缓存快照。`,
    confirmText: '清除实例缓存',
    warning: '不会删除 DSH 中的原始会话；实例在线并再次打开会话时会重新缓存。',
  });
}

async function clearSessionCacheFlow(btn) {
  const instanceId = btn.dataset.instanceId || '';
  const sessionId = btn.dataset.sessionId || '';
  const title = btn.dataset.title || '这个会话';
  if (!instanceId || !sessionId) return;
  await clearStorageCacheFlow(btn, { instanceId, sessionId }, {
    title: '清除这个会话的缓存？',
    eyebrow: '清理会话缓存',
    message: `将删除「<strong>${esc(title)}</strong>」的服务器缓存快照。`,
    confirmText: '清除会话缓存',
    warning: 'DSH 中的原始会话不会受影响；实例在线时下次打开该会话会重新写入缓存。',
  });
}

async function clearAllCacheFlow(btn) {
  await clearStorageCacheFlow(btn, { all: true }, {
    title: '清除全部会话缓存？',
    eyebrow: '清理全部存储',
    message: '将删除所有 DSH 实例的会话缓存快照，释放服务器上的相应空间。',
    confirmText: '清除全部缓存',
    warning: '不会影响 DSH 的原始会话、实例配对或会话链接；离线期间将无法查看已清理的历史缓存。',
  });
}

function renderCurrentView() {
  const root = $('#viewRoot');
  if (!root || !state.authenticated) return;
  if (state.currentView === 'session') return;
  if (state.viewLoading) {
    root.innerHTML = renderSkeleton(state.currentView);
    return;
  }
  if (state.viewError && state.currentView !== 'audit') {
    root.innerHTML = renderViewError(state.currentView, state.viewError);
    return;
  }
  switch (state.currentView) {
    case 'sessions': root.innerHTML = renderSessions(); break;
    case 'newSession': root.innerHTML = renderNewSession(); break;
    case 'instances': root.innerHTML = renderInstances(); break;
    case 'keys': root.innerHTML = renderKeys(); break;
    case 'links': root.innerHTML = renderLinks(); break;
    case 'storage': root.innerHTML = renderStorage(); break;
    case 'audit': root.innerHTML = renderAudit(); break;
    case 'settings': root.innerHTML = renderSettings(); break;
    default: root.innerHTML = renderViewError('sessions', '未知页面'); break;
  }
}

async function loadView(view = state.currentView, { skeleton = true, quiet = false } = {}) {
  if (!state.authenticated || view !== state.currentView) return false;
  const seq = ++state.navSeq;
  if (skeleton) {
    state.viewLoading = true;
    state.viewError = null;
    renderCurrentView();
  }
  if (view === 'sessions' || view === 'newSession') {
    const ok = await loadDirectory({ render: false });
    if (seq !== state.navSeq || state.currentView !== view) return true;
    if (!state.authenticated) return false;
    state.viewLoading = false;
    state.viewError = null;
    renderCurrentView();
    return ok;
  }
  try {
    if (view === 'instances') {
      const [data, overview] = await Promise.all([api('/admin/api/instances'), api('/admin/api/overview')]);
      if (seq !== state.navSeq || state.currentView !== view) return true;
      state.instances = Array.isArray(data.instances) ? data.instances : [];
      applyOverviewMeta(overview);
      if (Array.isArray(overview.links)) state.links = overview.links;
    } else if (view === 'keys') {
      const data = await api('/admin/api/keys');
      if (seq !== state.navSeq || state.currentView !== view) return true;
      state.keys = Array.isArray(data.keys) ? data.keys : [];
    } else if (view === 'links') {
      const [data, overview] = await Promise.all([api('/admin/api/links'), api('/admin/api/overview')]);
      if (seq !== state.navSeq || state.currentView !== view) return true;
      state.links = Array.isArray(data.links) ? data.links : [];
      applyOverviewMeta(overview);
      if (Array.isArray(overview.instances)) state.instances = overview.instances;
    } else if (view === 'storage') {
      const [storage, overview] = await Promise.all([api('/admin/api/storage'), api('/admin/api/overview')]);
      if (seq !== state.navSeq || state.currentView !== view) return true;
      state.storage = storage;
      applyOverviewMeta(overview);
    } else if (view === 'settings') {
      const [settings, sessions, overview, passkeys] = await Promise.all([
        api('/admin/api/settings'), api('/admin/api/sessions'), api('/admin/api/overview'), api('/admin/api/passkeys'),
      ]);
      if (seq !== state.navSeq || state.currentView !== view) return true;
      state.settingsData = {
        settings: isObj(settings.settings) ? settings.settings : {},
        sessions: Array.isArray(sessions.sessions) ? sessions.sessions : [],
      };
      state.passkeys = Array.isArray(passkeys.passkeys) ? passkeys.passkeys : [];
      state.passkeyCount = state.passkeys.length;
      applyOverviewMeta(overview);
    } else if (view === 'audit') {
      if (skeleton) {
        state.audit.loading = true;
        state.audit.error = null;
      }
      const ok = await fetchAuditOnly({ quiet });
      if (seq !== state.navSeq || state.currentView !== view) return ok;
      state.viewLoading = false;
      state.viewError = null;
      if (skeleton) renderCurrentView();
      return ok;
    } else {
      return false;
    }
    if (seq !== state.navSeq || state.currentView !== view) return true;
    state.viewLoading = false;
    state.viewError = null;
    renderCurrentView();
    return true;
  } catch (error) {
    if (error?.isAuth) return false;
    if (seq !== state.navSeq || state.currentView !== view) return false;
    const wasLoading = state.viewLoading;
    state.viewLoading = false;
    if (skeleton || wasLoading) {
      state.viewError = error?.message || '加载失败，请稍后重试。';
      renderCurrentView();
    } else if (!quiet) {
      showToast(error?.message || '刷新失败，请稍后重试。', 'error');
    }
    return false;
  }
}

async function refreshAll({ manual = true } = {}) {
  if (!state.authenticated || state.refreshing) return;
  state.refreshing = true;
  const btn = $('#refreshBtn');
  btn?.querySelector('svg')?.classList.add('spin');
  try {
    if (!state.live.ws || state.live.ws.readyState === WebSocket.CLOSED || state.live.ws.readyState === WebSocket.CLOSING) {
      connectLive();
    }
    if (state.currentView === 'session') {
      state.sessionApi?.resyncSession?.();
      void loadDirectory();
      if (manual) showToast('正在重新同步会话', 'info', { duration: 1800 });
      return;
    }
    const ok = await loadView(state.currentView, { skeleton: false, quiet: !manual });
    if (ok && manual) showToast('数据已刷新', 'success', { duration: 2200 });
  } finally {
    state.refreshing = false;
    btn?.querySelector('svg')?.classList.remove('spin');
  }
}

/* --------------------------------------------------------------------------
   Overview
   -------------------------------------------------------------------------- */

function instanceStatus(inst) {
  if (inst?.status === 'revoked') return { label: '已失效', tone: 'revoked' };
  if (inst?.online) return { label: '在线', tone: 'online' };
  return { label: '离线', tone: 'offline' };
}

function renderRecentAuditItem(event) {
  const meta = getAuditMeta(event);
  const cat = auditCategoryClass(meta);
  const context = auditContext(event);
  const metaLine = [actorLabel(event.actor), context].filter(Boolean).join(' · ');
  return `
    <a class="recent-item" href="/audit" title="查看审计日志">
      <span class="audit-mark ${cat}">${icon(auditIconName(meta), 15)}</span>
      <span class="recent-main">
        <span class="recent-title">${esc(meta.label)}</span>
        <span class="recent-meta">${esc(metaLine || event.type || '')}</span>
      </span>
      <span class="recent-time">${relTag(event.at)}</span>
    </a>`;
}

function renderOverview() {
  const ov = state.overview;
  if (!ov) return renderSkeleton('overview');
  const counts = isObj(ov.counts) ? ov.counts : {};
  const sys = isObj(ov.system) ? ov.system : {};
  const db = isObj(sys.database) ? sys.database : {};
  const instances = Array.isArray(ov.instances) ? ov.instances : asArray(state.instances);
  const online = num(counts.instancesOnline);
  const totalInstances = num(counts.instances);
  const notOnline = Math.max(0, totalInstances - online);
  const browserPages = num(counts.browserPages);
  const browserConnections = num(counts.browserConnections);
  const sessionsOnline = num(counts.sessionsOnline);
  const linksActive = num(counts.linksActive);
  const linksTotal = num(counts.links);
  const revokedCount = instances.filter((inst) => inst?.status === 'revoked').length;
  const heapUsed = num(sys.heapUsedBytes);
  const heapTotal = num(sys.heapTotalBytes);
  const memPercent = heapTotal > 0 ? clamp(Math.round((heapUsed / heapTotal) * 100), 0, 100) : 0;
  const publicUrl = String(ov.publicUrl || state.boot?.publicUrl || '');
  const safePublic = safeHttpUrl(publicUrl);
  let publicHost = publicUrl;
  try { publicHost = new URL(publicUrl).host; } catch { /* keep raw */ }
  const dbExists = db.exists !== false;
  const dbBytes = num(db.bytes);
  const dbHealthy = dbExists && dbBytes > 0;
  const shownInstances = instances.slice(0, 6);
  const recent = asArray(state.recentAudit).slice(0, 6);

  const instanceRows = shownInstances.map((inst) => {
    const st = instanceStatus(inst);
    const versionParts = [];
    if (inst.plugin_version) versionParts.push(`plugin ${inst.plugin_version}`);
    if (inst.dsh_version) versionParts.push(`DSH ${inst.dsh_version}`);
    return `
      <tr>
        <td data-label="实例">
          <div class="compact-instance">
            <span class="instance-avatar">${esc((labelOfInstance(inst).trim()[0] || 'D').toUpperCase())}</span>
            <div class="grow">
              <strong title="${esc(labelOfInstance(inst))}">${esc(labelOfInstance(inst))}</strong>
              <span>${esc(shortId(inst.id, 14))}</span>
            </div>
          </div>
        </td>
        <td data-label="状态"><span class="status-pill tone-${st.tone}">${st.label}</span></td>
        <td data-label="版本"><span class="version-row">${versionParts.length ? `<span class="version-pill">${esc(versionParts.join(' · '))}</span>` : '<span class="version-pill empty">版本未上报</span>'}</span></td>
        <td data-label="会话"><span class="cell-count">${num(inst.activeSessions)}<small>会话 · ${num(inst.browserClients)} 页面</small></span></td>
        <td data-label="最近在线">${relTag(inst.last_seen_at, '尚未连接')}</td>
      </tr>`;
  }).join('');

  const instancesTable = shownInstances.length ? `
    <div class="table-scroll">
      <table class="data-table compact-table responsive">
        <thead><tr><th>实例</th><th>状态</th><th>版本</th><th>活跃会话</th><th>最近在线</th></tr></thead>
        <tbody>${instanceRows}</tbody>
      </table>
    </div>` : `
    <div class="empty-state">
      <span class="empty-icon">${icon('server', 25)}</span>
      <h3>还没有 DSH 实例接入</h3>
      <p>生成一枚连接密钥，在 DSH 插件中完成接入。实例上线后，这里会实时显示它的状态。</p>
      <a href="/keys" class="btn btn-primary btn-sm">${icon('plus', 15)}<span>生成连接密钥</span></a>
    </div>`;

  const recentHtml = recent.length ? `<div class="recent-stream">${recent.map(renderRecentAuditItem).join('')}</div>` : `
    <div class="empty-state">
      <span class="empty-icon orange">${icon('activity', 24)}</span>
      <h3>暂无审计事件</h3>
      <p>登录、接入实例或创建链接后，操作记录会出现在这里。</p>
    </div>`;

  return `
    <section class="overview-hero" aria-labelledby="overviewHeroTitle">
      <div class="hero-copy">
        <p class="hero-eyebrow"><span class="signal-dot"></span>实时总览 · NETWORK PULSE</p>
        <h1 class="hero-title" id="overviewHeroTitle">让每一条会话，<br><em>都有回响。</em></h1>
        <p class="hero-lead">中继服务运行中。当前有 ${online} 个 DSH 实例在线，${browserPages} 个浏览器页面正在接收实时更新。</p>
        <div class="hero-actions">
          <a class="btn btn-on-dark" href="/keys">${icon('plus', 16)}<span>生成连接密钥</span></a>
          <a class="btn btn-ghost-on-dark" href="/links"><span>管理会话链接</span>${icon('arrowRight', 15)}</a>
        </div>
        <div class="hero-meta">
          <span>${icon('globe', 12)} ${esc(publicHost || '公开地址未设置')}</span>
          <span>${icon('clock', 12)} 服务运行 ${esc(fmtDuration(ov.uptimeSeconds))}</span>
        </div>
      </div>
      <div class="hero-metrics">
        <div class="hero-main-metric">
          <div class="hero-metric-label"><span>在线 DSH 实例</span><span class="pulse-label"><i></i> LIVE</span></div>
          <div class="hero-num-row"><span class="hero-num">${online}</span><span class="hero-den">/ ${totalInstances}</span></div>
          <p class="hero-num-note"><strong>${online > 0 ? '信号在线，实时同步中' : '等待第一个实例接入'}</strong> · ${notOnline} 个实例未在线${revokedCount ? `（含 ${revokedCount} 个已失效）` : ''}</p>
        </div>
        <div class="hero-submetrics">
          <div class="hero-submetric"><strong>${browserPages}</strong><span>浏览器页面 · ${browserConnections} 个连接</span></div>
          <div class="hero-submetric"><strong>${sessionsOnline}</strong><span>活跃会话 · ${linksActive} 条启用链接</span></div>
        </div>
      </div>
    </section>

    <section class="stats-grid" aria-label="关键指标">
      <article class="stat-card accent-mint">
        <span class="stat-icon">${icon('server', 19)}</span>
        <div class="stat-content">
          <span class="stat-label">DSH 实例</span>
          <span class="stat-value">${online}<small>/ ${totalInstances} 在线</small></span>
          <span class="stat-note">全部接入实例与实时在线数</span>
        </div>
      </article>
      <article class="stat-card accent-orange">
        <span class="stat-icon">${icon('monitor', 19)}</span>
        <div class="stat-content">
          <span class="stat-label">浏览器客户端</span>
          <span class="stat-value">${browserPages}<small>个页面</small></span>
          <span class="stat-note">${browserConnections} 个 WebSocket 连接</span>
        </div>
      </article>
      <article class="stat-card accent-blue">
        <span class="stat-icon">${icon('link', 19)}</span>
        <div class="stat-content">
          <span class="stat-label">活跃会话</span>
          <span class="stat-value">${sessionsOnline}<small>个</small></span>
          <span class="stat-note">启用链接 ${linksActive} / 全部 ${linksTotal}</span>
        </div>
      </article>
      <article class="stat-card accent-gold">
        <span class="stat-icon">${icon('upload', 19)}</span>
        <div class="stat-content">
          <span class="stat-label">临时上传</span>
          <span class="stat-value">${num(counts.uploadsActive)}<small>个进行中</small></span>
          <span class="stat-note">登录会话 ${num(counts.adminSessions)} 个</span>
        </div>
      </article>
    </section>

    <div class="overview-layout">
      <div class="overview-col">
        <section class="panel panel-flush" aria-labelledby="overviewInstancesTitle">
          <div class="panel-head">
            <div class="panel-heading">
              <span class="panel-kicker">CONNECTED INSTANCES</span>
              <h2 class="panel-title" id="overviewInstancesTitle">DSH 实例</h2>
              <p class="panel-sub">${online} 个在线，共 ${totalInstances} 个实例${revokedCount ? ` · ${revokedCount} 个已失效` : ''}</p>
            </div>
            <a class="link-arrow" href="/instances"><span>查看全部</span>${icon('arrowRight', 14)}</a>
          </div>
          <div class="panel-body" style="padding:14px 0 0">${instancesTable}</div>
        </section>

        <section class="panel panel-flush" aria-labelledby="overviewAuditTitle">
          <div class="panel-head">
            <div class="panel-heading">
              <span class="panel-kicker">RECENT ACTIVITY</span>
              <h2 class="panel-title" id="overviewAuditTitle">最近动态</h2>
              <p class="panel-sub">来自中继服务的最新审计事件</p>
            </div>
            <a class="link-arrow" href="/audit"><span>全部日志</span>${icon('arrowRight', 14)}</a>
          </div>
          <div class="panel-body" style="padding:14px 0 6px">${recentHtml}</div>
        </section>
      </div>

      <div class="overview-col overview-col-right">
        <section class="panel system-panel" aria-labelledby="systemPanelTitle">
          <div class="panel-head">
            <div class="panel-heading">
              <span class="panel-kicker">SYSTEM VITALS</span>
              <h2 class="panel-title" id="systemPanelTitle">服务体征</h2>
              <p class="panel-sub">中继进程与本地存储的即时状态</p>
            </div>
            <span class="system-signal" title="${dbHealthy ? '服务状态正常' : '请留意存储状态'}"><span class="system-signal-dot ${dbHealthy ? '' : 'warn'}"></span><span class="status-pill no-dot tone-${dbHealthy ? 'online' : 'expired'}">${dbHealthy ? '运行正常' : '需要关注'}</span></span>
          </div>
          <div class="panel-body">
            <div class="memory-block">
              <div class="memory-head"><span>堆内存使用</span><strong>${esc(fmtBytes(heapUsed))} / ${esc(fmtBytes(heapTotal))} · ${memPercent}%</strong></div>
              <div class="memory-track" role="progressbar" aria-label="堆内存使用率" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${memPercent}"><div class="memory-fill" style="width:${memPercent}%"></div></div>
              <div class="memory-foot"><span>RSS ${esc(fmtBytes(sys.rssBytes))}</span><span>CPU 累计 ${esc(fmtCpu(num(sys.cpuUserMs) + num(sys.cpuSystemMs)))}</span></div>
            </div>
            <div class="metric-grid">
              <div class="metric-item"><span class="metric-label">VERSION</span><span class="metric-value mono">v${esc(ov.version ?? '—')}</span></div>
              <div class="metric-item"><span class="metric-label">UPTIME</span><span class="metric-value mono">${esc(fmtDuration(ov.uptimeSeconds))}</span></div>
              <div class="metric-item"><span class="metric-label">DATABASE</span><span class="metric-value ${dbHealthy ? 'ok' : ''}">${dbHealthy ? '已就绪' : dbExists ? '空数据库' : '尚未创建'} · ${esc(fmtBytes(dbBytes))}</span></div>
              <div class="metric-item"><span class="metric-label">RUNTIME</span><span class="metric-value mono">Node ${esc(sys.node ?? '—')} · ${esc(sys.platform ?? '—')}/${esc(sys.arch ?? '—')}</span></div>
              <div class="metric-item"><span class="metric-label">PROCESS</span><span class="metric-value mono">PID ${esc(sys.pid ?? '—')}</span></div>
              <div class="metric-item"><span class="metric-label">ADMIN SESSIONS</span><span class="metric-value mono">${num(counts.adminSessions)} 个登录会话</span></div>
            </div>
            <div class="system-foot">
              <span class="db-state"><i class="${dbHealthy ? '' : 'warn'}"></i>${dbHealthy ? 'SQLite 存储正常' : '请检查数据库文件'}</span>
              <span class="public-url-line">${safePublic ? `<a href="${esc(safePublic)}" target="_blank" rel="noopener noreferrer" title="${esc(publicUrl)}">${esc(publicHost)}</a>` : `<span class="mono">${esc(publicHost || '—')}</span>`}<button type="button" class="inline-icon-btn" data-copy="${esc(publicUrl)}" aria-label="复制公开地址" title="复制公开地址">${icon('copy', 14)}</button></span>
            </div>
          </div>
        </section>

        <section class="quick-card" aria-labelledby="quickStartTitle">
          <span class="quick-kicker">QUICK START</span>
          <h3 id="quickStartTitle">三步，接通你的 DSH</h3>
          <p>把本机会话带到手边，从生成第一枚连接密钥开始。</p>
          <div class="quick-steps">
            <div class="quick-step"><b>1</b><span>生成一次性连接密钥，并设置有效时长。</span></div>
            <div class="quick-step"><b>2</b><span>在 DSH 插件中填入中继地址与连接密钥，完成接入。</span></div>
            <div class="quick-step"><b>3</b><span>收到 DSH 通知后打开会话链接，实时审批与回复。</span></div>
          </div>
          <div class="quick-actions">
            <a href="/keys" class="btn btn-primary btn-sm">生成连接密钥 ${icon('arrowRight', 14)}</a>
            <a href="/settings" class="btn btn-ghost btn-sm">检查服务设置</a>
          </div>
        </section>
      </div>
    </div>`;
}

function safeHttpUrl(value) {
  try {
    const url = new URL(String(value ?? ''));
    return (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : '';
  } catch { return ''; }
}

/* --------------------------------------------------------------------------
   DSH instances
   -------------------------------------------------------------------------- */

function renderInstances() {
  const instances = Array.isArray(state.instances) ? state.instances : [];
  const meta = VIEW_META.instances;
  const online = instances.filter((inst) => inst?.online && inst?.status !== 'revoked').length;
  const revoked = instances.filter((inst) => inst?.status === 'revoked').length;
  const offline = instances.length - online - revoked;
  const head = `
    <div class="view-head">
      <div class="view-head-copy">
        <p class="eyebrow">${esc(meta.kicker)}</p>
        <h1>${esc(meta.title)}</h1>
        <p>${esc(meta.desc)}</p>
      </div>
      <div class="view-actions">
        <a class="btn btn-primary" href="/keys">${icon('plus', 16)}<span>生成连接密钥</span></a>
      </div>
    </div>`;
  if (!instances.length) {
    return `${head}
      <div class="summary-strip" aria-label="实例概况">
        <div class="summary-item"><strong>0</strong><span>全部实例</span></div>
        <div class="summary-item"><strong>0</strong><span>在线实例</span></div>
        <div class="summary-item"><strong>0</strong><span>离线实例</span></div>
        <div class="summary-item"><strong>0</strong><span>已失效</span></div>
      </div>
      <div class="panel panel-flush">
        <div class="empty-state">
          <span class="empty-icon">${icon('server', 26)}</span>
          <h3>还没有 DSH 实例接入</h3>
          <p>生成一枚一次性连接密钥，在 DSH 的 dsh-relay 插件中完成配置。实例接入后，可以在这里查看版本、重命名或删除实例。</p>
          <a class="btn btn-primary btn-sm" href="/keys">${icon('key', 15)}<span>生成第一枚连接密钥</span></a>
        </div>
      </div>`;
  }
  const rows = instances.map((inst) => {
    const st = instanceStatus(inst);
    const id = String(inst.id ?? '');
    const name = labelOfInstance(inst);
    const revokedRow = inst.status === 'revoked';
    const pluginVersion = String(inst.plugin_version || '').trim();
    const dshVersion = String(inst.dsh_version || '').trim();
    return `
      <tr class="${revokedRow ? 'row-muted' : ''}">
        <td data-label="实例" class="instance-name-col">
          <div class="cell-inline" style="align-items:flex-start;gap:9px;flex-wrap:nowrap">
            <span class="instance-avatar" style="margin-top:2px">${esc((name.trim()[0] || 'D').toUpperCase())}</span>
            <div class="grow">
              <form class="name-edit-form" data-form="rename-instance" data-id="${esc(id)}" data-original="${esc(String(inst.label ?? ''))}" novalidate>
                <input class="name-edit-input" name="label" type="text" value="${esc(String(inst.label ?? ''))}" maxlength="80" placeholder="未命名实例" autocomplete="off" spellcheck="false" aria-label="实例名称，可直接修改后保存" ${revokedRow ? '' : ''}>
                <button type="submit" class="name-edit-save" disabled title="保存名称">保存</button>
              </form>
              <div class="id-line" style="margin-top:3px">
                <span class="copy-text" title="${esc(id)}">${esc(id)}</span>
                <button type="button" class="inline-icon-btn" data-copy="${esc(id)}" aria-label="复制实例 ID" title="复制实例 ID">${icon('copy', 13)}</button>
              </div>
            </div>
          </div>
        </td>
        <td data-label="状态">
          <div class="cell-stack">
            <span><span class="status-pill tone-${st.tone}">${st.label}</span></span>
            <span class="cell-sub">${inst.online ? '实时连接中' : revokedRow ? '无法连接中继' : '等待插件上线'}</span>
          </div>
        </td>
        <td data-label="版本">
          <div class="version-row">
            ${pluginVersion ? `<span class="version-pill" title="插件版本">plugin ${esc(pluginVersion)}</span>` : '<span class="version-pill empty">plugin 未上报</span>'}
            ${dshVersion ? `<span class="version-pill" title="DSH 版本">DSH ${esc(dshVersion)}</span>` : '<span class="version-pill empty">DSH 未上报</span>'}
          </div>
        </td>
        <td data-label="最近连接">
          <div class="cell-stack">
            <span class="cell-strong">${relTag(inst.last_seen_at, '尚未连接')}</span>
            <span class="cell-sub" title="最近连接 IP">${esc(inst.last_ip || inst.enrolled_ip || '暂无 IP 记录')}</span>
          </div>
        </td>
        <td data-label="会话 / 页面">
          <div class="instance-counts">
            <span><strong>${num(inst.activeSessions)}</strong>活跃会话</span>
            <span><strong>${num(inst.browserClients)}</strong>浏览器</span>
            <span class="muted">共 ${num(inst.session_count)} 链接</span>
          </div>
        </td>
        <td data-label="操作" class="cell-actions">
          <div class="row-actions">
            <a class="btn btn-soft btn-sm" href="/links" data-action="view-instance-links" data-id="${esc(id)}">${icon('link', 14)}<span>会话链接</span></a>
            <button type="button" class="btn btn-outline-danger btn-sm" data-action="delete-instance" data-id="${esc(id)}" data-label="${esc(name)}">${icon('trash', 14)}<span>删除实例</span></button>
          </div>
        </td>
      </tr>`;
  }).join('');
  return `${head}
    <div class="summary-strip" aria-label="实例概况">
      <div class="summary-item"><strong>${instances.length}</strong><span>全部实例</span></div>
      <div class="summary-item"><strong class="summary-accent">${online}</strong><span>在线实例</span></div>
      <div class="summary-item"><strong>${offline}</strong><span>离线实例</span></div>
      <div class="summary-item"><strong>${revoked}</strong><span>已失效</span></div>
    </div>
    <section class="panel panel-flush instances-panel" aria-labelledby="instancesTableTitle">
      <div class="panel-head">
        <div class="panel-heading">
          <span class="panel-kicker">ENROLLED INSTANCES</span>
          <h2 class="panel-title" id="instancesTableTitle">已接入的实例</h2>
          <p class="panel-sub">点击名称即可就地重命名；按 Enter 保存，Esc 取消。名称仅用于这里展示。</p>
        </div>
      </div>
      <div class="panel-body" style="padding:14px 0 0">
        <div class="table-scroll">
          <table class="data-table responsive">
            <thead><tr><th>实例</th><th>状态</th><th>版本</th><th>最近连接</th><th>会话 / 页面</th><th style="text-align:right">操作</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
      <div class="instances-note">${icon('info', 15)}<span>删除实例会立即断开它的插件连接，关闭所有打开的会话页面，并删除它的连接密钥、会话链接和会话缓存；此操作不可恢复。</span></div>
    </section>`;
}

function updateRenameFormState(form) {
  if (!form) return;
  const input = form.querySelector('[name="label"]');
  const save = form.querySelector('.name-edit-save');
  if (!input || !save) return;
  const value = input.value.trim();
  save.disabled = !value || value === String(form.dataset.original ?? '');
}

async function submitRenameInstance(form) {
  const id = form.dataset.id || '';
  const input = form.querySelector('[name="label"]');
  const save = form.querySelector('.name-edit-save');
  const original = String(form.dataset.original ?? '');
  if (!input) return;
  const label = input.value.trim();
  if (!label) {
    setFormAlert(null, '');
    showToast('实例名称不能为空。', 'error');
    input.value = original;
    updateRenameFormState(form);
    input.focus();
    return;
  }
  if (label === original) { updateRenameFormState(form); return; }
  setBusy(save, true, '保存中…');
  try {
    await api('/admin/api/instances/rename', { method: 'POST', csrf: true, body: { id, label } });
    showToast('实例名称已更新', 'success', { duration: 2600 });
    await loadView('instances', { skeleton: false, quiet: true });
  } catch (error) {
    if (save?.isConnected) setBusy(save, false);
    if (!error?.isAuth) showToast(error?.message || '重命名失败，请稍后重试。', 'error');
  }
}

async function deleteInstanceFlow(btn) {
  const id = btn.dataset.id || '';
  const label = btn.dataset.label || '该实例';
  const confirmed = await confirmDialog({
    title: '删除 DSH 实例？',
    eyebrow: '删除实例',
    message: `将永久删除实例「<strong>${esc(label)}</strong>」。`,
    confirmText: '删除实例',
    warning: '删除会立即断开它的插件连接，关闭所有打开的会话页面，并删除它的连接密钥、会话链接和会话缓存；删除后不可恢复。',
  });
  if (!confirmed) return;
  setBusy(btn, true, '删除中…');
  try {
    await api('/admin/api/instances/delete', { method: 'POST', csrf: true, body: { id } });
    showToast('实例已删除', 'success');
    await loadView('instances', { skeleton: false, quiet: true });
  } catch (error) {
    if (btn?.isConnected) setBusy(btn, false);
    if (!error?.isAuth) showToast(error?.message || '删除失败，请稍后重试。', 'error');
  }
}

/* --------------------------------------------------------------------------
   Enrollment keys
   -------------------------------------------------------------------------- */

const KEY_STATUS = {
  unused: { label: '待使用', tone: 'unused' },
  used: { label: '已使用', tone: 'used' },
  expired: { label: '已过期', tone: 'expired' },
  revoked: { label: '已撤销', tone: 'revoked' },
};

function getFilteredKeys() {
  const keys = Array.isArray(state.keys) ? state.keys : [];
  const filter = state.filters.keysFilter || 'all';
  let list = keys.filter((key) => filter === 'all' || key.status === filter);
  const q = state.filters.keysQuery.trim().toLowerCase();
  if (q) {
    list = list.filter((key) => [key.label, key.id, key.instanceLabel, key.usedBy]
      .some((value) => String(value ?? '').toLowerCase().includes(q)));
  }
  return list;
}

function renderKeysTable(keys) {
  if (!keys.length) {
    const hasAny = Array.isArray(state.keys) && state.keys.length > 0;
    if (hasAny) {
      return `<div class="empty-state">
        <span class="empty-icon orange">${icon('search', 24)}</span>
        <h3>没有符合条件的密钥</h3>
        <p>换一个关键词，或清除当前筛选条件后再试。</p>
        <button type="button" class="btn btn-soft btn-sm" data-action="reset-key-filters">清除筛选条件</button>
      </div>`;
    }
    return `<div class="empty-state">
      <span class="empty-icon orange">${icon('key', 25)}</span>
      <h3>还没有连接密钥</h3>
      <p>在左侧填写实例名称并选择有效期，生成第一枚一次性连接密钥。</p>
    </div>`;
  }
  const rows = keys.map((key) => {
    const st = KEY_STATUS[key.status] || { label: '未知状态', tone: 'neutral' };
    const id = String(key.id ?? '');
    const label = String(key.label || '未命名密钥');
    const statusTime = key.status === 'used' && validDate(key.usedAt)
      ? `使用于 ${fmtShort(key.usedAt)}`
      : key.status === 'revoked' && validDate(key.revokedAt)
        ? `撤销于 ${fmtShort(key.revokedAt)}`
        : `到期 ${relTime(key.expiresAt)}`;
    const linked = key.usedBy || key.instanceLabel
      ? `<span class="cell-strong">${esc(key.instanceLabel || '已关联实例')}</span><span class="cell-sub mono">${esc(shortId(key.usedBy, 12))}</span>`
      : key.status === 'unused' ? '<span class="cell-sub">等待 DSH 接入</span>' : '<span class="muted">—</span>';
    return `
      <tr class="${key.status === 'revoked' ? 'row-muted' : ''}">
        <td data-label="名称" class="key-label-cell">
          <span class="cell-strong">${esc(label)}</span>
          <span class="id-line" style="margin-top:2px">
            <span class="copy-text" title="${esc(id)}">${esc(shortId(id, 15))}</span>
            <button type="button" class="inline-icon-btn" data-copy="${esc(id)}" aria-label="复制密钥 ID" title="复制密钥 ID">${icon('copy', 13)}</button>
          </span>
        </td>
        <td data-label="状态"><span class="status-pill tone-${st.tone}">${esc(st.label)}</span></td>
        <td data-label="创建 / 到期" class="key-status-time">
          <div class="cell-stack">
            <span class="cell-strong">${esc(fmtShort(key.createdAt))}</span>
            <span class="cell-sub" title="到期：${esc(fmtFull(key.expiresAt))}">${esc(statusTime)}</span>
          </div>
        </td>
        <td data-label="关联实例"><div class="cell-stack">${linked}</div></td>
        <td data-label="操作" class="cell-actions">
          <div class="row-actions">
            ${key.status === 'used'
              ? '<span class="muted">随实例删除</span>'
              : `<button type="button" class="btn btn-outline-danger btn-sm" data-action="delete-key" data-id="${esc(id)}">${icon('trash', 14)}<span>删除</span></button>`}
          </div>
        </td>
      </tr>`;
  }).join('');
  return `<div class="table-scroll">
    <table class="data-table responsive">
      <thead><tr><th>名称</th><th>状态</th><th>创建 / 到期</th><th>关联实例</th><th style="text-align:right">操作</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

function renderKeysListHostText() {
  const all = Array.isArray(state.keys) ? state.keys : [];
  const count = getFilteredKeys().length;
  const filtered = state.filters.keysFilter !== 'all' || state.filters.keysQuery.trim() !== '';
  return filtered ? `显示 ${count} / ${all.length} 枚` : `共 ${all.length} 枚连接密钥`;
}

function updateKeysListHost() {
  const host = $('#keysListHost');
  if (host) host.innerHTML = renderKeysTable(getFilteredKeys());
  const count = $('#keysResultCount');
  if (count) count.textContent = renderKeysListHostText();
  const clear = $('#keySearchClear');
  if (clear) clear.hidden = !state.filters.keysQuery;
}

function renderKeys() {
  if (!Array.isArray(state.keys)) return renderSkeleton('keys');
  const keys = state.keys;
  const meta = VIEW_META.keys;
  const counts = { all: keys.length, unused: 0, used: 0, expired: 0, revoked: 0 };
  keys.forEach((key) => { if (Object.prototype.hasOwnProperty.call(counts, key.status)) counts[key.status] += 1; });
  const filterButtons = [['all', '全部'], ['unused', '待使用'], ['used', '已使用'], ['expired', '已过期'], ['revoked', '已撤销']]
    .map(([value, label]) => `<button type="button" class="filter-chip ${state.filters.keysFilter === value ? 'is-active' : ''}" data-action="set-keys-filter" data-filter="${value}" aria-pressed="${state.filters.keysFilter === value}">${label} ${counts[value]}</button>`).join('');
  return `
    <div class="view-head">
      <div class="view-head-copy">
        <p class="eyebrow">${esc(meta.kicker)}</p>
        <h1>${esc(meta.title)}</h1>
        <p>${esc(meta.desc)}</p>
      </div>
      <div class="view-actions">
        <span class="status-pill no-dot tone-info">${icon('key', 13)} 一次性凭证</span>
      </div>
    </div>
    <div class="keys-layout">
      <section class="create-key-panel" aria-labelledby="createKeyTitle">
        <span class="panel-kicker">NEW ENROLLMENT KEY</span>
        <h2 id="createKeyTitle">接入新的 DSH 实例</h2>
        <p>创建一枚一次性密钥并交给 DSH 插件。密钥仅在生成时完整显示一次，服务端只保存它的摘要。</p>
        <form class="create-key-form" data-form="create-key" novalidate>
          <div class="form-alert on-dark" data-form-alert role="alert" hidden></div>
          <div class="field">
            <label class="field-label" for="keyLabel">实例名称</label>
            <input class="input" id="keyLabel" name="label" type="text" maxlength="80" placeholder="例如：我的工作电脑" autocomplete="off" required>
            <p class="field-hint">这是该连接密钥与接入实例唯一的名称；之后可在「DSH 实例」中重命名。</p>
          </div>
          <div class="field">
            <label class="field-label" for="keyTtl">有效期</label>
            <select class="input" id="keyTtl" name="ttlMinutes">
              <option value="5">5 分钟</option>
              <option value="15" selected>15 分钟</option>
              <option value="60">1 小时（60 分钟）</option>
              <option value="1440">24 小时（1440 分钟）</option>
            </select>
          </div>
          <button type="submit" class="btn btn-on-dark btn-block btn-lg">${icon('key', 17)}<span>生成连接密钥</span></button>
        </form>
        <ol class="key-steps">
          <li><b>1</b><span>生成密钥，并立即复制或保存到安全位置。</span></li>
          <li><b>2</b><span>在 DSH 插件中填写中继地址与这枚密钥，无需再填实例名称。</span></li>
          <li><b>3</b><span>实例完成接入后，密钥自动标记为「已使用」。</span></li>
        </ol>
      </section>

      <section class="panel panel-flush key-list-panel" aria-labelledby="keyListTitle">
        <div class="panel-head">
          <div class="panel-heading">
            <span class="panel-kicker">ENROLLMENT KEY LEDGER</span>
            <h2 class="panel-title" id="keyListTitle">连接密钥记录</h2>
            <p class="panel-sub">未使用的连接密钥可以删除；已使用的密钥随对应 DSH 实例一起删除，不能单独删除。</p>
          </div>
          <span class="chip" id="keysResultCount">${esc(renderKeysListHostText())}</span>
        </div>
        ${keys.length ? `
          <div class="toolbar">
            <div class="toolbar-left" style="flex:1 1 240px">
              <div class="search-box">
                ${icon('search', 16)}
                <input class="input" id="keySearch" type="search" value="${esc(state.filters.keysQuery)}" placeholder="搜索名称、密钥 ID 或关联实例…" autocomplete="off" aria-label="搜索连接密钥">
                <button type="button" class="search-clear" id="keySearchClear" data-action="clear-keys-search" aria-label="清除搜索" ${state.filters.keysQuery ? '' : 'hidden'}>${icon('x', 14)}</button>
              </div>
            </div>
            <div class="filter-chips" role="group" aria-label="按状态筛选连接密钥">${filterButtons}</div>
          </div>` : ''}
        <div id="keysListHost">${renderKeysTable(getFilteredKeys())}</div>
      </section>
    </div>`;
}

function openSecretModal(key, ttlMinutes) {
  const secret = String(key?.secret ?? '');
  const ttl = Number(key?.ttlMinutes || ttlMinutes || 0);
  openModal({
    title: '连接密钥已生成',
    eyebrow: '仅显示一次 · ONE-TIME SECRET',
    size: 'md',
    body: `
      <div class="modal-secret-hero">
        <span class="modal-secret-icon">${icon('key', 21)}</span>
        <div>
          <strong>${esc(key.label || '新 DSH 实例')}</strong>
          <span>请立即复制并妥善保存这枚密钥</span>
        </div>
      </div>
      <div class="secret-display">
        <code class="secret-code">${esc(secret)}</code>
        <button type="button" class="secret-copy" data-copy="${esc(secret)}" data-copy-label aria-label="复制连接密钥">${icon('copy', 15)}<span>复制密钥</span></button>
      </div>
      <div class="one-time-note">${icon('alert', 17)}<span>关闭此窗口后将无法再次查看完整密钥。中继服务器只保存它的摘要，遗失后需要重新生成。</span></div>
      <ul class="secret-meta">
        <li><strong>有效期</strong> · ${ttl > 0 ? `${esc(ttl >= 60 ? `${ttl / 60} 小时` : `${ttl} 分钟`)}` : '按默认设置'}</li>
        <li><strong>到期时间</strong> · ${esc(fmtFull(key.expiresAt))}</li>
        <li><strong>密钥 ID</strong> · <span class="mono">${esc(shortId(key.id, 16))}</span></li>
      </ul>`,
    footer: `<button type="button" class="btn btn-primary" data-action="close-modal">${icon('check', 16)}<span>我已保存，关闭</span></button>`,
  });
}

async function submitCreateKey(form) {
  const alertBox = form.querySelector('[data-form-alert]');
  const labelInput = form.querySelector('[name="label"]');
  const ttlSelect = form.querySelector('[name="ttlMinutes"]');
  const submit = form.querySelector('button[type="submit"]');
  const label = String(labelInput?.value || '').trim();
  if (!label) {
    setFormAlert(alertBox, '请先填写实例名称。');
    labelInput?.focus();
    return;
  }
  const allowedTtl = [5, 15, 60, 1440];
  let ttlMinutes = Number(ttlSelect?.value);
  if (!allowedTtl.includes(ttlMinutes)) ttlMinutes = 15;
  setFormAlert(alertBox, '');
  setBusy(submit, true, '正在生成…');
  try {
    const data = await api('/admin/api/keys', { method: 'POST', csrf: true, body: { label, ttlMinutes } });
    const key = isObj(data.key) ? data.key : {};
    const listEntry = {
      id: key.id, label: key.label || label, status: 'unused',
      createdAt: key.createdAt, expiresAt: key.expiresAt,
      usedAt: null, usedBy: null, revokedAt: null, instanceLabel: null,
    };
    state.keys = [listEntry, ...(Array.isArray(state.keys) ? state.keys : [])];
    state.filters.keysQuery = '';
    state.filters.keysFilter = 'all';
    renderCurrentView();
    openSecretModal({ ...key, label: label }, ttlMinutes);
  } catch (error) {
    if (submit?.isConnected) setBusy(submit, false);
    if (!error?.isAuth) {
      if (alertBox?.isConnected) setFormAlert(alertBox, error?.message || '生成失败，请稍后重试。'); else showToast(error?.message || '生成失败，请稍后重试。', 'error');
    }
  }
}

async function deleteKeyFlow(btn) {
  const id = btn.dataset.id || '';
  const key = (state.keys || []).find((item) => item.id === id);
  if (!key) return;
  const confirmed = await confirmDialog({
    title: '删除连接密钥？',
    eyebrow: '删除密钥',
    message: `将删除未使用的连接密钥「<strong>${esc(key.label || '未命名密钥')}</strong>」。`,
    confirmText: '确认删除',
    warning: '删除后不可恢复；这枚密钥将立即失效，不能再用于接入新的 DSH 实例。',
  });
  if (!confirmed) return;
  setBusy(btn, true, '删除中…');
  try {
    await api('/admin/api/keys/delete', { method: 'POST', csrf: true, body: { id } });
    showToast('连接密钥已删除', 'success');
    await loadView('keys', { skeleton: false, quiet: true });
  } catch (error) {
    if (btn?.isConnected) setBusy(btn, false);
    if (!error?.isAuth) showToast(error?.message || '删除失败，请稍后重试。', 'error');
  }
}

/* --------------------------------------------------------------------------
   Session links
   -------------------------------------------------------------------------- */

function getFilteredLinks() {
  const all = Array.isArray(state.links) ? state.links : [];
  let list = all;
  const instanceId = state.filters.linksInstance;
  if (instanceId) list = list.filter((link) => link.instance_id === instanceId);
  if (state.filters.linksFilter === 'active') list = list.filter((link) => !link.disabled_at && link.instance_status !== 'revoked');
  else if (state.filters.linksFilter === 'disabled') list = list.filter((link) => Boolean(link.disabled_at) || link.instance_status === 'revoked');
  const q = state.filters.linksQuery.trim().toLowerCase();
  if (q) {
    list = list.filter((link) => [link.title, link.instance_label, link.session_id, link.token, link.id]
      .some((value) => String(value ?? '').toLowerCase().includes(q)));
  }
  return list;
}

function linkIsDisabled(link) {
  return Boolean(link?.disabled_at) || link?.instance_status === 'revoked';
}

function renderLinksTable(links) {
  const all = Array.isArray(state.links) ? state.links : [];
  if (!links.length) {
    if (!all.length) {
      return `<div class="empty-state">
        <span class="empty-icon">${icon('link', 25)}</span>
        <h3>还没有会话链接</h3>
        <p>当在线的 DSH 会话触发 DSH 通知时，中继会为它创建会话链接。先确认已有 DSH 实例成功接入。</p>
        <a class="btn btn-primary btn-sm" href="/instances">${icon('server', 15)}<span>查看 DSH 实例</span></a>
      </div>`;
    }
    return `<div class="empty-state">
      <span class="empty-icon orange">${icon('search', 24)}</span>
      <h3>没有符合条件的链接</h3>
      <p>调整关键词或筛选条件，查看其他会话链接。</p>
      <button type="button" class="btn btn-soft btn-sm" data-action="reset-link-filters">清除全部筛选</button>
    </div>`;
  }
  const rows = links.map((link) => {
    const token = String(link.token ?? '');
    const revealed = state.revealedTokens.has(token);
    const url = linkUrl(link);
    const safeUrl = safeHttpUrl(url);
    const disabled = linkIsDisabled(link);
    const instanceRevoked = link.instance_status === 'revoked';
    const title = linkTitle(link);
    const instLabel = String(link.instance_label || '').trim() || labelOfInstance((state.instances || []).find((inst) => inst.id === link.instance_id));
    let statusPill;
    if (instanceRevoked) statusPill = '<span class="status-pill tone-revoked">实例已失效</span>';
    else if (link.disabled_at) statusPill = '<span class="status-pill tone-revoked">已停用</span>';
    else if (link.instanceOnline) statusPill = '<span class="status-pill tone-online">在线</span>';
    else statusPill = '<span class="status-pill tone-offline">DSH 离线</span>';
    const gen = Math.max(1, Math.round(num(link.generation, 1)));
    return `
      <tr class="${disabled ? 'row-muted row-disabled' : ''}">
        <td data-label="会话 / 令牌">
          <div class="link-title-cell">
            <span class="link-mark">${icon('link', 14)}</span>
            <div class="grow">
              <strong title="${esc(title)}">${esc(title)}</strong>
              <span>会话 ${esc(shortId(link.session_id, 12))}${disabled && link.disabled_at ? ` · 停用于 ${esc(fmtShort(link.disabled_at))}` : ''}</span>
              <div class="token-line" data-token="${esc(token)}">
                <code class="token-mono ${revealed ? 'is-revealed' : ''}" data-token-mono title="${revealed ? '当前显示完整访问令牌' : '访问令牌已脱敏'}">${esc(revealed ? token : maskToken(token))}</code>
                <span class="generation-badge" title="当前链接的旋转代数">G${gen}</span>
                <span class="token-actions">
                  <button type="button" class="inline-icon-btn" data-action="toggle-token" data-token="${esc(token)}" aria-label="${revealed ? '隐藏访问令牌' : '显示完整访问令牌'}" aria-pressed="${revealed}" title="${revealed ? '隐藏令牌' : '显示令牌'}">${icon(revealed ? 'eyeOff' : 'eye', 14)}</button>
                  <button type="button" class="inline-icon-btn" data-copy="${esc(token)}" aria-label="复制访问令牌" title="复制访问令牌">${icon('copy', 14)}</button>
                  <button type="button" class="inline-icon-btn" data-copy="${esc(url)}" aria-label="复制完整会话链接" title="复制完整会话链接">${icon('external', 14)}</button>
                  ${!disabled && safeUrl ? `<a class="inline-icon-btn" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer" aria-label="在新窗口打开会话链接" title="在新窗口打开">${icon('arrowUpRight', 14)}</a>` : ''}
                </span>
              </div>
            </div>
          </div>
        </td>
        <td data-label="所属实例"><div class="cell-stack"><span class="cell-strong">${esc(instLabel)}</span><span class="cell-sub mono">${esc(shortId(link.instance_id, 13))}</span></div></td>
        <td data-label="状态">${statusPill}</td>
        <td data-label="浏览器"><span class="cell-count">${num(link.browsers)}<small>页面</small></span></td>
        <td data-label="最近访问">
          <div class="cell-stack">
            <span class="cell-strong">${relTag(link.last_access_at, '尚未访问')}</span>
            <span class="cell-sub">${link.rotated_at ? `重置于 ${esc(fmtShort(link.rotated_at))}` : `创建于 ${esc(fmtShort(link.created_at))}`}</span>
          </div>
        </td>
        <td data-label="操作" class="cell-actions">
          ${disabled ? '<span class="muted">已失效</span>' : `<div class="row-actions">
            <button type="button" class="btn btn-soft btn-sm" data-action="reset-link" data-token="${esc(token)}">${icon('rotate', 14)}<span>重置</span></button>
            <button type="button" class="btn btn-outline-danger btn-sm" data-action="disable-link" data-token="${esc(token)}">${icon('ban', 14)}<span>停用</span></button>
          </div>`}
        </td>
      </tr>`;
  }).join('');
  return `<div class="table-scroll">
    <table class="data-table responsive">
      <thead><tr><th>会话 / 令牌</th><th>所属实例</th><th>状态</th><th>浏览器</th><th>最近访问</th><th style="text-align:right">操作</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

function updateLinksListHost() {
  const host = $('#linksTableHost');
  if (host) host.innerHTML = renderLinksTable(getFilteredLinks());
  const count = $('#linksResultCount');
  if (count) {
    const all = Array.isArray(state.links) ? state.links.length : 0;
    const shown = getFilteredLinks().length;
    const filtered = state.filters.linksFilter !== 'all' || Boolean(state.filters.linksInstance) || state.filters.linksQuery.trim() !== '';
    count.textContent = filtered ? `显示 ${shown} / ${all} 条` : `共 ${all} 条会话链接`;
  }
  const clear = $('#linkSearchClear');
  if (clear) clear.hidden = !state.filters.linksQuery;
}

function renderLinks() {
  if (!Array.isArray(state.links)) return renderSkeleton('links');
  const links = state.links;
  const meta = VIEW_META.links;
  const activeCount = links.filter((link) => !linkIsDisabled(link)).length;
  const onlineCount = links.filter((link) => !linkIsDisabled(link) && link.instanceOnline).length;
  const disabledCount = links.length - activeCount;
  const browsersTotal = links.reduce((sum, link) => sum + num(link.browsers), 0);
  const instanceFilterId = state.filters.linksInstance;
  let instanceFilterLabel = '';
  if (instanceFilterId) {
    const sample = links.find((link) => link.instance_id === instanceFilterId)
      || (state.instances || []).find((inst) => inst.id === instanceFilterId)
      || (state.overview?.instances || []).find((inst) => inst.id === instanceFilterId);
    instanceFilterLabel = sample ? (labelOfInstance(sample) || sample.instance_label || shortId(instanceFilterId, 12)) : shortId(instanceFilterId, 12);
  }
  const filterButtons = [['all', '全部'], ['active', '已启用'], ['disabled', '已停用']]
    .map(([value, label]) => `<button type="button" class="filter-chip ${state.filters.linksFilter === value ? 'is-active' : ''}" data-action="set-links-filter" data-filter="${value}" aria-pressed="${state.filters.linksFilter === value}">${label}</button>`).join('');
  return `
    <div class="view-head">
      <div class="view-head-copy">
        <p class="eyebrow">${esc(meta.kicker)}</p>
        <h1>${esc(meta.title)}</h1>
        <p>${esc(meta.desc)}</p>
      </div>
      <div class="view-actions">
        <a class="btn btn-primary" href="/keys">${icon('plus', 16)}<span>生成连接密钥</span></a>
      </div>
    </div>
    <div class="summary-strip" aria-label="会话链接概况">
      <div class="summary-item"><strong>${links.length}</strong><span>全部链接</span></div>
      <div class="summary-item"><strong class="summary-accent">${activeCount}</strong><span>已启用链接</span></div>
      <div class="summary-item"><strong>${onlineCount}</strong><span>在线会话</span></div>
      <div class="summary-item"><strong>${browsersTotal}</strong><span>浏览器页面</span></div>
    </div>
    <section class="panel panel-flush links-panel" aria-labelledby="linksPanelTitle">
      <div class="panel-head">
        <div class="panel-heading">
          <span class="panel-kicker">SESSION LINK REGISTRY</span>
          <h2 class="panel-title" id="linksPanelTitle">全部会话链接</h2>
          <p class="panel-sub">令牌默认脱敏。重置会生成新令牌并立即让旧链接失效；停用会同时断开在线的浏览器页面。</p>
        </div>
        <span class="chip" id="linksResultCount">${(() => {
          const filtered = state.filters.linksFilter !== 'all' || Boolean(state.filters.linksInstance) || state.filters.linksQuery.trim() !== '';
          return filtered ? `显示 ${getFilteredLinks().length} / ${links.length} 条` : `共 ${links.length} 条会话链接`;
        })()}</span>
      </div>
      <div class="toolbar">
        <div class="toolbar-left" style="flex:1 1 240px">
          <div class="search-box">
            ${icon('search', 16)}
            <input class="input" id="linkSearch" type="search" value="${esc(state.filters.linksQuery)}" placeholder="搜索会话标题、实例、令牌…" autocomplete="off" aria-label="搜索会话链接">
            <button type="button" class="search-clear" id="linkSearchClear" data-action="clear-links-search" aria-label="清除搜索" ${state.filters.linksQuery ? '' : 'hidden'}>${icon('x', 14)}</button>
          </div>
          ${instanceFilterId ? `<span class="active-filter-chip"><span>实例：${esc(instanceFilterLabel)}</span><button type="button" data-action="clear-links-instance" aria-label="移除实例筛选条件" title="移除实例筛选">${icon('x', 12)}</button></span>` : ''}
        </div>
        <div class="filter-chips" role="group" aria-label="按状态筛选会话链接">${filterButtons}</div>
      </div>
      <div id="linksTableHost">${renderLinksTable(getFilteredLinks())}</div>
      ${links.length ? `<div class="instances-note">${icon('shield', 15)}<span>会话链接等同于访问凭证，任何获得链接的人都可以查看会话并提交回复。请仅通过可信渠道发送，并在怀疑泄露时立即重置。${disabledCount ? ` 当前有 ${disabledCount} 条已失效链接。` : ''}</span></div>` : ''}
    </section>`;
}

function updateTokenVisibility(token) {
  const revealed = state.revealedTokens.has(token);
  $all('.token-line').forEach((line) => {
    if (line.dataset.token !== token) return;
    const mono = line.querySelector('[data-token-mono]');
    if (mono) {
      mono.textContent = revealed ? token : maskToken(token);
      mono.classList.toggle('is-revealed', revealed);
      mono.title = revealed ? '当前显示完整访问令牌' : '访问令牌已脱敏';
    }
    const btn = line.querySelector('[data-action="toggle-token"]');
    if (btn) {
      btn.setAttribute('aria-pressed', String(revealed));
      btn.setAttribute('aria-label', revealed ? '隐藏访问令牌' : '显示完整访问令牌');
      btn.title = revealed ? '隐藏令牌' : '显示令牌';
      btn.innerHTML = icon(revealed ? 'eyeOff' : 'eye', 14);
    }
  });
}

function openResetLinkModal(url, title) {
  const safeUrl = safeHttpUrl(url);
  openModal({
    title: '会话链接已重置',
    eyebrow: '旧链接已立即失效 · NEW LINK READY',
    size: 'md',
    body: `
      <div class="modal-secret-hero">
        <span class="modal-secret-icon">${icon('rotate', 21)}</span>
        <div>
          <strong>${esc(title || '会话')} · 新访问链接</strong>
          <span>旧令牌已作废，请把新链接发送到你的设备</span>
        </div>
      </div>
      <div class="reset-url-box">
        <code>${esc(url)}</code>
        <button type="button" class="btn btn-primary btn-sm" data-copy="${esc(url)}" data-copy-label aria-label="复制新会话链接">${icon('copy', 14)}<span>复制链接</span></button>
      </div>
      <div class="one-time-note info">${icon('info', 17)}<span>打开旧链接的浏览器页面已被断开。新链接与原链接拥有相同的访问权限，请像保护凭证一样保护它。</span></div>
      <div class="modal-actions-row">
        ${safeUrl ? `<a class="btn btn-soft btn-sm" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">${icon('arrowUpRight', 14)}<span>在新窗口打开</span></a>` : ''}
        <button type="button" class="btn btn-ghost btn-sm" data-action="copy-reset-url" data-copy="${esc(url)}" data-copy-label>${icon('copy', 14)}<span>再次复制</span></button>
      </div>`,
    footer: `<button type="button" class="btn btn-primary" data-action="close-modal">完成</button>`,
  });
}

async function resetLinkFlow(btn) {
  const token = btn.dataset.token || '';
  const link = (state.links || []).find((item) => item.token === token);
  if (!link) return;
  const title = linkTitle(link);
  const confirmed = await confirmDialog({
    title: '重置会话链接？',
    eyebrow: '重置令牌',
    message: `将立即更换「<strong>${esc(title)}</strong>」的访问令牌，并生成一条全新的会话链接。`,
    confirmText: '重置并生成新链接',
    warning: '旧链接会立刻失效，所有打开旧链接的浏览器页面会被断开。你需要把新链接重新发送给接收通知的设备。',
  });
  if (!confirmed) return;
  setBusy(btn, true, '重置中…');
  try {
    const data = await api('/admin/api/links/reset', { method: 'POST', csrf: true, body: { token } });
    state.revealedTokens.delete(token);
    const nextToken = data?.link?.token;
    if (nextToken) state.revealedTokens.delete(String(nextToken));
    showToast('会话链接已重置，旧链接已失效', 'success');
    await loadView('links', { skeleton: false, quiet: true });
    openResetLinkModal(String(data.url || ''), title);
  } catch (error) {
    if (btn?.isConnected) setBusy(btn, false);
    if (!error?.isAuth) showToast(error?.message || '重置失败，请稍后重试。', 'error');
  }
}

async function disableLinkFlow(btn) {
  const token = btn.dataset.token || '';
  const link = (state.links || []).find((item) => item.token === token);
  if (!link) return;
  const title = linkTitle(link);
  const confirmed = await confirmDialog({
    title: '停用会话链接？',
    eyebrow: '停用链接',
    message: `将停用「<strong>${esc(title)}</strong>」的会话链接，并立即关闭所有正在访问它的浏览器页面。`,
    confirmText: '确认停用',
    warning: '停用后，这个会话入口无法再打开，旧链接将显示「已失效」。正在等待的审批或提问也不会再能从该链接处理。',
  });
  if (!confirmed) return;
  setBusy(btn, true, '停用中…');
  try {
    await api('/admin/api/links/disable', { method: 'POST', csrf: true, body: { token } });
    state.revealedTokens.delete(token);
    showToast('会话链接已停用', 'success');
    await loadView('links', { skeleton: false, quiet: true });
  } catch (error) {
    if (btn?.isConnected) setBusy(btn, false);
    if (!error?.isAuth) showToast(error?.message || '停用失败，请稍后重试。', 'error');
  }
}

/* --------------------------------------------------------------------------
   Audit log
   -------------------------------------------------------------------------- */

function overviewFingerprint(overview) {
  try {
    return JSON.stringify({
      counts: overview?.counts,
      instances: asArray(overview?.instances).map((i) => [i.id, i.label, i.status, i.online, i.session_count, i.browserClients, i.activeSessions, i.last_seen_at, i.last_ip, i.plugin_version, i.dsh_version]),
      links: asArray(overview?.links).map((l) => [l.token, l.title, l.generation, l.disabled_at, l.updated_at, l.instance_status, l.instanceOnline, l.browsers, l.last_access_at]),
      rooms: asArray(overview?.activeRooms).map((r) => [r.token, r.browserClients, r.online]),
      uploads: asArray(overview?.uploads).length,
      passkeys: overview?.admin?.passkeyCount,
      username: overview?.admin?.username,
    });
  } catch { return ''; }
}

function scheduleAuditLiveRefresh() {
  if (!state.authenticated || state.currentView !== 'audit') return;
  if (auditLiveDebounce) window.clearTimeout(auditLiveDebounce);
  auditLiveDebounce = window.setTimeout(() => {
    auditLiveDebounce = null;
    if (state.authenticated && state.currentView === 'audit' && !state.modal) fetchAuditOnly({ quiet: true });
  }, 850);
}

function updateAuditSyncIndicator() {
  const indicator = $('#auditSyncState');
  if (!indicator) return;
  if (state.audit.loading) {
    indicator.innerHTML = `<span class="spinner spinner-sm" aria-hidden="true"></span><span>正在同步…</span>`;
  } else if (state.audit.error) {
    indicator.innerHTML = `<span class="muted">同步失败</span>`;
  } else {
    indicator.innerHTML = `${icon('checkCircle', 13)}<span>已与服务器同步</span>`;
  }
}

async function fetchAuditOnly({ quiet = false, clearExpanded = false } = {}) {
  if (!state.authenticated || state.currentView !== 'audit') return false;
  const seq = ++auditFetchSeq;
  state.audit.loading = true;
  state.audit.error = null;
  updateAuditSyncIndicator();
  try {
    const params = new URLSearchParams();
    const query = state.audit.query.trim();
    if (query) params.set('search', query);
    if (state.audit.type) params.set('type', state.audit.type);
    params.set('limit', '150');
    const data = await api(`/admin/api/audit?${params.toString()}`);
    if (seq !== auditFetchSeq || state.currentView !== 'audit') return false;
    if (clearExpanded) state.audit.expanded.clear();
    state.audit.events = Array.isArray(data.events) ? data.events : [];
    state.audit.total = num(data.total);
    state.audit.loading = false;
    state.audit.error = null;
    state.audit.loaded = true;
    updateAuditResults();
    return true;
  } catch (error) {
    if (error?.isAuth) return false;
    if (seq !== auditFetchSeq || state.currentView !== 'audit') return false;
    state.audit.loading = false;
    state.audit.error = error?.message || '审计日志加载失败，请稍后重试。';
    state.audit.loaded = true;
    if (!quiet && state.viewLoading === false) showToast(state.audit.error, 'error');
    updateAuditResults();
    return false;
  }
}

function renderAuditDetailCopy(label, value, display) {
  if (!value) return '';
  const text = String(value);
  return `<span><b class="muted" style="font-weight:600">${esc(label)}</b> <span class="mono break-all">${esc(display || text)}</span><button type="button" class="inline-icon-btn" data-copy="${esc(text)}" aria-label="复制${esc(label)}" title="复制${esc(label)}">${icon('copy', 13)}</button></span>`;
}

function renderAuditEntry(event) {
  const meta = getAuditMeta(event);
  const cat = auditCategoryClass(meta);
  const idText = String(event.id ?? '');
  const domId = `audit-detail-${idText.replace(/[^A-Za-z0-9_-]/g, '_')}`;
  const open = state.audit.expanded.has(idText);
  const actor = actorLabel(event.actor);
  const aClass = actorClass(event.actor);
  const detailMeta = [
    renderAuditDetailCopy('实例 ID', event.instanceId, event.instanceId),
    renderAuditDetailCopy('会话 ID', event.sessionId, event.sessionId),
  ].filter(Boolean).join('');
  return `
    <article class="audit-entry ${open ? 'is-open' : ''}" data-audit-entry="${esc(idText)}">
      <div class="audit-row">
        <span class="audit-mark ${cat}" aria-hidden="true">${icon(auditIconName(meta), 15)}</span>
        <div class="audit-main">
          <span class="audit-label">${esc(meta.label)}</span>
          <div class="audit-type-line"><span>${esc(event.type || 'unknown')}</span>${event.instanceId ? `<span>· 实例 ${esc(shortId(event.instanceId, 10))}</span>` : ''}${event.sessionId ? `<span>· 会话 ${esc(shortId(event.sessionId, 10))}</span>` : ''}</div>
        </div>
        <span class="audit-actor actor-${aClass}"><i class="actor-dot"></i>${esc(actor)}</span>
        <time class="audit-time" datetime="${validDate(event.at) ? esc(new Date(Number(event.at)).toISOString()) : ''}" title="${esc(fmtFull(event.at))}">${esc(fmtShort(event.at))}<small>${esc(relTime(event.at))}</small></time>
        <button type="button" class="audit-expand" data-action="toggle-audit" data-id="${esc(idText)}" aria-expanded="${open}" aria-controls="${esc(domId)}" title="${open ? '收起详情' : '查看详情'}"><span>${open ? '收起' : '详情'}</span>${icon('chevronDown', 14)}</button>
      </div>
      <div class="audit-detail" id="${esc(domId)}" ${open ? '' : 'hidden'}>
        <div class="audit-detail-meta">
          <span>${icon('clock', 13)}<span>${esc(fmtFull(event.at))}</span></span>
          <span>操作者：${esc(actor)}（${esc(String(event.actor || 'unknown'))}）</span>
          ${detailMeta}
        </div>
        <span class="audit-detail-label">DETAIL JSON</span>
        <pre class="audit-detail-json">${esc(prettyDetail(event.detail))}</pre>
      </div>
    </article>`;
}

function renderAuditResults() {
  const a = state.audit;
  const hasQuery = a.query.trim() !== '';
  const hasType = a.type !== '';
  const hasFilters = hasQuery || hasType;
  const countText = hasFilters
    ? `匹配 <strong>${a.events.length}</strong> 条 · 全部 ${a.total} 条记录`
    : `共 <strong>${a.total}</strong> 条审计记录`;
  const filterNote = hasFilters ? ` · 当前筛选${hasQuery ? `「${esc(a.query.trim())}」` : ''}${hasType ? `「${esc(getAuditMeta({ type: a.type }).label)}」` : ''}` : '';
  let out = `
    <div class="audit-count-line">
      <span>${countText}${filterNote} ${hasFilters ? '<button type="button" class="link-btn" data-action="reset-audit-filters">清除筛选</button>' : ''}</span>
      <span class="audit-auto-note" id="auditSyncState"></span>
    </div>`;
  if (a.error) {
    out += `<div class="audit-error-wrap"><div class="form-alert" role="alert">${icon('alert', 16)}<span>${esc(a.error)}</span></div></div>`;
  }
  if (!a.events.length) {
    if (a.error) {
      out += `<div class="empty-state">
        <span class="empty-icon orange">${icon('wifiOff', 24)}</span>
        <h3>暂时无法加载日志</h3>
        <p>${esc(a.error)}</p>
        <button type="button" class="btn btn-primary btn-sm" data-action="refresh-audit">${icon('refresh', 15)}<span>重新加载</span></button>
      </div>`;
    } else if (hasFilters) {
      out += `<div class="empty-state">
        <span class="empty-icon orange">${icon('search', 24)}</span>
        <h3>没有匹配的审计事件</h3>
        <p>尝试缩短关键词，或切换到其他事件类型。当前显示最近 150 条符合条件的记录。</p>
        <button type="button" class="btn btn-soft btn-sm" data-action="reset-audit-filters">清除筛选条件</button>
      </div>`;
    } else {
      out += `<div class="empty-state">
        <span class="empty-icon">${icon('activity', 24)}</span>
        <h3>还没有审计事件</h3>
        <p>登录、创建连接密钥、接入实例以及重置会话链接等操作都会记录在这里。</p>
      </div>`;
    }
    return out;
  }
  out += `<div class="audit-column-head" aria-hidden="true"><span></span><span>事件</span><span>操作者</span><span>发生时间</span><span style="text-align:right">详情</span></div>
    <div class="audit-list">${a.events.map(renderAuditEntry).join('')}</div>`;
  return out;
}

function updateAuditResults() {
  const host = $('#auditResultsHost');
  if (host) host.innerHTML = renderAuditResults();
}

function renderAudit() {
  const meta = VIEW_META.audit;
  const a = state.audit;
  const typeOptions = Object.entries(AUDIT_META)
    .map(([type, info]) => `<option value="${esc(type)}" ${a.type === type ? 'selected' : ''}>${esc(info.label)} · ${esc(type)}</option>`).join('');
  const extraOption = a.type && !Object.prototype.hasOwnProperty.call(AUDIT_META, a.type)
    ? `<option value="${esc(a.type)}" selected>${esc(a.type)}</option>` : '';
  return `
    <div class="view-head">
      <div class="view-head-copy">
        <p class="eyebrow">${esc(meta.kicker)}</p>
        <h1>${esc(meta.title)}</h1>
        <p>${esc(meta.desc)}</p>
      </div>
      <div class="view-actions">
        <button type="button" class="btn btn-ghost btn-sm" data-action="refresh-audit">${icon('refresh', 15)}<span>刷新日志</span></button>
      </div>
    </div>
    <section class="panel panel-flush audit-panel" aria-labelledby="auditTitle">
      <div class="panel-head">
        <div class="panel-heading">
          <span class="panel-kicker">SECURITY & ACTIVITY TRAIL</span>
          <h2 class="panel-title" id="auditTitle">操作与事件记录</h2>
          <p class="panel-sub">时间以你的本地时区显示。点击「详情」展开完整 JSON 与关联标识。</p>
        </div>
      </div>
      <div class="toolbar">
        <form class="audit-toolbar" id="auditFilterForm" role="search" novalidate>
          <div class="search-box">
            ${icon('search', 16)}
            <input class="input" id="auditSearch" type="search" value="${esc(a.query)}" placeholder="搜索事件类型、操作者、实例或详情…" autocomplete="off" aria-label="搜索审计日志" maxlength="120">
            <button type="button" class="search-clear" id="auditSearchClear" data-action="clear-audit-search" aria-label="清除审计搜索" ${a.query ? '' : 'hidden'}>${icon('x', 14)}</button>
          </div>
          <select class="input" id="auditType" aria-label="按事件类型筛选">
            <option value="">全部事件类型</option>
            ${typeOptions}${extraOption}
          </select>
          <button type="submit" class="btn btn-soft">${icon('refresh', 15)}<span>刷新</span></button>
        </form>
      </div>
      <div id="auditResultsHost">${renderAuditResults()}</div>
    </section>`;
}

/* --------------------------------------------------------------------------
   Settings, admin sessions, passkeys
   -------------------------------------------------------------------------- */

function renderSettings() {
  if (!state.settingsData) return renderSkeleton('settings');
  const meta = VIEW_META.settings;
  const settings = isObj(state.settingsData.settings) ? state.settingsData.settings : {};
  const sessions = asArray(state.settingsData.sessions).slice().sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)));
  const ov = state.overview || {};
  const sys = isObj(ov.system) ? ov.system : {};
  const db = isObj(sys.database) ? sys.database : {};
  const dbHealthy = db.exists !== false && num(db.bytes) > 0;
  const passkeys = asArray(state.passkeys);
  const passkeyCount = Number(state.passkeyCount) || passkeys.length;
  const passkeyRows = passkeys.map((item) => {
    const id = String(item.id || '');
    const name = String(item.name || '通行密钥');
    const bits = [`创建于 ${fmtShort(item.createdAt)}`];
    if (validDate(item.lastUsedAt)) bits.push(`最近使用 ${fmtShort(item.lastUsedAt)}`);
    bits.push(item.backedUp ? '可同步' : '仅此设备');
    return `<div class="passkey-row">
      <span class="passkey-icon">${icon('shieldCheck', 18)}</span>
      <div class="passkey-copy">
        <strong>${esc(name)}</strong>
        <span class="passkey-meta">${esc(bits.join(' · '))}</span>
      </div>
      <div class="passkey-actions">
        <button type="button" class="btn btn-soft btn-sm" data-action="rename-passkey" data-id="${esc(id)}">${icon('edit', 14)}<span>重命名</span></button>
        <button type="button" class="btn btn-outline-danger btn-sm" data-action="delete-passkey" data-id="${esc(id)}" data-name="${esc(name)}">${icon('trash', 14)}<span>删除</span></button>
      </div>
    </div>`;
  }).join('');
  const heapUsed = num(sys.heapUsedBytes);
  const heapTotal = num(sys.heapTotalBytes);
  const publicUrl = String(settings.public_url ?? ov.publicUrl ?? '');
  const enrollTtl = settings.enrollment_ttl_minutes ?? 15;
  const uploadTtl = settings.upload_ttl_seconds ?? 300;
  const transcriptView = ['compact', 'standard', 'detailed', 'verbose'].includes(settings.transcript_view) ? settings.transcript_view : 'compact';

  const sessionRows = sessions.map((session) => {
    const current = Boolean(session.current);
    const id = String(session.id ?? '');
    return `
      <div class="session-item ${current ? 'is-current' : ''}">
        <div class="session-main">
          <div class="session-title-row">
            <strong>${current ? '当前会话' : '登录会话'} · ${esc(shortId(id, 12))}</strong>
            ${current ? '<span class="status-pill tone-online">当前使用</span>' : ''}
          </div>
          <div class="session-meta">
            <span>登录于 <b title="${esc(fmtFull(session.createdAt))}">${esc(fmtShort(session.createdAt))}</b></span>
            <span>最近活动 <b>${relTag(session.lastSeenAt, '未知')}</b></span>
            <span>空闲到期 <b title="${esc(fmtFull(session.expiresAt))}">${esc(relTime(session.expiresAt))}</b></span>
            <span>绝对到期 <b title="${esc(fmtFull(session.absoluteExpiresAt))}">${esc(fmtShort(session.absoluteExpiresAt))}</b></span>
          </div>
          <div class="session-ua">${esc(session.ip || 'IP 未知')} · ${esc(session.userAgent || '未知客户端')}</div>
        </div>
        <div class="session-actions">
          ${current
            ? `<button type="button" class="btn btn-soft btn-sm" data-action="revoke-session" data-id="${esc(id)}" data-current="true">退出当前会话</button>`
            : `<button type="button" class="btn btn-outline-danger btn-sm" data-action="revoke-session" data-id="${esc(id)}" data-current="false">${icon('logout', 14)}<span>撤销会话</span></button>`}
        </div>
      </div>`;
  }).join('');
  const otherCount = sessions.filter((session) => !session.current).length;

  return `
    <div class="view-head">
      <div class="view-head-copy">
        <p class="eyebrow">${esc(meta.kicker)}</p>
        <h1>${esc(meta.title)}</h1>
        <p>${esc(meta.desc)}</p>
      </div>
      <div class="view-actions">
        <span id="settingsAccountBadge" class="status-pill tone-online">账号 ${esc(state.username || '')} · 管理员</span>
        <span id="settingsPasskeyBadge" class="status-pill ${passkeyCount > 0 ? 'tone-online' : 'tone-offline'}">${passkeyCount} 个通行密钥</span>
      </div>
    </div>

    <div class="settings-grid settings-single">
      <section class="panel settings-panel appearance-panel" aria-labelledby="appearanceTitle">
        <div class="panel-head">
          <div class="panel-heading">
            <span class="panel-kicker">APPEARANCE</span>
            <h2 class="panel-title" id="appearanceTitle">外观与主题色</h2>
            <p class="panel-sub">默认跟随系统深色模式，并提供五套主题色。外观偏好保存在当前浏览器，不影响中继服务或其他设备。</p>
          </div>
        </div>
        <div class="panel-body">${renderThemeSettings()}</div>
      </section>
    </div>

    <div class="settings-grid settings-single">
      <section class="panel settings-panel" aria-labelledby="adminAccountTitle">
        <div class="panel-head">
          <div class="panel-heading">
            <span class="panel-kicker">ADMIN ACCOUNT</span>
            <h2 class="panel-title" id="adminAccountTitle">管理员账号</h2>
            <p class="panel-sub">设置登录页显示的唯一管理员名称。登录仍然只使用通行密钥。</p>
          </div>
        </div>
        <div class="panel-body">
          <form class="settings-form form-stack" data-form="admin-account" id="adminAccountForm" novalidate>
            <div class="form-alert" data-form-alert="admin-account" role="alert" hidden></div>
            <div class="field">
              <label class="field-label" for="settingsAdminUsername">管理员名称</label>
              <input class="input" id="settingsAdminUsername" name="username" type="text" value="${esc(state.username || '')}" autocomplete="off" spellcheck="false" required maxlength="32">
              <p class="field-hint">1–32 个字符。修改后登录页和其他已登录页面会显示新名称；通行密钥和当前登录会话不受影响。</p>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn-primary">${icon('check', 16)}<span>保存管理员名称</span></button>
              <span class="field-hint">修改会记录到审计日志。</span>
            </div>
          </form>
        </div>
      </section>
    </div>

    <div class="settings-grid">
      <section class="panel settings-panel" aria-labelledby="serviceSettingsTitle">
        <div class="panel-head">
          <div class="panel-heading">
            <span class="panel-kicker">RELAY & UPLOADS</span>
            <h2 class="panel-title" id="serviceSettingsTitle">公开地址与时限</h2>
            <p class="panel-sub">配置中继服务的公开访问地址，以及连接密钥与临时上传的默认时限。</p>
          </div>
        </div>
        <div class="panel-body">
          <form class="settings-form form-stack" data-form="settings" id="settingsForm" novalidate>
            <div class="form-alert" data-form-alert="settings" role="alert" hidden></div>
            <div class="form-grid">
              <div class="field span-2">
                <label class="field-label" for="settingsPublicUrl">公开地址（Public URL）</label>
                <input class="input" id="settingsPublicUrl" name="public_url" type="url" value="${esc(publicUrl)}" placeholder="https://relay.example.com" autocomplete="off" spellcheck="false" required maxlength="500" aria-describedby="settingsPublicUrlHint">
                <p class="field-hint" id="settingsPublicUrlHint">用于生成会话链接，必须是有效的 http(s) 地址，不能包含账号、查询参数或片段；末尾的斜杠会被规范化。</p>
              </div>
              <div class="field">
                <label class="field-label" for="settingsEnrollTtl">连接密钥默认有效期</label>
                <div class="input-unit">
                  <input class="input" id="settingsEnrollTtl" name="enrollment_ttl_minutes" type="number" inputmode="numeric" min="1" max="1440" step="1" value="${esc(enrollTtl)}" required>
                  <span>分钟</span>
                </div>
                <p class="field-hint">范围 1–1440 分钟。生成密钥时的预设选项之一。</p>
              </div>
              <div class="field">
                <label class="field-label" for="settingsUploadTtl">上传临时数据保留时间</label>
                <div class="input-unit">
                  <input class="input" id="settingsUploadTtl" name="upload_ttl_seconds" type="number" inputmode="numeric" min="30" max="3600" step="1" value="${esc(uploadTtl)}" required>
                  <span>秒</span>
                </div>
                <p class="field-hint">范围 30–3600 秒。超时未完成的上传会被清理。</p>
              </div>
              <div class="field">
                <label class="field-label" for="settingsTranscriptView">工作步骤展示</label>
                <select class="input" id="settingsTranscriptView" name="transcript_view">
                  <option value="compact" ${transcriptView === 'compact' ? 'selected' : ''}>简洁（过程合并，默认）</option>
                  <option value="standard" ${transcriptView === 'standard' ? 'selected' : ''}>标准（过程逐项单行）</option>
                  <option value="detailed" ${transcriptView === 'detailed' ? 'selected' : ''}>详细（两行工具卡）</option>
                  <option value="verbose" ${transcriptView === 'verbose' ? 'selected' : ''}>完全展开（全部详情）</option>
                </select>
                <p class="field-hint">全局设置，对所有会话的网页生效；默认简洁。</p>
              </div>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn-primary">${icon('check', 16)}<span>保存服务设置</span></button>
              <span class="field-hint">修改立即生效，并会记录到审计日志。</span>
            </div>
          </form>
        </div>
      </section>

      <section class="panel settings-panel" aria-labelledby="systemInfoTitle">
        <div class="panel-head">
          <div class="panel-heading">
            <span class="panel-kicker">SYSTEM SNAPSHOT</span>
            <h2 class="panel-title" id="systemInfoTitle">服务信息</h2>
            <p class="panel-sub">当前中继进程的只读运行信息。</p>
          </div>
          <span class="system-signal"><span class="system-signal-dot ${dbHealthy ? '' : 'warn'}"></span><span class="status-pill no-dot tone-${dbHealthy ? 'online' : 'expired'}">${dbHealthy ? '运行正常' : '需要关注'}</span></span>
        </div>
        <div class="panel-body">
          <ul class="settings-service-list">
            <li><span>服务版本</span><strong class="mono">v${esc(ov.version ?? '—')}</strong></li>
            <li><span>已运行</span><strong class="mono">${esc(fmtDuration(ov.uptimeSeconds))}</strong></li>
            <li><span>数据库</span><strong>${dbHealthy ? '正常' : db.exists === false ? '尚未创建' : '空数据库'} · ${esc(fmtBytes(db.bytes))}</strong></li>
            <li><span>堆内存</span><strong>${esc(fmtBytes(heapUsed))} / ${esc(fmtBytes(heapTotal))}</strong></li>
            <li><span>运行环境</span><strong class="mono">Node ${esc(sys.node ?? '—')} · ${esc(sys.platform ?? '—')}/${esc(sys.arch ?? '—')}</strong></li>
            <li><span>进程 PID</span><strong class="mono">${esc(sys.pid ?? '—')}</strong></li>
          </ul>
        </div>
        <div class="panel-foot" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <span class="field-hint">公开状态页可供收到通知的人确认服务在线。</span>
          <a class="link-arrow" href="/relay/" target="_blank" rel="noopener noreferrer"><span>查看状态页</span>${icon('arrowUpRight', 14)}</a>
        </div>
      </section>
    </div>

    <div class="settings-grid">
      <section class="panel settings-panel" aria-labelledby="passkeysTitle">
        <div class="panel-head">
          <div class="panel-heading">
            <span class="panel-kicker">PASSKEY CREDENTIALS</span>
            <h2 class="panel-title" id="passkeysTitle">通行密钥</h2>
            <p class="panel-sub">登录 DSH Relay Server 时使用浏览器或密码管理器中的通行密钥；密码和一次性动态验证码已不再使用。</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-action="add-passkey">${icon('plus', 15)}<span>添加通行密钥</span></button>
        </div>
        <div class="panel-body">
          <div class="passkey-list">
            ${passkeyRows || `<div class="empty-state"><span class="empty-icon">${icon('shield', 24)}</span><h3>尚未登记通行密钥</h3><p>请在服务器终端执行 <code>npm run cli -- reset-admin</code> 后重新初始化账号。</p></div>`}
          </div>
          <div class="auth-hint-box" style="margin-top:14px">
            ${icon('shield', 16)}
            <p>至少保留一个通行密钥。全部丢失时，在服务器上执行 <code>npm run cli -- reset-admin</code> 重新开始。</p>
          </div>
        </div>
      </section>
    </div>

    <section class="panel settings-panel session-panel" aria-labelledby="adminSessionsTitle">
      <div class="panel-head">
        <div class="panel-heading">
          <span class="panel-kicker">ADMIN SESSIONS</span>
          <h2 class="panel-title" id="adminSessionsTitle">已登录的浏览器会话</h2>
          <p class="panel-sub">每个会话代表一次登录。撤销后，对应浏览器会立即退出登录。</p>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" data-action="revoke-other-sessions" ${otherCount === 0 ? 'disabled' : ''}>${icon('logout', 15)}<span>撤销其他会话${otherCount ? `（${otherCount}）` : ''}</span></button>
      </div>
      <div class="panel-body">
        ${sessionRows || `<div class="empty-state"><span class="empty-icon">${icon('shield', 24)}</span><h3>没有活动的登录会话</h3><p>重新登录后会在这里显示新的会话。</p></div>`}
      </div>
    </section>`;
}

async function addPasskeyFlow(btn) {
  if (!passkeySupported()) {
    showToast('当前浏览器不支持通行密钥（WebAuthn）。', 'error');
    return;
  }
  setBusy(btn, true, '等待通行密钥…');
  try {
    const options = await api('/admin/api/passkeys/options', { method: 'POST', csrf: true, body: {} });
    let credential;
    try { credential = await navigator.credentials.create(creationOptionsToPublicKey(options.options)); }
    catch (error) { throw new UiError(passkeyErrorMessage(error), 0, error?.name || 'passkey_cancelled'); }
    if (!credential) throw new UiError('已取消通行密钥注册。', 0, 'passkey_cancelled');
    await api('/admin/api/passkeys', {
      method: 'POST', csrf: true, body: { flowId: options.flowId, response: registrationCredentialJSON(credential) },
    });
    showToast('已添加新的通行密钥。', 'success');
    await loadView('settings', { skeleton: false, quiet: true });
  } catch (error) {
    if (btn?.isConnected) setBusy(btn, false);
    if (!error?.isAuth) showToast(error?.message || '无法添加通行密钥，请稍后重试。', 'error');
  }
}

function openRenamePasskeyModal(btn) {
  const id = String(btn?.dataset.id || '');
  const passkey = asArray(state.passkeys).find((item) => String(item.id) === id);
  if (!passkey) return;
  const original = String(passkey.name || '通行密钥');
  openModal({
    title: '重命名通行密钥',
    eyebrow: '通行密钥名称',
    size: 'sm',
    body: `
      <form id="renamePasskeyForm" class="form-stack" data-form="rename-passkey" data-id="${esc(id)}" data-original="${esc(original)}" novalidate>
        <div class="form-alert" data-form-alert role="alert" hidden></div>
        <div class="field">
          <label class="field-label" for="passkeyRenameInput">通行密钥名称</label>
          <input class="input" id="passkeyRenameInput" name="name" type="text" value="${esc(original)}" maxlength="80" autocomplete="off" spellcheck="false" required data-autofocus>
          <p class="field-hint">只修改这里显示的名称，不会改变通行密钥本身，也不影响使用它登录。</p>
        </div>
      </form>`,
    footer: `<button type="button" class="btn btn-ghost" data-action="close-modal">取消</button><button type="submit" class="btn btn-primary" form="renamePasskeyForm" data-passkey-rename-submit disabled>${icon('check', 16)}<span>保存名称</span></button>`,
  });
  window.requestAnimationFrame(() => {
    const input = $('#passkeyRenameInput', currentModalRoot());
    if (input instanceof HTMLInputElement && input.isConnected) {
      try { input.focus({ preventScroll: true }); input.select(); } catch { /* no-op */ }
    }
  });
}

function updatePasskeyRenameState(form) {
  if (!form) return;
  const input = form.querySelector('[name="name"]');
  const save = form.closest('.modal-card')?.querySelector('[data-passkey-rename-submit]');
  if (!(input instanceof HTMLInputElement) || !(save instanceof HTMLButtonElement) || save.dataset.busy === '1') return;
  const name = input.value.trim();
  save.disabled = !name || name === String(form.dataset.original ?? '').trim();
}

async function submitRenamePasskey(form) {
  const id = String(form.dataset.id || '');
  const original = String(form.dataset.original ?? '').trim();
  const input = form.querySelector('[name="name"]');
  const alertBox = form.querySelector('[data-form-alert]');
  const submit = form.closest('.modal-card')?.querySelector('[data-passkey-rename-submit]');
  if (!(input instanceof HTMLInputElement) || !(submit instanceof HTMLButtonElement) || submit.dataset.busy === '1') return;
  const name = input.value.trim();
  if (!name) {
    setFormAlert(alertBox, '请输入通行密钥名称。');
    input.focus();
    return;
  }
  if (name === original) { updatePasskeyRenameState(form); return; }
  setFormAlert(alertBox, '');
  setBusy(submit, true, '保存中…');
  try {
    const data = await api('/admin/api/passkeys/rename', { method: 'POST', csrf: true, body: { id, name } });
    if (Array.isArray(data?.passkeys)) {
      state.passkeys = data.passkeys;
      state.passkeyCount = data.passkeys.length;
    }
    closeModal();
    showToast('通行密钥名称已更新', 'success', { duration: 2600 });
    await loadView('settings', { skeleton: false, quiet: true });
  } catch (error) {
    if (submit.isConnected) {
      setBusy(submit, false);
      updatePasskeyRenameState(form);
    }
    if (!error?.isAuth) setFormAlert(alertBox, error?.message || '重命名失败，请稍后重试。');
  }
}

async function deletePasskeyFlow(btn) {
  const id = btn.dataset.id || '';
  const name = btn.dataset.name || '此通行密钥';
  if (!id) return;
  const confirmed = await confirmDialog({
    title: '删除通行密钥？',
    eyebrow: '删除通行密钥',
    message: `将删除通行密钥「<strong>${esc(name)}</strong>」。删除后，对应密码管理器或设备不能再用它登录 DSH Relay Server。`,
    confirmText: '删除通行密钥',
    warning: '请确认仍有另一个可用的通行密钥，避免把自己锁在 DSH Relay Server 之外。',
  });
  if (!confirmed) return;
  setBusy(btn, true, '正在删除…');
  try {
    await api('/admin/api/passkeys/delete', { method: 'POST', csrf: true, body: { id } });
    showToast('通行密钥已删除。', 'success');
    await loadView('settings', { skeleton: false, quiet: true });
  } catch (error) {
    if (btn?.isConnected) setBusy(btn, false);
    if (!error?.isAuth) showToast(error?.message || '删除通行密钥失败，请稍后重试。', 'error');
  }
}

async function submitSettings(form) {
  const alertBox = form.querySelector('[data-form-alert]');
  const publicInput = form.querySelector('[name="public_url"]');
  const enrollInput = form.querySelector('[name="enrollment_ttl_minutes"]');
  const uploadInput = form.querySelector('[name="upload_ttl_seconds"]');
  const transcriptViewInput = form.querySelector('[name="transcript_view"]');
  const submit = form.querySelector('button[type="submit"]');
  const publicUrl = String(publicInput?.value || '').trim();
  const enrollTtl = Number(enrollInput?.value);
  const uploadTtl = Number(uploadInput?.value);
  const transcriptView = ['compact', 'standard', 'detailed', 'verbose'].includes(transcriptViewInput?.value) ? transcriptViewInput.value : 'compact';
  if (!publicUrl) { setFormAlert(alertBox, '请填写公开地址。'); publicInput?.focus(); return; }
  let parsedUrl = null;
  try { parsedUrl = new URL(publicUrl); } catch { parsedUrl = null; }
  if (!parsedUrl || (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    setFormAlert(alertBox, '公开地址必须是有效的 http(s) URL，不能包含账号、查询参数或片段。');
    publicInput?.focus();
    return;
  }
  if (!Number.isFinite(enrollTtl) || enrollTtl < 1 || enrollTtl > 1440 || !Number.isInteger(enrollTtl)) {
    setFormAlert(alertBox, '连接密钥默认有效期必须是 1 到 1440 之间的整数分钟。');
    enrollInput?.focus();
    return;
  }
  if (!Number.isFinite(uploadTtl) || uploadTtl < 30 || uploadTtl > 3600 || !Number.isInteger(uploadTtl)) {
    setFormAlert(alertBox, '上传临时数据保留时间必须是 30 到 3600 之间的整数秒。');
    uploadInput?.focus();
    return;
  }
  setFormAlert(alertBox, '');
  setBusy(submit, true, '正在保存…');
  try {
    await api('/admin/api/settings', { method: 'POST', csrf: true, body: { public_url: publicUrl, enrollment_ttl_minutes: enrollTtl, upload_ttl_seconds: uploadTtl, transcript_view: transcriptView } });
    showToast('服务设置已保存', 'success');
    await loadView('settings', { skeleton: false, quiet: true });
  } catch (error) {
    if (submit?.isConnected) setBusy(submit, false);
    if (!error?.isAuth) {
      if (alertBox?.isConnected) setFormAlert(alertBox, error?.message || '保存失败，请稍后重试。');
      else showToast(error?.message || '保存失败，请稍后重试。', 'error');
    }
  }
}

async function submitAdminAccount(form) {
  const alertBox = form.querySelector('[data-form-alert]');
  const input = form.querySelector('[name="username"]');
  const submit = form.querySelector('button[type="submit"]');
  const parsed = cleanAdminUsername(input?.value);
  if (parsed.error) { setFormAlert(alertBox, parsed.error); input?.focus(); return; }
  setFormAlert(alertBox, '');
  setBusy(submit, true, '正在保存…');
  try {
    const data = await api('/admin/api/account/rename', {
      method: 'POST', csrf: true, body: { username: parsed.username },
    });
    state.username = String(data.username || parsed.username);
    state.boot = { ...(state.boot || {}), username: state.username };
    showToast('管理员名称已更新', 'success');
    await loadView('settings', { skeleton: false, quiet: true });
  } catch (error) {
    if (submit?.isConnected) setBusy(submit, false);
    if (!error?.isAuth) {
      if (alertBox?.isConnected) setFormAlert(alertBox, error?.message || '保存失败，请稍后重试。');
      else showToast(error?.message || '保存失败，请稍后重试。', 'error');
    }
  }
}

async function revokeSessionFlow(btn) {
  const id = btn.dataset.id || '';
  const isCurrent = btn.dataset.current === 'true';
  const session = asArray(state.settingsData?.sessions).find((item) => String(item.id) === id);
  const confirmed = await confirmDialog(isCurrent ? {
    title: '退出当前登录会话？',
    eyebrow: '退出当前会话',
    message: '退出后，当前浏览器会立即返回登录页面，需要使用通行密钥重新登录。',
    confirmText: '退出当前会话',
    warning: '本页面上尚未保存的输入将会丢失。',
  } : {
    title: '撤销这个登录会话？',
    eyebrow: '撤销会话',
    message: `将撤销登录会话 <span class="mono">${esc(shortId(id, 12))}</span>${session?.ip ? `（IP ${esc(session.ip)}）` : ''}。`,
    confirmText: '确认撤销',
    warning: '对应浏览器会立即退出登录，需要使用通行密钥重新登录后才能进入 DSH Relay Server。',
  });
  if (!confirmed) return;
  setBusy(btn, true, isCurrent ? '正在退出…' : '撤销中…');
  try {
    const data = await api('/admin/api/sessions/revoke', { method: 'POST', csrf: true, body: { id } });
    if (isCurrent || data?.removedSelf === true) {
      expireSession('当前登录已退出，请重新登录。');
      return;
    }
    showToast('登录会话已撤销', 'success');
    await loadView('settings', { skeleton: false, quiet: true });
  } catch (error) {
    if (btn?.isConnected) setBusy(btn, false);
    if (!error?.isAuth) showToast(error?.message || '撤销失败，请稍后重试。', 'error');
  }
}

async function revokeOtherSessionsFlow(btn) {
  const sessions = asArray(state.settingsData?.sessions);
  const others = sessions.filter((item) => !item.current).length;
  if (!others) return;
  const confirmed = await confirmDialog({
    title: '撤销其他登录会话？',
    eyebrow: '批量撤销',
    message: `将撤销除当前会话外的 <strong>${others}</strong> 个登录会话。`,
    confirmText: '全部撤销',
    warning: '其他浏览器会立即退出登录，需要重新登录。当前会话会保留。',
  });
  if (!confirmed) return;
  setBusy(btn, true, '正在撤销…');
  try {
    await api('/admin/api/sessions/revoke', { method: 'POST', csrf: true, body: { others: true } });
    showToast('其他登录会话已撤销', 'success');
    await loadView('settings', { skeleton: false, quiet: true });
  } catch (error) {
    if (btn?.isConnected) setBusy(btn, false);
    if (!error?.isAuth) showToast(error?.message || '批量撤销失败，请稍后重试。', 'error');
  }
}

async function logoutFlow() {
  if (state.expiring) return;
  const btn = $('#logoutBtn');
  setBusy(btn, true, '退出中…');
  try {
    await api('/admin/api/logout', { method: 'POST', csrf: true, body: {} });
  } catch (error) {
    if (!error?.isAuth) {
      setBusy(btn, false);
      showToast(error?.message || '退出失败，请稍后重试。', 'error');
      return;
    }
    return;
  }
  state.authenticated = false;
  state.expiring = true;
  state.csrf = '';
  clearStoredSessionCaches();
  disconnectLive();
  state.sessionApi?.unmountSession?.();
  window.location.replace('/');
}

/* --------------------------------------------------------------------------
   Event wiring
   -------------------------------------------------------------------------- */

function toggleAuditRow(btn) {
  const id = btn.dataset.id || '';
  const entry = btn.closest('.audit-entry');
  if (!entry) return;
  const detail = entry.querySelector('.audit-detail');
  const open = !state.audit.expanded.has(id);
  if (open) state.audit.expanded.add(id); else state.audit.expanded.delete(id);
  entry.classList.toggle('is-open', open);
  if (detail) detail.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  btn.title = open ? '收起详情' : '查看详情';
  const label = btn.querySelector('span');
  if (label) label.textContent = open ? '收起' : '详情';
}

function viewInstanceLinks(btn, event) {
  if (event) event.preventDefault();
  state.filters.linksInstance = btn.dataset.id || null;
  state.filters.linksFilter = 'all';
  state.filters.linksQuery = '';
  if (state.currentView === 'links') {
    loadView('links', { skeleton: false });
  } else {
    void navigate('/links');
  }
}

async function onDelegatedClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  const copyTrigger = target.closest('[data-copy]');
  if (copyTrigger) {
    event.preventDefault();
    await copyText(copyTrigger.dataset.copy || '', copyTrigger);
    return;
  }

  const actionEl = target.closest('[data-action]');
  if (!actionEl || actionEl.disabled) return;
  const action = actionEl.dataset.action || '';
  switch (action) {
    case 'retry-boot':
      await boot();
      break;
    case 'retry-view':
      await loadView(state.currentView, { skeleton: true });
      break;
    case 'close-modal':
      closeModal();
      break;
    case 'toggle-token': {
      const token = actionEl.dataset.token || '';
      if (state.revealedTokens.has(token)) state.revealedTokens.delete(token); else state.revealedTokens.add(token);
      updateTokenVisibility(token);
      break;
    }
    case 'set-links-filter':
      state.filters.linksFilter = actionEl.dataset.filter || 'all';
      renderCurrentView();
      break;
    case 'clear-links-instance':
      state.filters.linksInstance = null;
      renderCurrentView();
      break;
    case 'reset-link-filters':
      state.filters.linksFilter = 'all';
      state.filters.linksInstance = null;
      state.filters.linksQuery = '';
      renderCurrentView();
      break;
    case 'clear-links-search': {
      state.filters.linksQuery = '';
      const input = $('#linkSearch');
      if (input) { input.value = ''; input.focus(); }
      updateLinksListHost();
      break;
    }
    case 'set-keys-filter':
      state.filters.keysFilter = actionEl.dataset.filter || 'all';
      renderCurrentView();
      break;
    case 'clear-keys-search': {
      state.filters.keysQuery = '';
      const input = $('#keySearch');
      if (input) { input.value = ''; input.focus(); }
      updateKeysListHost();
      break;
    }
    case 'reset-key-filters':
      state.filters.keysFilter = 'all';
      state.filters.keysQuery = '';
      renderCurrentView();
      break;
    case 'delete-key':
      await deleteKeyFlow(actionEl);
      break;
    case 'delete-instance':
      await deleteInstanceFlow(actionEl);
      break;
    case 'view-instance-links':
      viewInstanceLinks(actionEl, event);
      break;
    case 'reset-link':
      await resetLinkFlow(actionEl);
      break;
    case 'disable-link':
      await disableLinkFlow(actionEl);
      break;
    case 'toggle-audit':
      toggleAuditRow(actionEl);
      break;
    case 'refresh-audit':
      await fetchAuditOnly({ quiet: false });
      break;
    case 'clear-audit-search': {
      state.audit.query = '';
      state.audit.expanded.clear();
      if (auditDebounce) { window.clearTimeout(auditDebounce); auditDebounce = null; }
      const input = $('#auditSearch');
      if (input) { input.value = ''; input.focus(); }
      const clear = $('#auditSearchClear');
      if (clear) clear.hidden = true;
      await fetchAuditOnly({ quiet: true, clearExpanded: true });
      break;
    }
    case 'reset-audit-filters':
      state.audit.query = '';
      state.audit.type = '';
      state.audit.expanded.clear();
      if (auditDebounce) { window.clearTimeout(auditDebounce); auditDebounce = null; }
      renderCurrentView();
      await fetchAuditOnly({ quiet: true, clearExpanded: true });
      break;
    case 'revoke-session':
      await revokeSessionFlow(actionEl);
      break;
    case 'revoke-other-sessions':
      await revokeOtherSessionsFlow(actionEl);
      break;
    case 'add-passkey':
      await addPasskeyFlow(actionEl);
      break;
    case 'rename-passkey':
      openRenamePasskeyModal(actionEl);
      break;
    case 'delete-passkey':
      await deletePasskeyFlow(actionEl);
      break;
    case 'refresh-directory':
      await loadDirectory();
      break;
    case 'select-directory-instance':
      await selectDirectoryInstance(actionEl.dataset.id || '');
      break;
    case 'refresh-remote':
      await loadDirectory();
      break;
    case 'side-open-session':
      if (state.currentView === 'session' && state.activeSession
        && actionEl.dataset.instanceId === state.activeSession.instanceId
        && actionEl.dataset.sessionId === state.activeSession.sessionId) {
        closeNav();
        break;
      }
      await openRemoteSessionFlow(actionEl);
      break;
    case 'select-remote-workspace':
      await selectRemoteWorkspaceFlow(actionEl.dataset.id || '');
      break;
    case 'open-remote-session':
      await openRemoteSessionFlow(actionEl);
      break;
    case 'new-remote-session':
    case 'create-remote-session':
      await newRemoteSessionFlow(actionEl);
      break;
    case 'clear-workspace-search': {
      state.directory.workspaceQuery = '';
      const input = $('#workspaceSearch');
      if (input) { input.value = ''; input.focus(); }
      updateRemoteWorkspaceBrowser();
      break;
    }
    case 'clear-create-workspace-search': {
      state.creation.workspaceQuery = '';
      const input = $('#createWorkspaceSearch');
      if (input) { input.value = ''; input.focus(); }
      updateCreateWorkspacePanel();
      break;
    }
    case 'clear-create-model-search': {
      state.creation.modelQuery = '';
      const input = $('#createModelSearch');
      if (input) { input.value = ''; input.focus(); }
      updateCreateModelList();
      break;
    }
    case 'clear-session-cache':
      await clearSessionCacheFlow(actionEl);
      break;
    case 'clear-instance-cache':
      await clearInstanceCacheFlow(actionEl);
      break;
    case 'clear-all-cache':
      await clearAllCacheFlow(actionEl);
      break;
    default:
      break;
  }
}

async function onDelegatedSubmit(event) {
  const form = event.target instanceof HTMLFormElement ? event.target : null;
  if (!form) return;
  if (form.id === 'auditFilterForm') {
    event.preventDefault();
    if (auditDebounce) { window.clearTimeout(auditDebounce); auditDebounce = null; }
    state.audit.expanded.clear();
    await fetchAuditOnly({ quiet: false, clearExpanded: true });
    return;
  }
  const kind = form.dataset.form || '';
  if (!kind) return;
  event.preventDefault();
  switch (kind) {
    case 'rename-instance': await submitRenameInstance(form); break;
    case 'rename-passkey': await submitRenamePasskey(form); break;
    case 'create-key': await submitCreateKey(form); break;
    case 'settings': await submitSettings(form); break;
    case 'admin-account': await submitAdminAccount(form); break;
    case 'create-session': await submitCreateSession(form); break;
    default: break;
  }
}

function onDelegatedInput(event) {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
  if (target.id === 'linkSearch') {
    state.filters.linksQuery = target.value;
    updateLinksListHost();
    return;
  }
  if (target.id === 'keySearch') {
    state.filters.keysQuery = target.value;
    updateKeysListHost();
    return;
  }
  if (target.id === 'auditSearch') {
    state.audit.query = target.value;
    const clear = $('#auditSearchClear');
    if (clear) clear.hidden = !target.value;
    if (auditDebounce) window.clearTimeout(auditDebounce);
    auditDebounce = window.setTimeout(() => {
      auditDebounce = null;
      if (state.authenticated && state.currentView === 'audit') fetchAuditOnly({ quiet: true, clearExpanded: true });
    }, 340);
    return;
  }
  if (target.id === 'workspaceSearch') {
    state.directory.workspaceQuery = target.value;
    updateRemoteWorkspaceBrowser();
    return;
  }
  if (target.id === 'createWorkspaceSearch') {
    state.creation.workspaceQuery = target.value;
    updateCreateWorkspacePanel();
    return;
  }
  if (target.id === 'createModelSearch') {
    state.creation.modelQuery = target.value;
    updateCreateModelList();
    return;
  }
  const passkeyRenameForm = target.closest('form[data-form="rename-passkey"]');
  if (passkeyRenameForm) { updatePasskeyRenameState(passkeyRenameForm); return; }
  const renameForm = target.closest('form[data-form="rename-instance"]');
  if (renameForm) { updateRenameFormState(renameForm); return; }
}

function onDelegatedChange(event) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.id === 'auditType' && target instanceof HTMLSelectElement) {
    state.audit.type = target.value;
    state.audit.expanded.clear();
    if (auditDebounce) { window.clearTimeout(auditDebounce); auditDebounce = null; }
    fetchAuditOnly({ quiet: true, clearExpanded: true });
  } else if (target.id === 'sideInstanceSelect' && target instanceof HTMLSelectElement) {
    void selectDirectoryInstance(target.value);
  } else if (target.id === 'createInstanceSelect' && target instanceof HTMLSelectElement) {
    void selectDirectoryInstance(target.value);
  } else {
    const createForm = target.closest('#createSessionForm');
    if (!createForm) return;
    if (target instanceof HTMLInputElement && target.name === 'workspaceId') {
      state.directory.workspaceId = target.value;
      updateCreateWorkspacePanel();
    } else if (target instanceof HTMLInputElement && target.name === 'permissionPreset') {
      state.creation.permissionPreset = target.value;
      updateCreatePermissionUi();
    } else if (target instanceof HTMLInputElement && target.name === 'modelKey') {
      state.creation.modelKey = target.value;
      const choice = createModelChoices(state.directory.catalog).byKey.get(target.value);
      state.creation.reasoningEffort = choice?.defaultEffort || '';
      updateCreateModelSelection();
    } else if (target instanceof HTMLSelectElement && target.id === 'createEffortSelect') {
      state.creation.reasoningEffort = target.value;
    }
  }
}

function onDelegatedKeydown(event) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const renameForm = target.closest('form[data-form="rename-instance"]');
  if (renameForm && event.key === 'Escape' && target instanceof HTMLInputElement) {
    event.preventDefault();
    event.stopPropagation();
    target.value = String(renameForm.dataset.original ?? '');
    updateRenameFormState(renameForm);
    target.blur();
  }
}

function onAppLinkClick(event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download') || anchor.closest('[data-action]')) return;
  const rawHref = anchor.getAttribute('href') || '';
  if (rawHref.startsWith('#')) return; // in-page focus/scroll links keep native behavior
  let url;
  try { url = new URL(anchor.href, location.href); } catch { return; }
  if (url.origin !== location.origin) return;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const appPath = path === '/' || path === '/admin' || (path.startsWith('/admin/') && !path.startsWith('/admin/assets/'))
    || Boolean(PATH_VIEWS[path]) || /^\/s(?:\/[^/]*)?$/.test(path);
  if (!appPath) return;
  event.preventDefault();
  void navigate(`${url.pathname}${url.search}${url.hash}`);
}

function wireStaticChrome() {
  $('#menuBtn')?.addEventListener('click', openNav);
  $('#sidebarClose')?.addEventListener('click', closeNav);
  $('#navBackdrop')?.addEventListener('click', closeNav);
  $all('.nav-link').forEach((link) => link.addEventListener('click', closeNav));
  $('#refreshBtn')?.addEventListener('click', () => refreshAll({ manual: true }));
  $('#livePill')?.addEventListener('click', () => refreshAll({ manual: true }));
  $('#logoutBtn')?.addEventListener('click', logoutFlow);
  // Header/backdrop events are wired per modal in wireModalRoot().
  document.addEventListener('keydown', onGlobalKeydown);
  document.addEventListener('click', onDelegatedClick);
  document.addEventListener('click', onAppLinkClick);
  document.addEventListener('submit', onDelegatedSubmit);
  document.addEventListener('input', onDelegatedInput);
  document.addEventListener('change', onDelegatedChange);
  document.addEventListener('keydown', onDelegatedKeydown);
  window.addEventListener('popstate', () => { if (state.authenticated) void handleRoute(); });
  window.addEventListener('relay:session-info', handleSessionInfo);
  window.addEventListener('online', () => {
    if (!state.authenticated) return;
    if (!state.live.ws || state.live.ws.readyState === WebSocket.CLOSED || state.live.ws.readyState === WebSocket.CLOSING) connectLive();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.authenticated) {
      if (!state.live.ws || state.live.ws.readyState === WebSocket.CLOSED || state.live.ws.readyState === WebSocket.CLOSING) connectLive();
      updateRelativeTimes();
    }
  });
  window.setInterval(updateRelativeTimes, 30000);
}

function init() {
  initTheme();
  wireStaticChrome();
  boot();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
