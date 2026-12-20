/**
 * Formatting for the relay's session-statistics footer. The definitions mirror
 * DSH's own status pills: whole-log turns/steps, decode throughput, cumulative
 * token usage, cache-read share of billed input, and projected context use.
 */

function nonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function compactScaled(candidate) {
  return candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10)
}

/** Compact token count (517 / 12.2K / 517K / 1.2M), matching DSH's formatter. */
export function formatCompactTokens(value) {
  const n = nonNegative(value)
  if (n < 1_000) return String(Math.round(n))
  if (n < 1_000_000) return `${compactScaled(n / 1_000)}K`
  return `${compactScaled(n / 1_000_000)}M`
}

/** Decode speed number: whole tokens from ten up, one decimal below. */
export function formatTokensPerSecond(value) {
  const n = nonNegative(value)
  return n >= 10 ? String(Math.round(n)) : String(Math.round(n * 10) / 10)
}

function roundedPercentUnits(cacheReadTokens, denominator, decimalPlaces) {
  const unitsPerPercent = decimalPlaces === 0 ? 1 : 10
  const scale = unitsPerPercent * 100
  const doubledScale = scale * 2
  const quotient = Math.floor(denominator / doubledScale)
  const remainder = denominator % doubledScale
  let lower = 0
  let upper = scale
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2)
    const factor = candidate * 2 - 1
    const threshold = factor * quotient + Math.ceil(factor * remainder / doubledScale)
    if (cacheReadTokens >= threshold) lower = candidate
    else upper = candidate - 1
  }
  return lower
}

function percentText(units, decimalPlaces) {
  if (decimalPlaces === 0) return String(units)
  const whole = Math.floor(units / 10)
  const tenths = units % 10
  return tenths === 0 ? String(whole) : `${whole}.${tenths}`
}

/**
 * Cache-read share of prompt-side billed input. Mirrors DSH's honest rounding:
 * a partial hit never rounds up to 100%.
 */
export function formatCacheHitPercent(cacheReadTokens, promptTokens) {
  const read = nonNegative(cacheReadTokens)
  const prompt = nonNegative(promptTokens)
  if (prompt === 0) return null
  if (read >= prompt) return '100'
  const missed = prompt - read
  const units = roundedPercentUnits(read, prompt, 0)
  if (units < 100) return String(units)
  let places = 1
  let scaledDoubleGap = missed * 200
  const denominatorTens = Math.floor(prompt / 10)
  while (scaledDoubleGap <= denominatorTens) {
    scaledDoubleGap *= 10
    places += 1
  }
  const denominatorOnes = prompt % 10
  let roundedLoss = 5
  for (let loss = 1; loss < 5; loss += 1) {
    const factor = loss * 2 + 1
    const threshold = factor * denominatorTens + Math.floor(factor * denominatorOnes / 10)
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss
      break
    }
  }
  return `99.${'9'.repeat(places - 1)}${10 - roundedLoss}`
}

/** Projected prompt pressure over route capacity, bounded for display. */
export function contextOccupancy(pressure) {
  if (!pressure || typeof pressure !== 'object') return null
  const projected = typeof pressure.projectedTokens === 'number' && Number.isFinite(pressure.projectedTokens)
    ? pressure.projectedTokens : undefined
  const sampled = typeof pressure.pressureTokens === 'number' && Number.isFinite(pressure.pressureTokens)
    ? pressure.pressureTokens : undefined
  const usedTokens = projected ?? sampled
  const contextWindow = pressure.contextWindow
  if (usedTokens === undefined || typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) return null
  return {
    percent: Math.min(100, Math.round(nonNegative(usedTokens) / contextWindow * 100)),
    usedTokens: Math.round(nonNegative(usedTokens)),
    contextWindow: Math.round(contextWindow),
  }
}

/**
 * Turn raw statistics into three compact groups rendered in the footer.
 * Empty groups are null so a fresh or usage-less session stays uncluttered.
 */
export function deriveStatsDisplay(raw) {
  const session = raw && typeof raw === 'object' && raw.session && typeof raw.session === 'object' ? raw.session : {}
  const usage = raw && typeof raw === 'object' && raw.usage && typeof raw.usage === 'object' ? raw.usage : {}
  const pressure = raw && typeof raw === 'object' ? raw.pressure : undefined
  const breakdown = raw && typeof raw === 'object' && raw.breakdown && typeof raw.breakdown === 'object' ? raw.breakdown : null

  const turns = Math.round(nonNegative(session.turns))
  const steps = Math.round(nonNegative(session.steps))
  const decodeMs = nonNegative(session.decodeMs)
  const decodeTokens = nonNegative(session.decodeTokens)
  const activityParts = []
  if (steps > 0) activityParts.push(`${turns} 轮 · ${steps} 步`)
  if (decodeMs > 0) activityParts.push(`${formatTokensPerSecond(decodeTokens / (decodeMs / 1_000))} tok/s`)
  const activity = activityParts.length > 0 ? { parts: activityParts, title: activityParts.join(' · ') } : null

  const uncached = nonNegative(usage.uncachedInputTokens)
  const output = nonNegative(usage.outputTokens)
  const cacheRead = nonNegative(usage.cacheReadTokens)
  const cacheWrite = nonNegative(usage.cacheWriteTokens)
  const billedInput = uncached + cacheRead + cacheWrite
  const total = billedInput + output
  const usageParts = []
  let usageTitle = ''
  if (total > 0) {
    usageParts.push(`${formatCompactTokens(total)} tok`)
    usageTitle = `共 ${Math.round(total).toLocaleString('en-US')} tokens（输入 ${Math.round(uncached).toLocaleString('en-US')} · 缓存读取 ${Math.round(cacheRead).toLocaleString('en-US')} · 缓存写入 ${Math.round(cacheWrite).toLocaleString('en-US')} · 输出 ${Math.round(output).toLocaleString('en-US')}）`
  }
  const cacheHit = formatCacheHitPercent(cacheRead, billedInput)
  if (cacheHit !== null) usageParts.push(`缓存命中 ${cacheHit}%`)
  const usageGroup = usageParts.length > 0 ? { parts: usageParts, title: usageTitle } : null

  const occupancy = contextOccupancy(pressure)
  const contextParts = []
  let contextTitle = ''
  if (occupancy) {
    contextParts.push(`上下文 ${occupancy.percent}%`)
    contextTitle = `上下文已用 ~${formatCompactTokens(occupancy.usedTokens)} / ${formatCompactTokens(occupancy.contextWindow)}`
  }
  if (breakdown && typeof breakdown.messageTokens === 'number' && Number.isFinite(breakdown.messageTokens)) {
    contextParts.push(`对话消息 ~${formatCompactTokens(breakdown.messageTokens)}`)
    contextTitle += `${contextTitle ? ' · ' : ''}对话消息 ~${formatCompactTokens(breakdown.messageTokens)}（估算）`
  }
  const context = contextParts.length > 0 ? { parts: contextParts, title: contextTitle } : null

  return { activity, usage: usageGroup, context }
}
