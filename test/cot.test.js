import test from 'node:test'
import assert from 'node:assert/strict'
import { COT_DEFAULTS, adjustCotOptions } from '../lib/cot.js'

test('adjustCotOptions：没指定 reasoningEffort 时兜 low', () => {
  const next = adjustCotOptions({ provider: 'p', model: 'm', messages: [] }, COT_DEFAULTS)
  assert.ok(next)
  assert.equal(next.reasoningEffort, 'low')
})

test('adjustCotOptions：用户手选更高档不拉回', () => {
  assert.equal(adjustCotOptions({ messages: [], reasoningEffort: 'high' }, COT_DEFAULTS), null)
  assert.equal(adjustCotOptions({ messages: [], reasoningEffort: 'low' }, COT_DEFAULTS), null)
})

test('adjustCotOptions：maxTokens 默认不抬；配了下限才只抬不降', () => {
  assert.equal(adjustCotOptions({ messages: [], reasoningEffort: 'high', maxTokens: 8192 }, COT_DEFAULTS), null)
  const cfg = { ...COT_DEFAULTS, cotMinMaxTokens: 32768 }
  const up = adjustCotOptions({ messages: [], reasoningEffort: 'high', maxTokens: 8192 }, cfg)
  assert.equal(up.maxTokens, 32768)
  assert.equal(adjustCotOptions({ messages: [], reasoningEffort: 'high', maxTokens: 65536 }, cfg), null)
  assert.equal(adjustCotOptions({ messages: [], reasoningEffort: 'high' }, cfg), null, '没给 maxTokens 不动')
})

test('adjustCotOptions：cotControl=false 不调整', () => {
  assert.equal(adjustCotOptions({ messages: [] }, { ...COT_DEFAULTS, cotControl: false }), null)
})
