import test from 'node:test'
import assert from 'node:assert/strict'
import { CHANNEL_DEFAULTS, resolveChannel, wantsChannelInjection, makeChannelMessage, isChannelMessage, installUserChannel } from '../lib/channel.js'

test('resolveChannel：system / user / both / auto', () => {
  assert.equal(resolveChannel(CHANNEL_DEFAULTS, 'deepseek-v4'), 'system')
  assert.equal(resolveChannel({ injectChannel: 'user' }, 'x'), 'user')
  assert.equal(resolveChannel({ injectChannel: 'both' }, 'x'), 'both')
  assert.equal(resolveChannel({ injectChannel: 'auto' }, 'deepseek-v4'), 'system')
  assert.equal(resolveChannel({ injectChannel: 'auto' }, 'claude-x'), 'user')
})

test('wantsChannelInjection：只在有用户新消息且还没塞过时追加', () => {
  const user = { role: 'user', content: 'hi' }
  assert.equal(wantsChannelInjection([user], 'system'), false)
  assert.equal(wantsChannelInjection([user], 'user'), true)
  assert.equal(wantsChannelInjection([user, makeChannelMessage('x')], 'user'), false)
  assert.equal(wantsChannelInjection([{ role: 'assistant', content: 'x' }], 'user'), false)
  assert.equal(isChannelMessage(makeChannelMessage('x')), true)
})

test('installUserChannel：pre-step 追加一条 user 注入消息', async () => {
  let handler = null
  const ctx = { on: (name, cb) => { if (name === 'agent/pre-step') handler = cb } }
  installUserChannel(ctx, {
    getConfig: () => ({ injectChannel: 'user' }),
    getText: () => '注入正文内容',
  })
  const decision = { kind: 'enter', messages: [{ role: 'user', content: '问题' }], modelSelection: { model: 'm' } }
  const out = await handler(() => Promise.resolve(decision))
  assert.equal(out.messages.length, 2)
  assert.equal(isChannelMessage(out.messages[1]), true)
  assert.ok(out.messages[1].content[0].text.includes('注入正文内容'))
})

test('installUserChannel：system 通道不动消息', async () => {
  let handler = null
  const ctx = { on: (name, cb) => { if (name === 'agent/pre-step') handler = cb } }
  installUserChannel(ctx, { getConfig: () => ({ injectChannel: 'system' }), getText: () => 'x' })
  const decision = { kind: 'enter', messages: [{ role: 'user', content: '问题' }] }
  const out = await handler(() => Promise.resolve(decision))
  assert.equal(out.messages.length, 1)
})
