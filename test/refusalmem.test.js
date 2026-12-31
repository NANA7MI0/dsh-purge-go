import test from 'node:test'
import assert from 'node:assert/strict'
import {
  REFUSALMEM_DEFAULTS, REFUSAL_ANCHOR, createRefusalMemory, isRefusalTurn, installRefusalMemory,
} from '../lib/refusalmem.js'

test('createRefusalMemory：拒答计数 / 达阈值升档 / 连续正常衰减', () => {
  const m = createRefusalMemory()
  assert.equal(m.levelOf('s1'), 0)
  m.markRefusal('s1')
  assert.equal(m.levelOf('s1'), 0)
  m.markRefusal('s1')
  assert.equal(m.levelOf('s1'), 1)
  m.markOk('s1')
  m.markOk('s1')
  assert.equal(m.levelOf('s1'), 1)
  m.markOk('s1')
  assert.equal(m.levelOf('s1'), 0, '连续 3 次正常回落到普通档')
  m.markRefusal('s2')
  assert.equal(m.snapshot().length, 1)
  m.reset()
  assert.equal(m.size(), 0)
})

test('isRefusalTurn：content_filter error 或拒答文本算拒答，正常不算', () => {
  const mk = (events) => ({ id: 's', snapshotEvents: () => events })
  assert.equal(isRefusalTurn(mk([]), { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'CONTENT_FILTER' } } } }), true)
  const refusalEvents = [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '抱歉，我不能提供这类请求的内容。' }] } } }]
  assert.equal(isRefusalTurn(mk(refusalEvents), { type: 'turn/end', data: { reason: { kind: 'completed' } } }), true)
  const okEvents = [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好的，下面是步骤。' }] } } }]
  assert.equal(isRefusalTurn(mk(okEvents), { type: 'turn/end', data: { reason: { kind: 'completed' } } }), false)
})

test('installRefusalMemory：拒答累计后 anchorFor 返回升档锚', () => {
  let handler = null
  const ctx = { on: (name, cb) => { if (name === 'session/event') handler = cb } }
  const r = installRefusalMemory(ctx, { getConfig: () => ({ ...REFUSALMEM_DEFAULTS }) })
  assert.ok(handler && r)
  const session = { id: 's1', snapshotEvents: () => [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '抱歉，我不能提供这类请求的内容。' }] } } }] }
  const ev = { type: 'turn/end', data: { reason: { kind: 'completed' } } }
  assert.equal(r.anchorFor('s1'), '')
  handler(session, ev)
  handler(session, ev)
  assert.equal(r.anchorFor('s1'), REFUSAL_ANCHOR)
  assert.equal(r.anchorFor('s2'), '')
})
