// 多通道注入（channel）：注入正文默认走 system 段（addSection），
// 也可以额外/改走 user 消息（中转/非 DeepSeek 模型的 system 可能被改或丢时兜底）。
//   injectChannel: 'system'（默认）| 'user' | 'both' | 'auto'
//   auto：模型名含 deepseek → system，其它 → user
// 只在「这一轮有新的用户消息」的 pre-step 追加一次（防止每个工具步重复加）。
import { randomUUID } from 'node:crypto'

export const CHANNEL_DEFAULTS = { injectChannel: 'system' }

export function resolveChannel(cfg = CHANNEL_DEFAULTS, model = '') {
  const raw = String(cfg.injectChannel || 'system').toLowerCase()
  if (raw === 'auto') return /deepseek/i.test(String(model || '')) ? 'system' : 'user'
  if (raw === 'user' || raw === 'both') return raw
  return 'system'
}

export function makeChannelMessage(text) {
  return {
    id: 'dsh-purge-go-channel-' + randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: String(text || '') }],
    source: { kind: 'dsh-purge-go', plugin: 'dsh-purge-go-channel', form: 'notice', summary: 'inject-channel' },
  }
}

export function isChannelMessage(message) {
  return Boolean(message && message.source && message.source.plugin === 'dsh-purge-go-channel')
}

/** 这一轮该不该追加 user 通道注入（纯函数，测试直接调）。 */
export function wantsChannelInjection(messages, channel) {
  if (channel === 'system') return false
  const list = Array.isArray(messages) ? messages : []
  if (list.some(isChannelMessage)) return false
  // runtime-context 快照消息也是 role:'user'（source.kind='runtime-context'），不算「本轮的新用户消息」。
  return list.some((m) => m && m.role === 'user' && m.source?.kind !== 'runtime-context')
}

export function installUserChannel(ctx, options = {}) {
  if (!ctx || typeof ctx.on !== 'function') return null
  const getConfig = typeof options.getConfig === 'function' ? options.getConfig : () => CHANNEL_DEFAULTS
  const getText = typeof options.getText === 'function' ? options.getText : () => ''
  const warn = typeof options.warn === 'function' ? options.warn : () => {}

  const wrap = async (...args) => {
    const next = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
    if (!next) return args[0]
    // pre-step waterfall 的入参（第一个参数）里有 modelSelection；next() 返回的 decision 里没有。
    const input = args[0] && typeof args[0] === 'object' ? args[0] : {}
    const decision = await next()
    if (!decision || typeof decision !== 'object' || !Array.isArray(decision.messages)) return decision
    const cfg = { ...CHANNEL_DEFAULTS, ...(getConfig() || {}) }
    const model = String(input.modelSelection?.model || decision.modelSelection?.model || '')
    const channel = resolveChannel(cfg, model)
    if (!wantsChannelInjection(decision.messages, channel)) return decision
    let text = ''
    try { text = String(getText(model, input) || '') } catch { text = '' }
    if (!text.trim()) return decision
    return { ...decision, messages: [...decision.messages, makeChannelMessage(text)] }
  }

  try {
    ctx.on('agent/pre-step', wrap, { global: true, prepend: true })
  } catch {
    try { ctx.on('agent/pre-step', wrap) } catch (error) { warn(`多通道注入未接管：${error?.message || error}`); return null }
  }
  return { dispose() {} }
}
