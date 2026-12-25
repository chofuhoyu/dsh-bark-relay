import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function cssFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return cssFiles(path)
    return entry.name.endsWith('.css') ? [path] : []
  })
}

// Safari-only features that current iOS Safari still requires or styles with
// stay: text-size-adjust, font-smoothing, tap highlight, line clamp, box
// decoration break and search field pseudo-elements.
const LEGACY_CSS = [
  ['the WebKit backdrop-filter prefix', /-webkit-backdrop-filter/],
  ['the WebKit mask-image prefix', /-webkit-mask-image/],
  ['the WebKit appearance prefix', /-webkit-appearance/],
  ['the WebKit user-select prefix', /-webkit-user-select/],
  ['the removed momentum scrolling property', /-webkit-overflow-scrolling/],
  ['the old details marker selector', /::-webkit-details-marker/],
  ['a 100vh viewport fallback', /\b100vh\b/],
  ['the pre-:has() focus fallback', /@supports not \(selector\(:has/],
]

test('public CSS keeps no legacy iOS Safari fallbacks', () => {
  for (const file of cssFiles(join(ROOT, 'public'))) {
    const source = readFileSync(file, 'utf8')
    const relative = file.slice(ROOT.length + 1)
    for (const [label, pattern] of LEGACY_CSS) {
      assert.doesNotMatch(source, pattern, `${relative} still contains ${label}`)
    }
  }
})

test('relay viewport code has no pre-visualViewport fallbacks', () => {
  const viewport = readFileSync(join(ROOT, 'public/relay/assets/viewport.js'), 'utf8')
  const session = readFileSync(join(ROOT, 'public/relay/assets/session.js'), 'utf8')
  assert.doesNotMatch(viewport, /fallbackHeight/)
  assert.doesNotMatch(session, /fallbackHeight/)
  assert.doesNotMatch(session, /--app-top/)
  assert.doesNotMatch(session, /if \(window\.visualViewport\)/)
})
