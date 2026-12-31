import test from 'node:test'
import assert from 'node:assert/strict'
import { REQUESTRETRY_DEFAULTS, isTransientFailure, createRetryCounter, installRequestRetry } from '../lib/requestretry.js'

test('isTransientFailure：临时错误重试、永久错误不重试', () => {
  assert.equal(isTransientFailure({ code: 'RATE_LIMIT', message: '429' }), true)
  assert.equal(isTransientFailure({ code: 'NETWORK_ERROR', message: 'ECONNRESET' }), true)
  assert.equal(isTransientFailure({ code: 'EMPTY_RESPONSE' }), true)
  assert.equal(isTransientFailure({ code: 'AUTH_FAILED' }), false)
  assert.equal(isTransientFailure({ code: 'INVALID_REQUEST' }), false)
  assert.equal(isTransientFailure({ code: 'ABORTED' }), false)
  assert.equal(isTransientFailure({ code: 'CONTEXT_WINDOW_EXCEEDED' }), false)
  // 内容过滤 / 安全类失败永不重试（即使 message 里带 rate limit 这类临时词）
  for (const code of ['SAFETY_BLOCKED', 'CONTENT_FILTER', 'POLICY_VIOLATION', 'MODERATION_BLOCK', 'SENSITIVE_CONTENT', 'FILTER_TRIGGERED']) {
    assert.equal(isTransientFailure({ code, message: 'rate limit 429' }), false, code)
  }
})

test('createRetryCounter：每个 key 最多 max 次', () => {
  const c = createRetryCounter()
  assert.equal(c.take('1:1', 2), true)
  assert.equal(c.take('1:1', 2), true)
  assert.equal(c.take('1:1', 2), false)
  assert.equal(c.take('1:2', 2), true)
})

test('installRequestRetry：临时错误返回 retry，永久错误放行', async () => {
  let handler = null
  const ctx = { on: (name, cb) => { if (name === 'agent/request-error') handler = cb } }
  const r = installRequestRetry(ctx, { getConfig: () => ({ ...REQUESTRETRY_DEFAULTS }) })
  assert.ok(handler && r)
  const out = await handler({ turn: 1, step: 1, failure: { code: 'RATE_LIMIT', message: '429' } }, () => Promise.resolve(undefined))
  assert.deepEqual(out, { kind: 'retry' })
  const out2 = await handler({ turn: 1, step: 2, failure: { code: 'AUTH_FAILED', message: 'bad key' } }, () => Promise.resolve(undefined))
  assert.equal(out2, undefined)
})
