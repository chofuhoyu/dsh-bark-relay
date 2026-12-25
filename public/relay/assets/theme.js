/* DSH Relay Server — appearance runtime.
   The color mode defaults to the OS preference and is stored per browser.
   theme-init.js applies the stored choice before first paint. */

const MODE_KEY = 'dsh-relay:color-mode';
const PALETTE_KEY = 'dsh-relay:theme-palette';
const MODES = [
  { id: 'system', label: '跟随系统', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>' },
  { id: 'light', label: '浅色', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>' },
  { id: 'dark', label: '深色', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/></svg>' },
];

const PALETTES = [
  { id: 'evergreen', label: '常青' },
  { id: 'tide', label: '潮汐' },
  { id: 'amber', label: '琥珀' },
  { id: 'dusk', label: '暮霞' },
  { id: 'graphite', label: '石墨' },
];

let mode = 'system';
let palette = 'evergreen';
let popover = null;
let activeTrigger = null;
let initialized = false;

function isMode(value) {
  return MODES.some((item) => item.id === value);
}

function isPalette(value) {
  return PALETTES.some((item) => item.id === value);
}

function readStoredMode() {
  try {
    const stored = window.localStorage.getItem(MODE_KEY);
    if (isMode(stored)) return stored;
  } catch (error) {
    /* Storage can be unavailable in private or embedded contexts. */
  }
  const fromRoot = document.documentElement.dataset.colorMode;
  return isMode(fromRoot) ? fromRoot : 'system';
}

function readStoredPalette() {
  try {
    const stored = window.localStorage.getItem(PALETTE_KEY);
    if (isPalette(stored)) return stored;
  } catch (error) {
    /* Storage can be unavailable in private or embedded contexts. */
  }
  const fromRoot = document.documentElement.dataset.themePalette;
  return isPalette(fromRoot) ? fromRoot : 'evergreen';
}

function systemPrefersDark() {
  try { return window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (error) { return false; }
}

function resolvedScheme(value = mode) {
  return value === 'system' ? (systemPrefersDark() ? 'dark' : 'light') : value;
}

function modeLabel(value = mode) {
  return MODES.find((item) => item.id === value)?.label || '跟随系统';
}

function paletteLabel(value = palette) {
  return PALETTES.find((item) => item.id === value)?.label || '常青';
}

function applyTheme({ persist = false } = {}) {
  const scheme = resolvedScheme();
  const root = document.documentElement;
  root.dataset.colorMode = mode;
  root.dataset.colorScheme = scheme;
  root.dataset.themePalette = palette;
  root.style.colorScheme = scheme;
  if (persist) {
    try {
      window.localStorage.setItem(MODE_KEY, mode);
      window.localStorage.setItem(PALETTE_KEY, palette);
    } catch (error) { /* ignored */ }
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const paper = window.getComputedStyle(root).getPropertyValue('--paper').trim();
    if (paper) meta.setAttribute('content', paper);
  }
  syncControls();
  document.dispatchEvent(new CustomEvent('relay:themechange', { detail: { mode, palette, scheme } }));
}

export function setColorMode(next) {
  if (!isMode(next)) return;
  mode = next;
  applyTheme({ persist: true });
}

export function setThemePalette(next) {
  if (!isPalette(next)) return;
  palette = next;
  applyTheme({ persist: true });
}

function syncControls() {
  const scheme = resolvedScheme();
  document.querySelectorAll('[data-theme-mode-option]').forEach((button) => {
    const selected = button.dataset.themeModeOption === mode;
    button.setAttribute('aria-checked', selected ? 'true' : 'false');
    button.tabIndex = selected ? 0 : -1;
  });
  document.querySelectorAll('[data-theme-palette-option]').forEach((button) => {
    const selected = button.dataset.themePaletteOption === palette;
    button.setAttribute('aria-checked', selected ? 'true' : 'false');
    button.tabIndex = selected ? 0 : -1;
  });
  document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
    button.setAttribute('aria-label', `外观与主题色：${paletteLabel()} · ${modeLabel()}，当前${scheme === 'dark' ? '深色' : '浅色'}`);
    button.title = '外观与主题色';
  });
}

function modeOptionsHTML() {
  return MODES.map((item) => `
    <button type="button" class="theme-mode-btn" role="radio" aria-checked="${item.id === mode ? 'true' : 'false'}" tabindex="${item.id === mode ? '0' : '-1'}" data-theme-mode-option="${item.id}">
      ${item.icon}
      <span>${item.label}</span>
    </button>`).join('');
}

function paletteOptionsHTML() {
  return PALETTES.map((item) => `
    <button type="button" class="theme-palette-btn" role="radio" aria-checked="${item.id === palette ? 'true' : 'false'}" tabindex="${item.id === palette ? '0' : '-1'}" data-theme-palette-option="${item.id}" title="${item.label}">
      <span class="theme-swatch" aria-hidden="true"></span>
      <span class="theme-palette-label">${item.label}</span>
    </button>`).join('');
}

export function renderThemeSettings() {
  return `
    <div class="theme-settings">
      <div class="theme-setting-row">
        <div class="theme-setting-copy">
          <strong>颜色模式</strong>
          <span>默认跟随系统外观；系统在浅色与深色之间切换时，页面会同步变化。</span>
        </div>
        <div class="theme-mode-row" role="radiogroup" aria-label="颜色模式">${modeOptionsHTML()}</div>
      </div>
      <div class="theme-setting-block">
        <div class="theme-setting-copy">
          <strong>主题色</strong>
          <span>五套主题色都提供浅色与深色版本，会同步调整品牌色、强调色与深色表面。</span>
        </div>
        <div class="theme-palette-grid" role="radiogroup" aria-label="主题色">${paletteOptionsHTML()}</div>
      </div>
      <p class="theme-settings-note">外观偏好保存在当前浏览器，不会修改中继服务或其他设备。</p>
    </div>`;
}

function popoverHTML() {
  return `
    <div class="theme-popover-head">
      <div>
        <strong>外观</strong>
        <span>颜色模式与主题色</span>
      </div>
      <button type="button" class="theme-popover-close" data-theme-close aria-label="关闭外观设置" title="关闭">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
      </button>
    </div>
    <div class="theme-popover-body">
      <div class="theme-field">
        <span class="theme-field-label">颜色模式</span>
        <div class="theme-mode-row" role="radiogroup" aria-label="颜色模式">${modeOptionsHTML()}</div>
      </div>
      <div class="theme-field">
        <span class="theme-field-label">主题色</span>
        <div class="theme-palette-grid" role="radiogroup" aria-label="主题色">${paletteOptionsHTML()}</div>
      </div>
      <p class="theme-popover-note">默认跟随系统。选择会保存在当前浏览器。</p>
    </div>`;
}

function ensurePopover() {
  if (popover) return popover;
  popover = document.createElement('div');
  popover.id = 'themePopover';
  popover.className = 'theme-popover';
  popover.hidden = true;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', '外观与主题色');
  popover.innerHTML = popoverHTML();
  document.body.append(popover);
  return popover;
}

function positionPopover(trigger) {
  const rect = trigger.getBoundingClientRect();
  const margin = 12;
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const left = Math.min(window.innerWidth - width - margin, Math.max(margin, rect.right - width));
  let top = rect.bottom + 8;
  if (top + height > window.innerHeight - margin) top = Math.max(margin, rect.top - height - 8);
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
}

function openPopover(trigger) {
  ensurePopover();
  activeTrigger?.setAttribute('aria-expanded', 'false');
  activeTrigger = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  popover.hidden = false;
  popover.innerHTML = popoverHTML();
  syncControls();
  positionPopover(trigger);
  popover.querySelector('[data-theme-mode-option][aria-checked="true"]')?.focus({ preventScroll: true });
}

function closePopover({ restoreFocus = false } = {}) {
  if (!popover || popover.hidden) return;
  popover.hidden = true;
  activeTrigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) activeTrigger?.focus({ preventScroll: true });
  activeTrigger = null;
}

function onDocumentClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const trigger = target.closest('[data-theme-toggle]');
  if (trigger) {
    event.preventDefault();
    if (popover && !popover.hidden && activeTrigger === trigger) closePopover();
    else openPopover(trigger);
    return;
  }
  const modeButton = target.closest('[data-theme-mode-option]');
  if (modeButton) {
    setColorMode(modeButton.dataset.themeModeOption);
    return;
  }
  const paletteButton = target.closest('[data-theme-palette-option]');
  if (paletteButton) {
    setThemePalette(paletteButton.dataset.themePaletteOption);
    return;
  }
  if (target.closest('[data-theme-close]')) {
    closePopover({ restoreFocus: true });
    return;
  }
  if (popover && !popover.hidden && !target.closest('#themePopover')) closePopover();
}

function onDocumentKeydown(event) {
  if (event.key === 'Escape' && popover && !popover.hidden) {
    event.preventDefault();
    closePopover({ restoreFocus: true });
    return;
  }
  const option = event.target instanceof Element
    ? event.target.closest('[data-theme-mode-option], [data-theme-palette-option]')
    : null;
  if (!option) return;
  const group = option.closest('[role="radiogroup"]');
  if (!group) return;
  const options = [...group.querySelectorAll('[data-theme-mode-option], [data-theme-palette-option]')];
  const current = options.indexOf(option);
  if (current === -1) return;
  let next = current;
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % options.length;
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + options.length) % options.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = options.length - 1;
  else return;
  event.preventDefault();
  const target = options[next];
  target.focus();
  if (target.dataset.themeModeOption) setColorMode(target.dataset.themeModeOption);
  else if (target.dataset.themePaletteOption) setThemePalette(target.dataset.themePaletteOption);
}

export function initTheme() {
  if (initialized) return;
  initialized = true;
  mode = readStoredMode();
  palette = readStoredPalette();
  applyTheme();
  ensurePopover();
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onDocumentKeydown);
  window.addEventListener('resize', () => {
    if (popover && !popover.hidden && activeTrigger) positionPopover(activeTrigger);
  });
  try {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { if (mode === 'system') applyTheme(); };
    if (media.addEventListener) media.addEventListener('change', onChange);
    else media.addListener(onChange);
  } catch (error) {
    /* Browsers without matchMedia simply keep the stored mode. */
  }
  window.addEventListener('storage', (event) => {
    if (event.key !== MODE_KEY && event.key !== PALETTE_KEY) return;
    mode = readStoredMode();
    palette = readStoredPalette();
    applyTheme();
  });
}
