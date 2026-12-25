/* DSH Relay Server — public status page health check */

import { initTheme } from '/relay/assets/theme.js';

initTheme();

const card = document.querySelector('#statusCard');
if (card) {
  const label = document.querySelector('#healthLabel');
  const detail = document.querySelector('#healthDetail');
  const time = document.querySelector('#healthTime');
  const errorNote = document.querySelector('#healthError');
  const retry = document.querySelector('#healthRetry');
  let busy = false;

  const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

  function setState(next, nextLabel, nextDetail, nextError = '') {
    card.dataset.state = next;
    if (label) label.textContent = nextLabel;
    if (detail) detail.textContent = nextDetail;
    if (errorNote) {
      errorNote.textContent = nextError;
      errorNote.hidden = !nextError;
    }
  }

  function setButtonBusy(value) {
    busy = value;
    if (!retry) return;
    retry.disabled = value;
    retry.setAttribute('aria-busy', value ? 'true' : 'false');
    retry.textContent = '';
    if (value) {
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      spinner.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.textContent = '正在检测…';
      retry.append(spinner, text);
    } else {
      const text = document.createElement('span');
      text.textContent = '重新检测';
      retry.append(text);
    }
  }

  async function checkHealth() {
    if (busy) return;
    setButtonBusy(true);
    setState('checking', '正在确认服务状态…', '正在请求 /healthz 健康检查…');
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch('/healthz', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (res.ok && data && data.ok === true) {
        setState('online', '中继服务在线', '中继服务正在正常运行，可以接收来自 DSH 插件的会话与连接。');
      } else {
        setState('offline', '暂时无法确认服务状态', '健康检查返回了异常响应。请稍后重试，或联系中继管理员。', `健康检查响应异常${res.status ? `（HTTP ${res.status}）` : ''}。`);
      }
    } catch (error) {
      const timedOut = error && error.name === 'AbortError';
      setState('offline', '暂时无法确认服务状态', '没有收到中继服务的健康检查响应。请检查网络连接后重试。', timedOut ? '健康检查超时，请稍后重试。' : '无法连接到中继服务，请稍后重试。');
    } finally {
      window.clearTimeout(timer);
      if (time) {
        const now = new Date();
        time.textContent = clock.format(now);
        time.setAttribute('datetime', now.toISOString());
      }
      setButtonBusy(false);
    }
  }

  retry?.addEventListener('click', checkHealth);
  checkHealth();
}
