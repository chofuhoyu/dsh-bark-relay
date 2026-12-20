/**
 * Safe markdown rendering for relayed session text.
 *
 * GFM parsing is provided by the vendored marked bundle and its CJK-friendly
 * emphasis extension. Rendering overrides keep raw HTML as visible text,
 * accept only http(s) URLs in links and image references, and reuse the
 * session page's own code and table markup.
 */

import { Marked, Renderer } from './vendor/marked.esm.js'
import markedCjkFriendly from './vendor/marked-cjk-friendly.esm.js'

const parser = new Marked(markedCjkFriendly())

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ESC_MAP[ch])
}

export function safeLinkUrl(raw) {
  const value = String(raw ?? '').trim()
  if (!value) return ''
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    return url.href
  } catch { return '' }
}

function linkLabel(renderer, token) {
  return Array.isArray(token.tokens) && token.tokens.length > 0
    ? renderer.parser.parseInline(token.tokens)
    : esc(token.text ?? '')
}

class RelayMarkdownRenderer extends Renderer {
  html(token) {
    return esc(token.text)
  }

  link(token) {
    const label = linkLabel(this, token)
    const href = safeLinkUrl(token.href)
    if (!href) return label
    const title = token.title ? ` title="${esc(token.title)}"` : ''
    return `<a href="${esc(href)}"${title} target="_blank" rel="noopener noreferrer nofollow">${label}</a>`
  }

  image(token) {
    // The page CSP only allows same-origin images. Show remote markdown images
    // as links so they neither render broken nor issue an outbound request.
    const label = linkLabel(this, token)
    const href = safeLinkUrl(token.href)
    if (!href) return label
    return `<a class="md-image-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer nofollow">${label || esc(href)}</a>`
  }

  code(token) {
    const lang = String(token.lang ?? '').trim().split(/\s+/)[0]
      .replace(/[^A-Za-z0-9_+#.-]/g, '').slice(0, 24)
    const code = String(token.text ?? '').replace(/\n$/, '')
    return `<div class="md-code-block">${lang ? `<span class="md-code-lang">${esc(lang)}</span>` : ''}<pre class="md-code"><code>${esc(code)}</code></pre></div>`
  }

  table(token) {
    return `<div class="md-table-wrap" role="region" aria-label="表格，可横向滚动" tabindex="0">${super.table(token)}</div>`
  }
}

export function renderMarkdown(raw) {
  const source = String(raw ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '')
  if (source.trim() === '') return ''
  try {
    return parser.parse(source, { gfm: true, breaks: true, renderer: new RelayMarkdownRenderer() })
  } catch {
    return `<p>${esc(source).replace(/\n/g, '<br>')}</p>`
  }
}
