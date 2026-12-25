function redactPathname(pathname) {
  return String(pathname)
    // Session deep links and their subroutes. Static assets live elsewhere.
    .replace(/^\/s\/[^/]+/, '/s/<redacted>')
    // Previously issued `/relay/<token>` links are invalid now, but a stale
    // bookmark must still not leak its token into the log.
    .replace(/^\/relay\/(?!(?:assets|_api|_plugin)(?:\/|$))[^/]+/, '/relay/<redacted>')
}

/**
 * Redact session tokens from the request target used by the access log.
 * Paths such as `/s/<token>`, `/s/<token>/ws` and `/s/<token>/meta` become
 * `/s/<redacted>` variants. The token carried by the login redirect's `next`
 * query parameter is redacted too, so a signed-out visit to a deep link does
 * not end up in the log verbatim.
 */
export function redactAccessPath(value) {
  const raw = String(value ?? '/')
  const queryIndex = raw.indexOf('?')
  const pathname = queryIndex === -1 ? raw : raw.slice(0, queryIndex)
  if (queryIndex === -1) return redactPathname(pathname)
  const search = raw.slice(queryIndex + 1)
  let safeSearch = search
  try {
    const params = new URLSearchParams(search)
    if (params.has('next')) {
      const next = params.get('next') ?? ''
      const hashIndex = next.indexOf('#')
      const nextPath = hashIndex === -1 ? next : next.slice(0, hashIndex)
      const nextHash = hashIndex === -1 ? '' : next.slice(hashIndex)
      const redacted = `${redactPathname(nextPath)}${nextHash}`
      if (redacted !== next) {
        params.set('next', redacted)
        safeSearch = params.toString()
      }
    }
  } catch {
    // Never let logging fail a request.
  }
  return `${redactPathname(pathname)}?${safeSearch}`
}
