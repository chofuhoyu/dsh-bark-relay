/**
 * Mount the installed dsh-auto-review-feedback browser bundle on the relay
 * page. The paired DSH instance serves this bundle over the relay, so plugin
 * updates carry their own card code, copy, and review rendering. The relay
 * only supplies the approval snapshot, the answer bridge, and the relative
 * host routes the bundle already knows how to call.
 */

const NAMESPACE = 'auto-review-feedback'
const API_PREFIX = '/api/auto-review-feedback/'
const KEY_OWNERS = [
  'a[href]', 'area[href]', 'button', 'summary',
  'input', 'select', 'textarea',
  '[contenteditable="true"]', '[contenteditable=""]',
  '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]', '[role="switch"]',
  '[role="tab"]', '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]',
  '[role="option"]', '[role="combobox"]', '[role="textbox"]', '[role="searchbox"]',
  '[role="slider"]', '[role="spinbutton"]',
].join(', ')

function reviewKey(sessionId, callId) {
  return `${sessionId}\u0000${callId}`
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function abortError() {
  return typeof DOMException === 'function'
    ? new DOMException('The request was aborted', 'AbortError')
    : Object.assign(new Error('The request was aborted'), { name: 'AbortError' })
}

function activeLocaleOf(config) {
  const target = String(config?.resolvedTargetLanguage ?? '').toLowerCase()
  return target.startsWith('en') ? 'en' : 'zh'
}

function isReviewSnapshot(value) {
  return value !== null
    && typeof value === 'object'
    && value.protocol === 1
    && typeof value.sessionId === 'string'
    && typeof value.callId === 'string'
    && typeof value.toolName === 'string'
    && value.reason !== null
    && typeof value.reason === 'object'
    && value.config !== null
    && typeof value.config === 'object'
    && value.translation !== null
    && typeof value.translation === 'object'
    && value.annotations !== null
    && typeof value.annotations === 'object'
}

/** Load one classic script once; failed loads can be retried. */
const scriptLoads = new Map()
function loadScript(src) {
  let pending = scriptLoads.get(src)
  if (pending !== undefined) return pending
  pending = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.async = true
    script.onload = () => { resolve() }
    script.onerror = () => {
      script.remove()
      scriptLoads.delete(src)
      reject(new Error(`无法加载 ${src}`))
    }
    document.head.appendChild(script)
  })
  scriptLoads.set(src, pending)
  return pending
}

function requireShim(id) {
  const React = globalThis.React
  const ReactDOM = globalThis.ReactDOM
  if (id === 'react') return React
  if (id === 'react-dom') return ReactDOM
  if (id === 'react/jsx-runtime' || id === 'react/jsx-dev-runtime') {
    const jsx = (type, props, key) => React.createElement(type, key === undefined ? props : { ...(props ?? {}), key })
    return { Fragment: React.Fragment, jsx, jsxs: jsx, jsxDEV: jsx }
  }
  if (id === 'react-dom/client') return { createRoot: ReactDOM.createRoot, hydrateRoot: ReactDOM.hydrateRoot }
  throw new Error(`不支持的模块：${id}`)
}

/**
 * Create the relay-side review card host.
 * @param {object} bridge - page services: token, answer(pid, outcome), isActive(), onReady().
 */
export function createReviewCards(bridge) {
  return new ReviewCards(bridge)
}

class ReviewCards {
  constructor(bridge) {
    this.bridge = bridge
    this.originalFetch = globalThis.fetch.bind(globalThis)
    this.snapshots = new Map()
    this.waiters = new Map()
    this.roots = new Map()
    this.registrations = new Map()
    this.dictionaries = undefined
    this.config = undefined
    this.activeLocale = 'zh'
    this.component = undefined
    this.select = undefined
    this.inject = undefined
    this.toastComponent = undefined
    this.host = null
    this.ready = false
    this.loading = false
    this.failed = false
    this.assetAttempts = 0
    this.retryTimer = undefined
    this.registration = undefined
    this.disposers = []
    this.installedFetch = false
    this.ensurePlugin = this.ensurePlugin.bind(this)
    this.fetch = this.fetch.bind(this)
    this.patchFetch()
  }

  /** Intercept the bundle's relative auto-review-feedback routes. */
  patchFetch() {
    if (this.installedFetch) return
    this.installedFetch = true
    globalThis.fetch = this.fetch
  }

  async fetch(input, init = {}) {
    let url
    try {
      url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, globalThis.location.href)
    } catch {
      return this.originalFetch(input, init)
    }
    const marker = url.pathname.indexOf(API_PREFIX)
    if (marker < 0) return this.originalFetch(input, init)
    const endpoint = url.pathname.slice(marker + API_PREFIX.length)
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    try {
      if (endpoint === 'config') return this.configResponse()
      if (endpoint === 'translation') return await this.translationResponse(url, signal)
      if (endpoint === 'annotations') return await this.annotationsResponse(url, signal)
      if (endpoint === 'note') return await this.noteResponse(input, init, signal)
      if (endpoint === 'delivery') return await this.deliveryResponse(url, signal)
    } catch (error) {
      return jsonResponse({ code: 'network', message: error instanceof Error ? error.message : String(error) }, 503)
    }
    return this.originalFetch(input, init)
  }

  configResponse() {
    if (this.config === undefined) return jsonResponse({ code: 'unavailable', message: 'review config is not ready' }, 503)
    return jsonResponse(this.config)
  }

  async translationResponse(url, signal) {
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const callId = url.searchParams.get('callId') ?? ''
    const snapshot = this.snapshots.get(reviewKey(sessionId, callId))?.review
    if (snapshot === undefined) return jsonResponse({ code: 'not-found', message: 'review is not pending' }, 404)
    const view = await this.waitFor('translation', reviewKey(sessionId, callId), snapshot.translation, signal)
    return jsonResponse(view)
  }

  async annotationsResponse(url, signal) {
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const callId = url.searchParams.get('callId') ?? ''
    const snapshot = this.snapshots.get(reviewKey(sessionId, callId))?.review
    if (snapshot === undefined) return jsonResponse({ code: 'not-found', message: 'review is not pending' }, 404)
    const current = snapshot.annotations
    if (current.status === 'ok' || current.status === 'failed') return jsonResponse(current)
    if (snapshot.config?.annotate === false) return jsonResponse(current)
    const token = this.bridge.token()
    const locale = url.searchParams.get('locale')
      ?? (this.activeLocale === 'en' ? 'en' : 'zh-CN')
    const query = new URLSearchParams({ callId, locale })
    const response = await this.originalFetch(
      `/relay/${encodeURIComponent(token)}/review/annotations?${query.toString()}`,
      {
        method: 'GET',
        headers: { accept: 'application/json' },
        cache: 'no-store',
        ...(signal === undefined ? {} : { signal }),
      },
    )
    if (!response.ok) return response
    const value = await response.json()
    return jsonResponse(value?.view ?? value)
  }

  async noteResponse(input, init, signal) {
    let body = init?.body
    if (input instanceof Request && body === undefined) body = await input.clone().text()
    if (typeof body !== 'string') return jsonResponse({ code: 'bad-request', message: 'note body is missing' }, 400)
    let value
    try { value = JSON.parse(body) } catch { return jsonResponse({ code: 'bad-request', message: 'note body must be JSON' }, 400) }
    const token = this.bridge.token()
    const response = await this.originalFetch(`/relay/${encodeURIComponent(token)}/review/note`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        callId: typeof value?.callId === 'string' ? value.callId : '',
        note: typeof value?.note === 'string' ? value.note : '',
        forward: value?.forward === true,
        ...(typeof value?.locale === 'string' ? { locale: value.locale } : {}),
      }),
      ...(signal === undefined ? {} : { signal }),
    })
    return response
  }

  async deliveryResponse(url, signal) {
    const callId = url.searchParams.get('callId') ?? ''
    const token = this.bridge.token()
    return this.originalFetch(`/relay/${encodeURIComponent(token)}/review/delivery?callId=${encodeURIComponent(callId)}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
  }

  waitFor(kind, key, current, signal) {
    if (current !== undefined && current.status !== 'loading') return Promise.resolve(current)
    return new Promise((resolve, reject) => {
      const waiter = {
        kind,
        key,
        resolve,
        reject,
        signal,
        cleanup: () => {
          if (signal !== undefined) signal.removeEventListener('abort', onAbort)
        },
      }
      const onAbort = () => {
        this.removeWaiter(waiter)
        reject(abortError())
      }
      if (signal !== undefined) {
        if (signal.aborted) { reject(abortError()); return }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      const id = `${kind}:${key}`
      let set = this.waiters.get(id)
      if (set === undefined) { set = new Set(); this.waiters.set(id, set) }
      set.add(waiter)
    })
  }

  removeWaiter(waiter) {
    const id = `${waiter.kind}:${waiter.key}`
    const set = this.waiters.get(id)
    if (set === undefined) return
    set.delete(waiter)
    if (set.size === 0) this.waiters.delete(id)
    waiter.cleanup()
  }

  resolveWaiters() {
    for (const [id, set] of [...this.waiters.entries()]) {
      for (const waiter of [...set]) {
        const snapshot = this.snapshots.get(waiter.key)?.review
        const view = snapshot?.[waiter.kind]
        if (view === undefined) {
          this.removeWaiter(waiter)
          waiter.resolve(waiter.kind === 'translation'
            ? { status: 'failed', targetLanguage: this.activeLocale === 'en' ? 'en' : 'zh-CN' }
            : { status: 'failed', targetLanguage: this.activeLocale === 'en' ? 'en' : 'zh-CN' })
          continue
        }
        if (view.status === 'loading') continue
        this.removeWaiter(waiter)
        waiter.resolve(view)
      }
      if (set.size === 0) this.waiters.delete(id)
    }
  }

  /** Refresh snapshots and mount or update the plugin card for each pending. */
  sync(pendingList, host) {
    if (host !== undefined) this.host = host
    const list = Array.isArray(pendingList) ? pendingList : []
    const live = new Map()
    for (const pending of list) {
      if (pending?.kind !== 'approval' || !isReviewSnapshot(pending.review)) continue
      const key = reviewKey(pending.review.sessionId, pending.review.callId)
      live.set(key, pending)
      this.snapshots.set(key, { pending, review: pending.review })
      this.config = pending.review.config
      this.activeLocale = activeLocaleOf(pending.review.config)
    }
    for (const [key, entry] of [...this.snapshots.entries()]) {
      if (live.has(key)) continue
      this.snapshots.delete(key)
      if (!this.ready) continue
      const roots = [...this.roots.entries()].filter(([, info]) => info.key === key)
      for (const [pid] of roots) this.removeRoot(pid)
      entry.pending = undefined
    }
    this.resolveWaiters()
    if (live.size > 0 && !this.ready && !this.loading && !this.failed) void this.ensurePlugin()
    if (!this.ready || this.host === null) return
    const keep = new Set()
    for (const pending of list) {
      if (!this.canRender(pending)) continue
      const pid = String(pending.id)
      keep.add(pid)
      this.render(pending)
    }
    for (const pid of [...this.roots.keys()]) {
      if (!keep.has(pid)) this.removeRoot(pid)
    }
  }

  buildApproval(pending) {
    const review = pending.review
    return {
      kind: 'approval',
      key: String(pending.id),
      sessionId: String(review.sessionId),
      toolName: String(review.toolName ?? pending.toolName ?? 'tool'),
      callId: String(review.callId),
      ...(typeof review.reason.raw === 'string' ? { reason: review.reason.raw } : {}),
      ...(review.reason.displayReason !== undefined ? { displayReason: review.reason.displayReason } : {}),
      answerable: true,
      answer: outcome => this.bridge.answer(String(pending.id), outcome),
    }
  }

  /** Whether the plugin bundle's own selector takes this pending approval. */
  canRender(pending) {
    if (!this.ready || typeof this.select !== 'function') return false
    if (pending?.kind !== 'approval' || !isReviewSnapshot(pending.review)) return false
    try {
      return this.select({ pendingInteraction: this.buildApproval(pending) }) !== null
    } catch {
      return false
    }
  }

  render(pending) {
    const React = globalThis.React
    const ReactDOM = globalThis.ReactDOM
    if (React === undefined || ReactDOM === undefined || this.component === undefined) return
    const pid = String(pending.id)
    const review = pending.review
    let matched
    try {
      matched = this.select({ pendingInteraction: this.buildApproval(pending) })
    } catch {
      matched = null
    }
    if (matched === null || matched === undefined) {
      this.removeRoot(pid)
      return
    }
    let info = this.roots.get(pid)
    if (info === undefined) {
      const container = document.createElement('div')
      container.className = 'review-card-slot'
      container.dataset.pendingId = pid
      this.host.append(container)
      info = {
        key: reviewKey(review.sessionId, review.callId),
        container,
        root: ReactDOM.createRoot(container),
        signature: '',
      }
      this.roots.set(pid, info)
    }
    const signature = JSON.stringify({
      activeLocale: this.activeLocale,
      review,
      pendingId: pid,
    })
    if (signature === info.signature) return
    info.signature = signature
    const injected = this.inject === undefined ? {} : this.inject()
    const props = {
      ...injected,
      matched,
      t: (key, params) => this.translate(key, params),
      useChat: this.makeUseChat(review),
    }
    info.root.render(React.createElement(this.component, props))
  }

  removeRoot(pid) {
    const info = this.roots.get(pid)
    if (info === undefined) return
    this.roots.delete(pid)
    try { info.root.unmount() } catch {}
    info.container.remove()
  }

  makeUseChat(review) {
    const command = typeof review.command === 'string' ? review.command : undefined
    const callId = String(review.callId ?? '')
    const nodes = new Map()
    if (command !== undefined && callId !== '') {
      nodes.set(`tool:${callId}`, {
        kind: 'tool-call',
        data: {
          root: {
            callId,
            phase: 'start',
            argsRaw: JSON.stringify({ command }),
          },
        },
      })
    }
    const snapshot = { nodes }
    return selector => {
      try {
        return selector(snapshot)
      } catch {
        return undefined
      }
    }
  }

  translate(key, params) {
    const dict = this.dictionaries?.[NAMESPACE]?.[this.activeLocale]
      ?? this.dictionaries?.[NAMESPACE]?.zh
      ?? {}
    const text = typeof dict[key] === 'string' ? dict[key] : key
    if (params === undefined || params === null) return text
    return text.replace(/\{(\w+)\}/g, (match, name) => {
      const value = params[name]
      return value === undefined || value === null ? match : String(value)
    })
  }

  fakeContext() {
    const state = this
    const locale = {
      register(ns, dicts) {
        if (state.dictionaries === undefined) state.dictionaries = {}
        state.dictionaries[ns] = dicts
        return () => { if (state.dictionaries?.[ns] === dicts) delete state.dictionaries[ns] }
      },
      getSnapshot() {
        return { active: state.activeLocale, locales: [state.activeLocale], revision: 0 }
      },
      resolveText(text) {
        if (text === null || typeof text !== 'object') return ''
        return text[state.activeLocale] ?? text.zh ?? text.en ?? ''
      },
    }
    const shortcuts = {
      observeFixedInput(listener) {
        const onKey = event => {
          if (state.roots.size !== 1) return
          if (typeof state.bridge.isActive === 'function' && !state.bridge.isActive()) return
          const target = event.target instanceof Element ? event.target : null
          const editable = target !== null && target.closest(KEY_OWNERS) !== null
          const input = {
            type: 'keydown',
            gesture: {
              code: event.code,
              control: event.ctrlKey,
              alt: event.altKey,
              shift: event.shiftKey,
              meta: event.metaKey,
              repeat: event.repeat,
              composing: event.isComposing === true,
              defaultPrevented: event.defaultPrevented,
            },
            context: {
              region: editable ? 'editable' : 'page',
              modal: null,
              target,
            },
            consume() {
              event.preventDefault()
              event.stopPropagation()
            },
          }
          listener(input)
        }
        globalThis.addEventListener('keydown', onKey, true)
        return () => globalThis.removeEventListener('keydown', onKey, true)
      },
    }
    const slots = {
      inject(_name, callback) {
        const dispose = callback()
        return typeof dispose === 'function' ? dispose : () => {}
      },
      register(options, component) {
        state.registrations.set(options.name, { options, component })
        if (options.name === 'shell.overlay') state.toastComponent = component
        if (options.name === 'conversation.composer') state.onComposer(options, component)
        return () => {
          if (state.registrations.get(options.name)?.component === component) state.registrations.delete(options.name)
        }
      },
      onEntryError() { return () => {} },
    }
    return {
      effect(callback) {
        const dispose = callback()
        if (typeof dispose === 'function') state.disposers.push(dispose)
        return dispose
      },
      locale,
      shortcuts,
      slots,
      get() { return undefined },
    }
  }

  onComposer(options, component) {
    this.component = component
    this.select = options.select
    this.inject = options.inject
    this.composerResolve?.()
  }

  async ensurePlugin() {
    if (this.ready || this.loading || this.failed) return
    this.loading = true
    try {
      await loadScript('/relay/assets/vendor/react.production.min.js')
      await loadScript('/relay/assets/vendor/react-dom.production.min.js')
      if (globalThis.React === undefined || globalThis.ReactDOM === undefined) {
        throw new Error('React runtime did not initialize')
      }
      globalThis.__ModuleLoader__ = {
        load: registration => { this.registration = registration },
      }
      const token = this.bridge.token()
      await loadScript(`/relay/${encodeURIComponent(token)}/review-card.js`)
      if (this.registration === undefined || typeof this.registration.factory !== 'function') {
        throw new Error('review card bundle did not register with the module loader')
      }
      const composerReady = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('review card did not register its approval component')), 10_000)
        timer.unref?.()
        this.composerResolve = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      const exports = this.registration.factory(requireShim)
      if (typeof exports?.apply !== 'function') throw new Error('review card bundle has no apply function')
      exports.apply(this.fakeContext())
      await composerReady
      this.ready = true
      this.loading = false
      this.assetAttempts = 0
      this.mountToast()
      if (typeof this.bridge.onReady === 'function') this.bridge.onReady()
    } catch (error) {
      this.loading = false
      this.assetAttempts += 1
      if (this.assetAttempts < 20 && this.snapshots.size > 0) {
        if (this.retryTimer !== undefined) clearTimeout(this.retryTimer)
        this.retryTimer = setTimeout(() => {
          this.retryTimer = undefined
          void this.ensurePlugin()
        }, 1500)
        return
      }
      this.failed = true
      console.warn(`review card unavailable: ${error instanceof Error ? error.message : String(error)}`)
      if (typeof this.bridge.onFailed === 'function') this.bridge.onFailed()
    }
  }

  mountToast() {
    if (this.toastComponent === undefined || globalThis.React === undefined || globalThis.ReactDOM === undefined) return
    if (this.toastRoot !== undefined) return
    const container = document.createElement('div')
    container.className = 'review-card-toast'
    document.body.append(container)
    this.toastRoot = globalThis.ReactDOM.createRoot(container)
    this.toastRoot.render(globalThis.React.createElement(this.toastComponent, {}))
  }
}
