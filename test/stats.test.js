import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatCompactTokens, formatTokensPerSecond, formatCacheHitPercent, contextOccupancy, deriveStatsDisplay,
  deriveStatsSummary, deriveStatsDetail,
} from '../public/relay/assets/stats.js'

test('compact tokens and decode speed follow DSH display thresholds', () => {
  assert.equal(formatCompactTokens(517), '517')
  assert.equal(formatCompactTokens(12_200), '12.2K')
  assert.equal(formatCompactTokens(517_000), '517K')
  assert.equal(formatCompactTokens(1_200_000), '1.2M')
  assert.equal(formatCompactTokens(-1), '0')
  assert.equal(formatTokensPerSecond(290.2), '290')
  assert.equal(formatTokensPerSecond(9.44), '9.4')
  assert.equal(formatTokensPerSecond(-4), '0')
})

test('cache hit never rounds a partial hit up to 100 percent', () => {
  assert.equal(formatCacheHitPercent(0, 0), null)
  assert.equal(formatCacheHitPercent(996, 1000), '99.6')
  assert.equal(formatCacheHitPercent(9960, 10000), '99.6')
  assert.equal(formatCacheHitPercent(500, 1000), '50')
  assert.equal(formatCacheHitPercent(9999, 10000), '99.99')
  assert.equal(formatCacheHitPercent(1000, 1000), '100')
})

test('context occupancy prefers projected tokens and clamps display percent', () => {
  assert.equal(contextOccupancy(undefined), null)
  assert.deepEqual(contextOccupancy({ pressureTokens: 40_000, projectedTokens: 75_520, contextWindow: 128_000 }), {
    percent: 59, usedTokens: 75_520, contextWindow: 128_000,
  })
  assert.deepEqual(contextOccupancy({ pressureTokens: 10_000, contextWindow: 8_000 }), {
    percent: 100, usedTokens: 10_000, contextWindow: 8_000,
  })
})

test('footer groups carry activity, cumulative usage, and context message estimate', () => {
  const display = deriveStatsDisplay({
    session: { turns: 2, steps: 247, decodeMs: 60_000, decodeTokens: 17_400 },
    usage: { uncachedInputTokens: 400_000, outputTokens: 5_000_000, cacheReadTokens: 99_600_000, cacheWriteTokens: 0 },
    pressure: { pressureTokens: 40_000, projectedTokens: 75_520, contextWindow: 128_000 },
    breakdown: { systemTokens: 8_000, toolsTokens: 4_000, messageTokens: 52_000 },
  })
  assert.deepEqual(display.activity.parts, ['2 轮 · 247 步', '290 tok/s'])
  assert.deepEqual(display.usage.parts, ['105M tok', '缓存命中 99.6%'])
  assert.deepEqual(display.context.parts, ['上下文 59%', '对话消息 52K'])
  assert.match(display.usage.title, /105,000,000 tokens/)
  assert.match(display.context.title, /75\.5K \/ 128K/)
  assert.deepEqual(deriveStatsDisplay({}), { activity: null, usage: null, context: null })
  assert.deepEqual(deriveStatsDisplay({ session: { steps: 0, decodeMs: 0 }, usage: {}, pressure: {}, breakdown: null }), {
    activity: null, usage: null, context: null,
  })
})

const detailFixture = {
  session: { turns: 2, steps: 247, decodeMs: 60_000, decodeTokens: 17_400 },
  usage: { uncachedInputTokens: 400_000, outputTokens: 5_000_000, cacheReadTokens: 99_600_000, cacheWriteTokens: 0 },
  pressure: { pressureTokens: 40_000, projectedTokens: 75_520, contextWindow: 128_000 },
  breakdown: { systemTokens: 8_000, toolsTokens: 4_000, messageTokens: 52_000 },
}

test('summary keeps the four decision figures on the one-line bar', () => {
  const summary = deriveStatsSummary(detailFixture)
  assert.deepEqual(summary.items, [
    { id: 'context', text: '上下文 59%' },
    { id: 'messages', text: '对话消息 52K' },
    { id: 'cache', text: '缓存命中 99.6%' },
    { id: 'speed', text: '290 tok/s' },
  ])
  assert.equal(summary.contextPercent, 59)
  assert.deepEqual(deriveStatsSummary({ usage: { outputTokens: 1200 } }).items, [{ id: 'usage', text: '1.2K tok' }])
  assert.deepEqual(deriveStatsSummary({ session: { turns: 3, steps: 2 } }).items, [{ id: 'activity', text: '3 轮 · 2 步' }])
  assert.equal(deriveStatsSummary({}), null)
  assert.ok(!JSON.stringify(summary).includes('~'))
})

test('detail groups expose the full breakdown behind the summary', () => {
  const detail = deriveStatsDetail(detailFixture)
  assert.deepEqual(detail.map(group => group.id), ['activity', 'usage', 'context'])
  assert.deepEqual(detail[0].rows.map(row => `${row.label}:${row.value}`), ['轮次:2', '步数:247', '解码速度:290 tok/s'])
  assert.equal(detail[1].rows.find(row => row.label === '总 Token').value, '105M tok')
  assert.equal(detail[1].rows.find(row => row.label === '缓存命中率').value, '99.6%')
  assert.deepEqual(detail[2].meter, { percent: 59, caption: '75.5K / 128K' })
  assert.equal(detail[2].rows.find(row => row.label === '上下文占用').hint, '75.5K / 128K')
  assert.equal(detail[2].rows.find(row => row.label === '对话消息（估算）').value, '52K')
  assert.equal(detail[2].rows.find(row => row.label === '系统提示').value, '8K')
  assert.deepEqual(deriveStatsDetail({}), [])
  assert.ok(!JSON.stringify(detail).includes('~'))
})
