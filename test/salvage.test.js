import test from 'node:test'
import assert from 'node:assert/strict'
import { isFilterReason, salvageAttempt, installReplySalvage } from '../lib/salvage.js'

// 假的 assembleAssistantStream：把 stream 里的块按原样交出。
const assemble = (stream) => ({
  interruptedBlocks: () => stream.filter((b) => b && (b.type === 'text' || b.type === 'reasoning')),
})

function fakeSession(events) {
  const appended = []
  return {
    id: 's1',
    appended,
    snapshotEvents: () => events,
    append(type, data, opts) { appended.push({ type, data, opts }) },
  }
}

const end = (reason, turn = 1) => ({ type: 'turn/end', data: { turn, reason } })
const filtered = { kind: 'error', error: { message: 'Provider finish_reason: content_filter' } }

test('isFilterReason：只认 error 且 content_filter / CONTENT_REFUSED', () => {
  assert.equal(isFilterReason(filtered), true)
  assert.equal(isFilterReason({ kind: 'error', error: { code: 'CONTENT_REFUSED' } }), true)
  assert.equal(isFilterReason({ kind: 'error', error: { message: 'other' } }), false)
  assert.equal(isFilterReason({ kind: 'completed' }), false)
  assert.equal(isFilterReason(undefined), false)
})

test('salvageAttempt：把 attempt 的文字补成 interrupted assistant/message', () => {
  const events = [
    { type: 'request/header', data: { header: { config: { provider: 'p', model: 'm' } } } },
    { type: 'assistant/attempt', data: { turn: 1, step: 2, stream: [{ type: 'text', text: '前文' }] } },
  ]
  const s = fakeSession(events)
  const r = salvageAttempt(s, end(filtered), { assemble })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(s.appended.length, 1)
  const { type, data, opts } = s.appended[0]
  assert.equal(type, 'assistant/message')
  assert.equal(data.interrupted, true)
  assert.equal(data.message.role, 'assistant')
  assert.equal(data.message.content[0].text, '前文')
  assert.deepEqual(opts, { surfaceOp: 'append' })
  assert.equal(data.message.source.provider, 'p')
})

test('salvageAttempt：同一 turn 只补一次；已有 assistant/message 跳过', () => {
  const events = [{ type: 'assistant/attempt', data: { turn: 1, step: 2, stream: [{ type: 'text', text: 'x' }] } }]
  const s = fakeSession(events)
  const ev = end(filtered)
  assert.equal(salvageAttempt(s, ev, { assemble }).ok, true)
  assert.equal(salvageAttempt(s, ev, { assemble }).ok, false)
  assert.equal(s.appended.length, 1)

  const s2 = fakeSession([...events, { type: 'assistant/message', data: { turn: 1, step: 2 } }])
  const r2 = salvageAttempt(s2, ev, { assemble })
  assert.equal(r2.ok, false)
  assert.equal(r2.why, 'already-message')
  assert.equal(s2.appended.length, 0)
})

test('salvageAttempt：非 content_filter、没块、没 assembler 都不动', () => {
  const s = fakeSession([{ type: 'assistant/attempt', data: { turn: 1, step: 2, stream: [{ type: 'text', text: 'x' }] } }])
  assert.equal(salvageAttempt(s, end({ kind: 'completed' }), { assemble }).ok, false)
  assert.equal(salvageAttempt(s, end(filtered), {}).ok, false)
  const s2 = fakeSession([{ type: 'assistant/attempt', data: { turn: 1, step: 2, stream: [] } }])
  assert.equal(salvageAttempt(s2, end(filtered), { assemble }).ok, false)
  assert.equal(s.appended.length + s2.appended.length, 0)
})

test('installReplySalvage：session/event 上收到 turn/end 后，微任务里补回；dispose 后不再动', async () => {
  const handlers = []
  const ctx = { on: (name, fn) => { handlers.push({ name, fn }); return () => {} } }
  const events = [{ type: 'assistant/attempt', data: { turn: 1, step: 2, stream: [{ type: 'text', text: '保留我' }] } }]
  const s = fakeSession(events)
  const rt = installReplySalvage(ctx, { assemble, warn: () => {} })
  assert.equal(handlers.length, 1)
  assert.equal(handlers[0].name, 'session/event')
  handlers[0].fn(s, end(filtered, 1))
  assert.equal(s.appended.length, 0)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(s.appended.length, 1)
  rt.dispose()
  handlers[0].fn(s, { type: 'turn/end', data: { turn: 2, reason: filtered } })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(s.appended.length, 1)
})
