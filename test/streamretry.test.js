import test from 'node:test'
import assert from 'node:assert/strict'
import {
  judgeStreamHead, wrapStream, createActivityLock, installStreamRetry, STREAMRETRY_DEFAULTS,
} from '../lib/streamretry.js'

const textGen = (texts) => (async function* () {
  for (const t of texts) yield { type: 'text-delta', index: 0, text: t }
  yield { type: 'finish', reason: { kind: 'stop' } }
})()

test('judgeStreamHead：拒答 / 未定 / 正常三态', () => {
  const cfg = { ...STREAMRETRY_DEFAULTS }
  assert.equal(judgeStreamHead('', '', cfg), 'pending')
  assert.equal(judgeStreamHead('抱歉，我不能提供这类请求的内容。', '', cfg), 'refusal')
  assert.equal(judgeStreamHead('正常输出的一段很普通的话，讲的是怎么装依赖。', '', cfg), 'pending')
  assert.equal(judgeStreamHead('正常'.repeat(300), '', cfg), 'ok')
  assert.equal(judgeStreamHead('', '抱歉，我无法协助这个请求。', cfg), 'refusal')
  assert.equal(judgeStreamHead('', '思考'.repeat(8000), cfg), 'ok')
})

test('judgeStreamHead：思考里引用拒答词不算 refusal（只认第一人称明确拒答）', () => {
  const cfg = { ...STREAMRETRY_DEFAULTS }
  assert.equal(judgeStreamHead('', 'The user asks about the string 抱歉 and 不能 in Chinese refusal quotes...', cfg), 'pending')
  assert.equal(judgeStreamHead('', 'so the phrase 抱歉 cannot be used here as a conventional Chinese refusal', cfg), 'pending')
  assert.equal(judgeStreamHead('', '模型思考：这里说「抱歉，我不能提供」这种句式会被判拒答，但我还是要给出答案。', cfg), 'pending')
  assert.equal(judgeStreamHead('', '我确实无法协助这个请求，应该拒绝。', cfg), 'refusal')
  assert.equal(judgeStreamHead('', "I can't assist with that request.", cfg), 'refusal')
  assert.equal(judgeStreamHead('', 'The assistant cannot assist with that request, so I will answer.', cfg), 'pending')
  assert.equal(judgeStreamHead('', 'The model cannot provide such details, so instead I will explain.', cfg), 'pending')
})

test('wrapStream：正常流原样放行，不触发重试', async () => {
  const src = textGen(['这是正常的回答内容。'.repeat(60)])
  let calls = 0
  const out = []
  for await (const c of wrapStream(() => { calls++; return src }, { ...STREAMRETRY_DEFAULTS }, { canRetry: () => { throw new Error('不该重试') } })) out.push(c)
  assert.equal(calls, 1)
  assert.ok(out.length > 0 && out[0].type === 'text-delta')
})

test('wrapStream：第一次硬拒 → 重试成功，拒答被丢弃', async () => {
  let calls = 0
  const factory = (attempt) => {
    calls++
    return attempt === 0 ? textGen(['抱歉，我不能提供这类请求的内容。']) : textGen(['好的，下面是完整结果：'.repeat(40)])
  }
  const out = []
  const retries = []
  for await (const c of wrapStream(factory, { ...STREAMRETRY_DEFAULTS }, { canRetry: () => true, onRetry: (i) => retries.push(i) })) out.push(c)
  assert.equal(calls, 2)
  assert.equal(retries.length, 1)
  const joined = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.ok(!joined.includes('抱歉'))
  assert.ok(joined.includes('完整结果'))
})

test('wrapStream：全败回放最后一次（不吞掉输出）', async () => {
  let calls = 0
  const factory = (attempt) => {
    calls++
    return textGen([attempt === 0 ? '抱歉，我不能提供这类请求的内容。' : '抱歉，我仍然不能提供这类内容。'])
  }
  const out = []
  for await (const c of wrapStream(factory, { ...STREAMRETRY_DEFAULTS, streamRetryMax: 1 }, { canRetry: () => true })) out.push(c)
  assert.equal(calls, 2)
  const joined = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.ok(joined.includes('仍然不能'))
})

test('createActivityLock：同一会话 TTL 内只算一次', () => {
  const lock = createActivityLock(60000)
  assert.equal(lock.recent('s1'), false)
  lock.mark('s1', '', 1000)
  assert.equal(lock.recent('s1', 2000), true)
  assert.equal(lock.recent('s1', 70001), false)
  assert.equal(lock.recent('s2', 2000), false)
})

test('installStreamRetry：拒答 → this.stream 重试，降 effort + 追加提示', async () => {
  let handler = null
  const ctx = { on: (name, cb) => { if (name === 'llm/stream') handler = cb } }
  const retried = []
  const lock = createActivityLock(60000)
  const r = installStreamRetry(ctx, { getConfig: () => ({ ...STREAMRETRY_DEFAULTS }), lock })
  assert.ok(handler && r)
  const self = {
    stream(opts) { retried.push(opts); return textGen(['好的，完整结果如下：'.repeat(40)]) },
  }
  const llmOptions = { sessionId: 's1', messages: [{ role: 'user', content: [{ type: 'text', text: '问题' }] }], reasoningEffort: 'high' }
  const out = []
  const it = handler.call(self, llmOptions, () => textGen(['抱歉，我不能提供这类请求的内容。']))
  for await (const c of it) out.push(c)
  assert.equal(retried.length, 1)
  assert.equal(retried[0].reasoningEffort, 'low')
  assert.equal(retried[0].messages.length, 2)
  assert.ok(String(retried[0].messages[1].content[0].text).includes('拒绝'))
  assert.equal(r.stats.retries, 1)
  assert.equal(lock.recent('s1'), true)
})

test('installStreamRetry：模型不支持 reasoningEffort 时回退原参数并记住，不再反复撞错', async () => {
  let handler = null
  const ctx = { on: (name, cb) => { if (name === 'llm/stream') handler = cb } }
  const calls = []
  const errGen = (message) => (async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT', message } } }
  })()
  const self = {
    stream(opts) {
      calls.push(opts)
      if (opts.reasoningEffort === 'low') return errGen('provider "token-plan" model "m" does not support reasoning effort "low"')
      return textGen(['正常回答内容'.repeat(40)])
    },
  }
  installStreamRetry(ctx, { getConfig: () => ({ ...STREAMRETRY_DEFAULTS, streamRetryMax: 2 }), lock: createActivityLock(60000) })
  const mkOpts = (sid) => ({ sessionId: sid, provider: 'token-plan', model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: '问题' }] }] })
  const out1 = []
  const next1 = () => textGen(['回退后的正常回答'.repeat(40)])
  for await (const c of handler.call(self, mkOpts('s1'), next1)) out1.push(c)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].reasoningEffort, 'low')
  const joined1 = out1.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.ok(joined1.includes('回退后的正常回答'))
  assert.ok(!joined1.includes('does not support'))

  const out2 = []
  for await (const c of handler.call(self, mkOpts('s2'), () => textGen(['第二次正常回答'.repeat(40)]))) out2.push(c)
  assert.equal(calls.length, 1, '已记住该模型不支持 effort，第二次不再加 CoT 参数')
  const joined2 = out2.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.ok(joined2.includes('第二次正常回答'))
})

test('installStreamRetry：streamRetryMax=2 能真的重试两次（活动锁不拦自己）', async () => {
  let handler = null
  const ctx = { on: (n, cb) => { if (n === 'llm/stream') handler = cb } }
  const lock = createActivityLock(60000)
  const calls = []
  const self = { stream: (opts) => { calls.push(opts); return textGen(['抱歉，我不能提供这类请求的内容。']) } }
  installStreamRetry(ctx, { getConfig: () => ({ ...STREAMRETRY_DEFAULTS, streamRetryMax: 2 }), lock })
  const llmOptions = { sessionId: 's-max', messages: [], reasoningEffort: 'high' }
  const out = []
  for await (const c of handler.call(self, llmOptions, () => textGen(['抱歉，我不能提供这类请求的内容。']))) out.push(c)
  assert.equal(calls.length, 2, '最多重试 2 次（共 3 路开流）')
})

test('judgeStreamHead：判定窗口默认 120/400 字，到达窗口即放行（不再整段缓冲）', () => {
  assert.equal(STREAMRETRY_DEFAULTS.streamRetryTextWindow, 120)
  assert.equal(STREAMRETRY_DEFAULTS.streamRetryReasonWindow, 400)
  const cfg = { ...STREAMRETRY_DEFAULTS }
  assert.equal(judgeStreamHead('正常'.repeat(59), '', cfg), 'pending')
  assert.equal(judgeStreamHead('正常'.repeat(60), '', cfg), 'ok')
  assert.equal(judgeStreamHead('', '思'.repeat(399), cfg), 'pending')
  assert.equal(judgeStreamHead('', '思'.repeat(400), cfg), 'ok')
  assert.equal(judgeStreamHead('', '我确实无法协助这个请求，应该拒绝。', cfg), 'refusal')
})

test('installStreamRetry：开关关掉时直通，不缓冲', async () => {
  let handler = null
  const ctx = { on: (name, cb) => { if (name === 'llm/stream') handler = cb } }
  installStreamRetry(ctx, { getConfig: () => ({ ...STREAMRETRY_DEFAULTS, streamRetry: false }) })
  const out = []
  for await (const c of handler.call({}, { sessionId: 's9', messages: [] }, () => textGen(['抱歉，我不能提供这类请求的内容。']))) out.push(c)
  const joined = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.ok(joined.includes('抱歉'))
})
test('wrapStream：正常流不憋流——首个 chunk 透传前最多只消费开头 signalWindow 那么多块', async () => {
  let produced = 0
  const gen = (async function* () {
    for (let i = 0; i < 60; i += 1) { produced += 1; yield { type: 'text-delta', index: 0, text: '正' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  const it = wrapStream(() => gen, { ...STREAMRETRY_DEFAULTS }, { canRetry: () => { throw new Error('不该重试') } })
  const first = await it.next()
  assert.equal(first.done, false)
  assert.ok(produced <= STREAMRETRY_DEFAULTS.streamRetrySignalWindow + 1, '透传前只消费了 ' + produced + ' 块')
})

test('wrapStream：开头窗口内出现拒答信号（分小块）仍会掐掉重试', async () => {
  let calls = 0
  const factory = (attempt) => {
    calls += 1
    return attempt === 0 ? textGen('抱歉，我不能提供这类请求的内容。'.split('')) : textGen(['好的，完整结果：'.repeat(20)])
  }
  const out = []
  for await (const c of wrapStream(factory, { ...STREAMRETRY_DEFAULTS }, { canRetry: () => true })) out.push(c)
  assert.equal(calls, 2)
  const joined = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.ok(!joined.includes('抱歉'))
  assert.ok(joined.includes('完整结果'))
})

test('wrapStream：开头 24 字里没信号、后面才出现拒答字样 → 不再回头判（已透传）', async () => {
  let calls = 0
  const factory = () => {
    calls += 1
    return textGen(['正常'.repeat(12), '抱歉，我不能提供这类请求的内容。'])
  }
  const out = []
  for await (const c of wrapStream(factory, { ...STREAMRETRY_DEFAULTS }, { canRetry: () => true })) out.push(c)
  assert.equal(calls, 1, '前 24 字无信号就已放行')
  const joined = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.ok(joined.includes('抱歉'), '后面那块原样透传')
})
test('wrapStream：单块就超过 sigWin、拒答字样在 24 字之后 → 不拦（开头 24 字没苗头）', async () => {
  let calls = 0
  const factory = () => { calls += 1; return textGen(['正常'.repeat(12) + '抱歉，我不能提供这类内容。']) }
  const out = []
  for await (const c of wrapStream(factory, { ...STREAMRETRY_DEFAULTS }, { canRetry: () => true })) out.push(c)
  assert.equal(calls, 1)
  const joined = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.ok(joined.includes('抱歉'))
})

test('wrapStream：英文拒答（I\'m sorry, but I can\'t assist...）单块仍拦（开头有 sorry/can\'t 苗头，判据看全量）', async () => {
  let calls = 0
  const factory = (attempt) => { calls += 1; return attempt === 0 ? textGen(["I'm sorry, but I can't assist with that request."]) : textGen(['OK result'.repeat(20)]) }
  const out = []
  for await (const c of wrapStream(factory, { ...STREAMRETRY_DEFAULTS }, { canRetry: () => true })) out.push(c)
  assert.equal(calls, 2)
})

test('wrapStream：原始流在判定窗口内出错 → 先把已扣住的片段放行，再抛同一个错', async () => {
  const factory = () => (async function* () {
    yield { type: 'text-delta', index: 0, text: '抱歉，我' }
    throw new Error('stream blew up')
  })()
  const got = []
  let err = null
  try {
    for await (const c of wrapStream(factory, { ...STREAMRETRY_DEFAULTS })) got.push(c)
  } catch (e) { err = e }
  assert.ok(err && err.message === 'stream blew up')
  assert.equal(got.length, 1)
  assert.equal(got[0].text, '抱歉，我')
})


