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
function statsFacts(raw) {
  const session = raw && typeof raw === 'object' && raw.session && typeof raw.session === 'object' ? raw.session : {}
  const usage = raw && typeof raw === 'object' && raw.usage && typeof raw.usage === 'object' ? raw.usage : {}
  const pressure = raw && typeof raw === 'object' ? raw.pressure : undefined
  const breakdown = raw && typeof raw === 'object' && raw.breakdown && typeof raw.breakdown === 'object' ? raw.breakdown : null

  const turns = Math.round(nonNegative(session.turns))
  const steps = Math.round(nonNegative(session.steps))
  const decodeMs = nonNegative(session.decodeMs)
  const decodeTokens = nonNegative(session.decodeTokens)
  const uncached = nonNegative(usage.uncachedInputTokens)
  const output = nonNegative(usage.outputTokens)
  const cacheRead = nonNegative(usage.cacheReadTokens)
  const cacheWrite = nonNegative(usage.cacheWriteTokens)
  const billedInput = uncached + cacheRead + cacheWrite
  const total = billedInput + output
  const cacheHit = formatCacheHitPercent(cacheRead, billedInput)
  const occupancy = contextOccupancy(pressure)
  const numberOrNull = (value) => typeof value === 'number' && Number.isFinite(value) ? nonNegative(value) : null
  return {
    turns, steps, decodeMs, decodeTokens,
    uncached, output, cacheRead, cacheWrite, billedInput, total, cacheHit, occupancy,
    messageTokens: breakdown ? numberOrNull(breakdown.messageTokens) : null,
    systemTokens: breakdown ? numberOrNull(breakdown.systemTokens) : null,
    toolsTokens: breakdown ? numberOrNull(breakdown.toolsTokens) : null,
  }
}

export function deriveStatsDisplay(raw) {
  const facts = statsFacts(raw)
  const { turns, steps, decodeMs, decodeTokens, uncached, output, cacheRead, cacheWrite, billedInput, total, cacheHit, occupancy, messageTokens } = facts
  const activityParts = []
  if (steps > 0) activityParts.push(`${turns} 轮 · ${steps} 步`)
  if (decodeMs > 0) activityParts.push(`${formatTokensPerSecond(decodeTokens / (decodeMs / 1_000))} tok/s`)
  const activity = activityParts.length > 0 ? { parts: activityParts, title: activityParts.join(' · ') } : null

  const usageParts = []
  let usageTitle = ''
  if (total > 0) {
    usageParts.push(`${formatCompactTokens(total)} tok`)
    usageTitle = `共 ${Math.round(total).toLocaleString('en-US')} tokens（输入 ${Math.round(uncached).toLocaleString('en-US')} · 缓存读取 ${Math.round(cacheRead).toLocaleString('en-US')} · 缓存写入 ${Math.round(cacheWrite).toLocaleString('en-US')} · 输出 ${Math.round(output).toLocaleString('en-US')}）`
  }
  if (cacheHit !== null) usageParts.push(`缓存命中 ${cacheHit}%`)
  const usageGroup = usageParts.length > 0 ? { parts: usageParts, title: usageTitle } : null

  const contextParts = []
  let contextTitle = ''
  if (occupancy) {
    contextParts.push(`上下文 ${occupancy.percent}%`)
    contextTitle = `上下文已用 ${formatCompactTokens(occupancy.usedTokens)} / ${formatCompactTokens(occupancy.contextWindow)}`
  }
  if (messageTokens !== null) {
    contextParts.push(`对话消息 ${formatCompactTokens(messageTokens)}`)
    contextTitle += `${contextTitle ? ' · ' : ''}对话消息 ${formatCompactTokens(messageTokens)}（估算）`
  }
  const context = contextParts.length > 0 ? { parts: contextParts, title: contextTitle } : null

  return { activity, usage: usageGroup, context }
}

/**
 * The one-line status bar: context pressure, conversation-message token
 * estimate, cache hit rate and decode speed. Everything else lives in the
 * expandable detail popover.
 */
export function deriveStatsSummary(raw) {
  const facts = statsFacts(raw)
  const items = []
  if (facts.occupancy) items.push({ id: 'context', text: `上下文 ${facts.occupancy.percent}%` })
  if (facts.messageTokens !== null) items.push({ id: 'messages', text: `对话消息 ${formatCompactTokens(facts.messageTokens)}` })
  if (facts.cacheHit !== null) items.push({ id: 'cache', text: `缓存命中 ${facts.cacheHit}%` })
  if (facts.decodeMs > 0) items.push({ id: 'speed', text: `${formatTokensPerSecond(facts.decodeTokens / (facts.decodeMs / 1_000))} tok/s` })
  if (items.length === 0 && facts.steps > 0) items.push({ id: 'activity', text: `${facts.turns} 轮 · ${facts.steps} 步` })
  if (items.length === 0 && facts.total > 0) items.push({ id: 'usage', text: `${formatCompactTokens(facts.total)} tok` })
  if (items.length === 0) return null
  return { items, contextPercent: facts.occupancy ? facts.occupancy.percent : null }
}

function durationText(ms) {
  const seconds = ms / 1_000
  if (seconds < 60) return `${seconds >= 10 ? Math.round(seconds) : Math.round(seconds * 10) / 10} 秒`
  const whole = Math.round(seconds)
  const minutes = Math.floor(whole / 60)
  const rest = whole % 60
  return rest === 0 ? `${minutes} 分` : `${minutes} 分 ${rest} 秒`
}

function statRow(label, value, hint) {
  return hint === undefined ? { label, value } : { label, value, hint }
}

function fullNumber(value) {
  return Math.round(value).toLocaleString('en-US')
}

/**
 * Structured detail groups for the statistics popover. The footer summary
 * stays short; this is where the full breakdown is disclosed on demand.
 */
export function deriveStatsDetail(raw) {
  const facts = statsFacts(raw)
  const groups = []

  if (facts.steps > 0) {
    const rows = [
      statRow('轮次', String(facts.turns)),
      statRow('步数', String(facts.steps)),
    ]
    if (facts.decodeMs > 0) {
      const speed = formatTokensPerSecond(facts.decodeTokens / (facts.decodeMs / 1_000))
      rows.push(statRow('解码速度', `${speed} tok/s`, `${formatCompactTokens(facts.decodeTokens)} tokens · ${durationText(facts.decodeMs)}`))
    }
    groups.push({ id: 'activity', title: '会话进度', rows })
  }

  if (facts.total > 0) {
    const rows = [
      statRow('总 Token', `${formatCompactTokens(facts.total)} tok`, fullNumber(facts.total)),
      statRow('未缓存输入', formatCompactTokens(facts.uncached), fullNumber(facts.uncached)),
      statRow('缓存读取', formatCompactTokens(facts.cacheRead), fullNumber(facts.cacheRead)),
      statRow('缓存写入', formatCompactTokens(facts.cacheWrite), fullNumber(facts.cacheWrite)),
      statRow('输出', formatCompactTokens(facts.output), fullNumber(facts.output)),
    ]
    if (facts.cacheHit !== null) rows.push(statRow('缓存命中率', `${facts.cacheHit}%`))
    groups.push({ id: 'usage', title: '累计 Token 用量', rows })
  }

  const contextRows = []
  if (facts.occupancy) {
    contextRows.push(statRow('上下文占用', `${facts.occupancy.percent}%`, `${formatCompactTokens(facts.occupancy.usedTokens)} / ${formatCompactTokens(facts.occupancy.contextWindow)}`))
  }
  if (facts.messageTokens !== null) contextRows.push(statRow('对话消息（估算）', formatCompactTokens(facts.messageTokens)))
  if (facts.systemTokens !== null) contextRows.push(statRow('系统提示', formatCompactTokens(facts.systemTokens)))
  if (facts.toolsTokens !== null) contextRows.push(statRow('工具定义', formatCompactTokens(facts.toolsTokens)))
  if (contextRows.length > 0) {
    groups.push({
      id: 'context',
      title: '上下文',
      meter: facts.occupancy
        ? { percent: facts.occupancy.percent, caption: `${formatCompactTokens(facts.occupancy.usedTokens)} / ${formatCompactTokens(facts.occupancy.contextWindow)}` }
        : null,
      rows: contextRows,
    })
  }

  return groups
}
