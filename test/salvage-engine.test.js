import test from 'node:test'
import assert from 'node:assert/strict'
import { salvageAttempt, installReplySalvage, loadStreamAssembler } from '../lib/salvage.js'

// 用引擎真正的 assembleAssistantStream 跑一遍（不是测试里手写的假组装器）。
// 本机没有引擎时跳过，不在别的环境里报假阴性。
const assemble = await loadStreamAssembler()
const skip = typeof assemble === 'function' ? false : '本机没有引擎 dsh-llm 的 assembleAssistantStream'

function fakeSession(events) {
  const appended = []
  return {
    id: 's1',
    appended,
    snapshotEvents: () => events,
    append(type, data, opts) { appended.push({ type, data, opts }) },
  }
}

const endRefused = { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { code: 'CONTENT_REFUSED', message: 'refused' } } } }

test('真引擎组装器：CONTENT_REFUSED 的 turn/end 把 attempt 的 compact 流补成 interrupted 消息', { skip }, () => {
  const events = [
    { type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
    { type: 'assistant/attempt', data: { turn: 1, step: 3, stream: [
      { type: 'reasoning-chunks', index: 0, time0: 0, dt: 1, texts: ['先想', '一下'] },
      { type: 'text-chunks', index: 1, time0: 0, dt: 1, texts: ['前半段，', '后半段'] },
    ] } },
  ]
  const s = fakeSession(events)
  const r = salvageAttempt(s, endRefused, { assemble })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.blocks, 2)
  assert.equal(s.appended.length, 1)
  assert.equal(s.appended[0].type, 'assistant/message')
  assert.deepEqual(s.appended[0].opts, { surfaceOp: 'append' })
  const d = s.appended[0].data
  assert.equal(d.interrupted, true)
  assert.deepEqual(d.message.content, [
    { type: 'reasoning', text: '先想一下' },
    { type: 'text', text: '前半段，后半段' },
  ])
  assert.equal(d.message.role, 'assistant')
  assert.equal(d.message.source.provider, 'deepseek')
  assert.equal(d.message.source.model, 'deepseek-chat')
})

test('真引擎组装器：chunk 记录的增量也能补；tool-call 块不进 interrupted 消息', { skip }, () => {
  const events = [
    { type: 'assistant/attempt', data: { turn: 2, step: 1, stream: [
      { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: '流出来的字' } },
      { type: 'tool-call-chunks', index: 1, time0: 0, dt: 1, id: 'c1', name: 'x', args: ['{', '}'] },
    ] } },
  ]
  const s = fakeSession(events)
  const r = salvageAttempt(s, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { message: 'Provider finish_reason: content_filter' } } } }, { assemble })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(s.appended[0].data.message.content, [{ type: 'text', text: '流出来的字' }])
})

test('真引擎组装器：installReplySalvage 走一遍——微任务后 append，dispose 后不再动，onSalvaged 有回报', { skip }, async () => {
  const handlers = []
  const ctx = { on: (name, fn) => { handlers.push({ name, fn }); return () => {} } }
  const events = [{ type: 'assistant/attempt', data: { turn: 1, step: 2, stream: [{ type: 'text-chunks', index: 0, time0: 0, dt: 1, texts: ['保留我'] }] } }]
  const s = fakeSession(events)
  const salvaged = []
  const rt = installReplySalvage(ctx, { assemble, warn: () => {}, onSalvaged: (info) => salvaged.push(info) })
  assert.equal(handlers.length, 1)
  assert.equal(handlers[0].name, 'session/event')
  handlers[0].fn(s, endRefused)
  assert.equal(s.appended.length, 0)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(s.appended.length, 1)
  assert.equal(s.appended[0].data.message.content[0].text, '保留我')
  assert.equal(salvaged.length, 1)
  assert.equal(salvaged[0].ok, true)
  rt.dispose()
  handlers[0].fn(s, { type: 'turn/end', data: { turn: 9, reason: endRefused.data.reason } })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(s.appended.length, 1)
})
