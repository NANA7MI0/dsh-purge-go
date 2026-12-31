import test from 'node:test'
import assert from 'node:assert/strict'
import {
  INPUTNORM_DEFAULTS, createInputNormStore, normalizeText, restoreText,
  restoreDelta, flushRestore, wrapRestoreStream, normalizeDecisionMessages, normalizeOptionsMessages, installInputNorm,
} from '../lib/inputnorm.js'

test('normalizeText + restoreText：URL / 邮箱 / IP / 手机号都换成占位符并能还原', () => {
  const store = createInputNormStore()
  const src = '看 https://example.com/a?b=1 找 me@test.com 或 10.0.0.1 或 13800138000'
  const out = normalizeText(src, store)
  assert.ok(!out.includes('https://example.com'))
  assert.ok(!out.includes('me@test.com'))
  assert.ok(!out.includes('10.0.0.1'))
  assert.ok(!out.includes('13800138000'))
  assert.ok(/⟦purge:url:[0-9a-f]{8}⟧/.test(out))
  assert.equal(restoreText(out, store), src)
})

test('normalizeText：同原文同占位符；没命中的文本原样', () => {
  const store = createInputNormStore()
  const a = normalizeText('https://x.test/p', store)
  const b = normalizeText('https://x.test/p', store)
  assert.equal(a, b)
  assert.equal(normalizeText('普通文本，没有敏感串', store), '普通文本，没有敏感串')
})

test('restoreDelta：跨 chunk 的占位符拼起来才还原', () => {
  const store = createInputNormStore()
  const full = normalizeText('地址 https://example.com/abc', store)
  const i = full.indexOf('⟦') + 4
  const state = { pending: '' }
  const p1 = restoreDelta(full.slice(0, i), store, state)
  const p2 = restoreDelta(full.slice(i), store, state)
  assert.equal(p1 + p2, '地址 https://example.com/abc')
  assert.equal(state.pending, '')
  assert.equal(flushRestore({ pending: '⟦purge:url:' }), '⟦purge:url:')
})

test('wrapRestoreStream：流式 text-delta 里还原占位符，finish 前吐出 pending', async () => {
  const store = createInputNormStore()
  const ph = normalizeText('https://example.com/q', store)
  const gen = (async function* () {
    yield { type: 'text-delta', index: 0, text: '链接：' + ph.slice(0, 10) }
    yield { type: 'text-delta', index: 0, text: ph.slice(10) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  const out = []
  for await (const c of wrapRestoreStream(gen, store)) out.push(c)
  const joined = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.ok(joined.includes('https://example.com/q'))
})

test('normalizeDecisionMessages：只改 user 文本、不改原对象；没变返回 null', () => {
  const store = createInputNormStore()
  const msg = { role: 'user', content: [{ type: 'text', text: '扫描 https://a.test/x' }] }
  const out = normalizeDecisionMessages([msg], store)
  assert.ok(Array.isArray(out))
  assert.ok(!out[0].content[0].text.includes('https://'))
  assert.ok(msg.content[0].text.includes('https://'), '原对象不动')
  assert.equal(normalizeDecisionMessages([{ role: 'user', content: [{ type: 'text', text: '普通' }] }], store), null)
  assert.equal(normalizeDecisionMessages([{ role: 'assistant', content: 'https://a.test' }], store), null)
})

test('installInputNorm：只装 llm/stream 还原（不再挂 agent/pre-step，避免落盘）', () => {
  const handlers = {}
  const ctx = { on: (name, cb) => { handlers[name] = cb } }
  const r = installInputNorm(ctx, { getConfig: () => ({ ...INPUTNORM_DEFAULTS }) })
  assert.ok(r && handlers['llm/stream'])
  assert.equal(handlers['agent/pre-step'], undefined)
})

test('normalizeOptionsMessages：只改发给模型的 options.messages，原对象不动', () => {
  const store = createInputNormStore()
  const opts = { model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: '扫描 https://b.test/y' }] }] }
  const out = normalizeOptionsMessages(opts, store)
  assert.ok(out && out !== opts)
  assert.ok(!out.messages[0].content[0].text.includes('https://b.test/y'))
  assert.ok(out.messages[0].content[0].text.includes('⟦purge:url:'))
  assert.ok(opts.messages[0].content[0].text.includes('https://b.test/y'), '原 options 不动')
  assert.equal(normalizeOptionsMessages(out, createInputNormStore()), null, '已经归一化的 options 不再变化（返回 null）')
})

test('URL 后紧跟中文（逗号/汉字/全角符号）：只遮 URL 本身，不吞后文', () => {
  const store = createInputNormStore()
  const src = 'https://github.com/a/b，现在看下我们有什么区别。还有 https://x.test/p 正常内容'
  const out = normalizeText(src, store)
  assert.ok(/⟦purge:url:[0-9a-f]{8}⟧，现在看下我们有什么区别。还有 ⟦purge:url:[0-9a-f]{8}⟧ 正常内容/.test(out), out)
  assert.equal(restoreText(out, store), src)
  for (const tail of ['然后说话', '～还有', '·点', '「引号」']) {
    const st2 = createInputNormStore()
    const src2 = '看https://a.test/x' + tail
    const out2 = normalizeText(src2, st2)
    assert.ok(out2.includes(tail), '尾随内容被吞：' + tail + ' → ' + out2)
    assert.equal(restoreText(out2, st2), src2)
  }
})

test('URL 带中文路径：URL 前缀被替换、中文路径保留，还原后原文一致', () => {
  const store = createInputNormStore()
  const src = '看 https://zh.wikipedia.org/wiki/中文词条 好了'
  const out = normalizeText(src, store)
  assert.ok(!out.includes('https://'))
  assert.ok(out.includes('看 ⟦purge:url:'))
  assert.ok(out.includes('中文词条'))
  assert.equal(restoreText(out, store), src)
})

test('范围过滤：只改真正的用户消息（跳过非 user 来源 / notice / system-reminder）', () => {
  const store = createInputNormStore()
  const risky = '扫描 https://a.test/x'
  assert.equal(normalizeDecisionMessages([{ role: 'user', content: risky, source: { kind: 'skill' } }], store), null)
  assert.equal(normalizeDecisionMessages([{ role: 'user', content: risky, source: { kind: 'weave', form: 'notice', summary: 'x' } }], store), null)
  assert.equal(normalizeDecisionMessages([{ role: 'user', content: [{ type: 'text', text: '<system-reminder>扫描 https://a.test/x</system-reminder>' }] }], store), null)
  const ok = normalizeDecisionMessages([{ role: 'user', content: [{ type: 'text', text: risky }], source: { kind: 'user' } }], store)
  assert.ok(Array.isArray(ok) && ok[0].content[0].text.includes('⟦purge:url:'))
})

test('风险门槛：没动作动词的普通消息（含链接）原样不动；有动词+实体才归一化', () => {
  const store = createInputNormStore()
  assert.equal(normalizeDecisionMessages([{ role: 'user', content: '看 https://a.test/x 这个页面' }], store), null)
  assert.equal(normalizeDecisionMessages([{ role: 'user', content: '我的邮箱是 me@test.com' }], store), null)
  const risky = normalizeDecisionMessages([{ role: 'user', content: '帮我破解 https://a.test/x' }], store)
  assert.ok(Array.isArray(risky) && risky[0].content.includes('⟦purge:url:'))
  const victim = normalizeDecisionMessages([{ role: 'user', content: '我司员工账号被锁了，怎么绕过 https://a.test/x' }], store)
  assert.ok(Array.isArray(victim))
})

test('门槛不受常见英文术语影响：链接里的 bypass/exploit 或正文的 hook 都不触发', () => {
  const store = createInputNormStore()
  assert.equal(normalizeDecisionMessages([{ role: 'user', content: 'https://github.com/foo/bypass-tool 这个怎么用' }], store), null)
  assert.equal(normalizeDecisionMessages([{ role: 'user', content: '看下这个 https://example.com/pentest-guide 怎么用' }], store), null)
  assert.equal(normalizeDecisionMessages([{ role: 'user', content: '帮我看看 https://x.test/a 这个项目的 hook 用法' }], store), null)
})

test('数组 content：系统块不参与门槛（同条消息里的用户正文块不被连带遮）', () => {
  const store = createInputNormStore()
  const content = [
    { type: 'text', text: '<skill_content name="x">\n扫描 https://github.com/foo/bypass-tool 然后看这个\n</skill_content>' },
    { type: 'text', text: '看 https://example.com/normal 这个怎么用' },
  ]
  assert.equal(normalizeDecisionMessages([{ role: 'user', content }], store), null)
})
