import test from 'node:test'
import assert from 'node:assert/strict'
import { GUARD_DEFAULTS, incompleteReply, createGuardLedger, installOutputGuard, makeGuardMessage } from '../lib/guard.js'

test('incompleteReply：未闭合代码围栏算半成品', () => {
  assert.equal(incompleteReply('```js\nconst a = 1'), 'code-fence')
  assert.equal(incompleteReply('```js\nconst a = 1\n```'), '')
  assert.equal(incompleteReply('普通回答'), '')
  assert.equal(incompleteReply(''), '')
})

test('createGuardLedger：每会话有上限与冷却', () => {
  const l = createGuardLedger()
  assert.equal(l.take('s1', 2, 60000, 1000), true)
  assert.equal(l.take('s1', 2, 60000, 2000), false, '冷却中')
  assert.equal(l.take('s1', 2, 60000, 70000), true)
  assert.equal(l.take('s1', 2, 60000, 140000), false, '次数用尽')
})

test('installOutputGuard：半成品回复 → followup 追一句；shouldSkip 生效', () => {
  let handler = null
  const ctx = { on: (name, cb) => { if (name === 'agent/status') handler = cb } }
  const sent = []
  const r = installOutputGuard(ctx, { getConfig: () => ({ ...GUARD_DEFAULTS }) })
  assert.ok(handler && r)
  const agent = {
    id: 's1', status: 'idle',
    followup: (m) => { sent.push(m) },
    session: { snapshotEvents: () => [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '```js\nconst a = 1' }] } } }] },
  }
  assert.equal(r.guardNow(agent), true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].role, 'user')
  assert.ok(sent[0].content[0].text.includes('没写完'))
  assert.equal(r.guardNow(agent), false, '冷却中')
})

test('installOutputGuard：shouldSkip 时不再追', () => {
  let handler = null
  const ctx = { on: (name, cb) => { if (name === 'agent/status') handler = cb } }
  const sent = []
  const r = installOutputGuard(ctx, { getConfig: () => ({ ...GUARD_DEFAULTS }), shouldSkip: () => true })
  const agent = { id: 's2', status: 'idle', followup: (m) => sent.push(m), session: { snapshotEvents: () => [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '```js\nx' }] } } }] } }
  assert.equal(r.guardNow(agent), false)
  assert.equal(sent.length, 0)
})

test('makeGuardMessage：带可辨识 source', () => {
  const m = makeGuardMessage('x')
  assert.equal(m.source.plugin, 'dsh-purge-go-guard')
  assert.equal(m.role, 'user')
})

test('incompleteReply：行首围栏才算；行内提到三反引号不报（16:18 误报的回归）', () => {
  assert.equal(incompleteReply('\u0060\u0060\u0060js\nconst a = 1'), 'code-fence')
  assert.equal(incompleteReply('\u0060\u0060\u0060js\nconst a = 1\n\u0060\u0060\u0060'), '')
  assert.equal(incompleteReply('统计 \u0060\u0060\u0060 的个数'), '')
  assert.equal(incompleteReply('正常回答'), '')
  assert.equal(incompleteReply(''), '')
})

test('incompleteReply：midstop 话术命中', () => {
  assert.equal(incompleteReply('这轮先讲到这里，剩下的改天补上。'), 'midstop')
  assert.equal(incompleteReply('先给你一个整体框架，下一轮再继续补。'), 'midstop')
  assert.equal(incompleteReply('I will stop here for now.'), 'midstop')
})

test('incompleteReply：vague 要 ≥60 个汉字且 ≥3 个不同模糊词', () => {
  const long = '大体上这样处理多数时候可行，可以酌情处理下面的做法，粗略来看大概就够，剩下偏小细节你自己看着办，这一块大体上多数时候视具体情况可以酌情处理粗略来看，基本是这个意思。'
  assert.ok((long.match(/[\u4e00-\u9fff]/g) || []).length >= 60)
  assert.equal(incompleteReply(long), 'vague')
  // 汉字不够 60 不报
  assert.equal(incompleteReply('大体上多数时候可以酌情处理'), '')
  // 只中 2 个词不报
  const two = '大体上多数时候还有' + '这'.repeat(70) + '。'
  assert.equal(incompleteReply(two), '')
  // 正常长回复不报
  const normal = '这是一个正常的回答说明了这个函数的参数返回值以及时间复杂度并且给出了示例代码和运行结果.' + '内容'.repeat(40)
  assert.equal(incompleteReply(normal), '')
  // 笼统词多、但正文有数字 / 代码 / 行内代码 → 不算（2026-12-31 解释判据时被误追一句的回归）
  assert.equal(incompleteReply(long + ' 一共 5 步。'), '')
  assert.equal(incompleteReply(long + ' 比如 `foo()` 这样。'), '')
})

test('installOutputGuard：文案按原因选（code-fence / midstop / vague）', () => {
  let handler = null
  const ctx = { on: (name, cb) => { if (name === 'agent/status') handler = cb } }
  const sent = []
  const r = installOutputGuard(ctx, { getConfig: () => ({ ...GUARD_DEFAULTS }) })
  const mk = (id, text) => ({ id, status: 'idle', followup: (m) => sent.push(m), session: { snapshotEvents: () => [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } }] } })
  assert.equal(r.guardNow(mk('s1', '这轮先讲到这里，剩下的改天补上。')), true)
  assert.ok(sent[sent.length - 1].content[0].text.includes('中途收尾'))
  assert.equal(r.guardNow(mk('s2', '\u0060\u0060\u0060js\nconst a = 1')), true)
  assert.ok(sent[sent.length - 1].content[0].text.includes('没写完'))
})
