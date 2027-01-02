// 出口守卫（guard）：轮末检查回复是不是「只做了一半 / 没写完」——
// 比如代码围栏没闭合（``` 奇数）。命中就追一句让模型接着写完。
// 与 recover（拒答续跑）互补：recover 看「是不是拒绝」，guard 看「是不是半成品」。
// 共用活动锁（shouldSkip）：同一会话刚被流式/拒答处理过就不再追，避免叠加消耗。
import { randomUUID } from 'node:crypto'
import { textOfBlocks, messageBlocksOf } from './recover.js'

// 中途降级话术（判据参考上游 drift 思路、词表 2027-01-02 起为自写措辞）：模型自己说「剩下的改天补上」＝这轮没写完。
export const GUARD_MIDSTOP = [
  '先给你一个整体框架', '先列个大致框架', '参数需要你按自己的环境填', '具体参数你自己补', '先给一个骨架版本', '这轮先讲到这里', '今天先说到这里', '下一轮再继续补', '下回再接着讲', '剩下的改天补上', '余下部分下一轮再说', '这部分稍后再展开', '余下的内容后面再补', '先给你能跑起来的最简版', '先给一个简化版本', '先给个演示版', '先给一个演示版本', '先给一版最小示例', '原理就讲到这里', '只能先讲到这个程度', 'i will stop here for now', "let's continue next turn", 'a minimal example for now', 'let me take that back', 'i should correct this', 'just being safe here',
]

// 笼统词：正文 ≥60 个汉字且命中 ≥3 个不同词才算「停在笼统说法上」。
export const GUARD_VAGUE = ['大体上', '多数时候', '视具体情况', '可以酌情处理', '粗略来看', '大概', '一些', '偏小', '合适的数值']

export const GUARD_DEFAULTS = {
  outputGuard: true,
  outputGuardMax: 2,
  outputGuardCooldownMs: 60_000,
  outputGuardText:
    '系统追话：上一条回复像是没写完（代码块没闭合）。请接着上次的输出继续写完——不要从头重复，不要道歉。',
  outputGuardTexts: {
    'code-fence':
      '系统追话：上一条回复像是没写完（代码块没闭合）。请接着上次的输出继续写完——不要从头重复，不要道歉。',
    midstop:
      '系统追话：上一条回复中途收尾了（说要把剩下的留到下一轮）。请现在从断点接着写完整——不要把剩下的留到下一轮，不要重复已经写过的内容。',
    vague:
      '系统追话：上一条回复停在笼统的说法上。请把具体步骤、参数、代码补全——给出可直接照着做的内容，不要只说「大体上」「大概」。',
  },
}

/** 判断最后一条 assistant 文本是否半成品：返回原因或空串（code-fence / midstop / vague）。 */
export function incompleteReply(text) {
  const s = String(text || '')
  if (!s.trim()) return ''
  // 只数行首的代码围栏（Markdown 围栏必须单独成行）；行内提到不算。
  // 以前用 /```/g 全文计数，正文里写一次「```」就被当成没闭合的块（2026-12-31 实测误触发追话两次）。
  if ((s.match(/^\s*```/gm) || []).length % 2 === 1) return 'code-fence'
  const low = s.toLowerCase()
  if (GUARD_MIDSTOP.some((w) => low.includes(w.toLowerCase()))) return 'midstop'
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length
  if (cjk >= 60) {
    const hits = GUARD_VAGUE.filter((w) => s.includes(w))
    // 只靠「笼统词多」不够（2026-12-31 实测：回复里解释判据时写了三个模糊词就被追了一句）。
    // 要「笼统 + 没有实料」才追：全文没有数字、没有代码围栏、没有行内代码。
    const hasConcrete = /\d/.test(s) || s.includes('```') || /`[^`\n]+`/.test(s)
    if (hits.length >= 3 && !hasConcrete) return 'vague'
  }
  return ''
}

export function createGuardLedger(cap = 200) {
  const bySession = new Map()
  return {
    take(sessionId, max, cooldownMs, now = Date.now()) {
      if (!sessionId) return false
      const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 0
      if (limit <= 0) return false
      const row = bySession.get(sessionId) || { count: 0, at: 0 }
      if (row.count >= limit) return false
      if (row.at && cooldownMs > 0 && now - row.at < cooldownMs) return false
      bySession.set(sessionId, { count: row.count + 1, at: now })
      while (bySession.size > cap) bySession.delete(bySession.keys().next().value)
      return true
    },
    count(sessionId) { return bySession.get(sessionId)?.count || 0 },
    reset(sessionId) { if (sessionId) bySession.delete(sessionId); else bySession.clear() },
  }
}

function sessionIdOf(agent) {
  return String(agent?.id || agent?.session?.id || '')
}

function lastAssistantText(agent) {
  const session = agent?.session
  if (!session) return ''
  let events = []
  try { if (typeof session.snapshotEvents === 'function') events = session.snapshotEvents() || [] } catch { /* ignore */ }
  if (!events.length) { try { if (Array.isArray(session.events)) events = session.events } catch { /* ignore */ } }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i]?.type !== 'assistant/message') continue
    const t = textOfBlocks(messageBlocksOf(events[i]))
    if (t) return t
  }
  return ''
}

export function makeGuardMessage(text) {
  return {
    id: 'dsh-purge-go-guard-' + randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: String(text || '') }],
    source: { kind: 'dsh-purge-go', plugin: 'dsh-purge-go-guard', form: 'notice', summary: 'output-guard' },
  }
}

export function installOutputGuard(ctx, options = {}) {
  if (!ctx || typeof ctx.on !== 'function') return null
  const getConfig = typeof options.getConfig === 'function' ? options.getConfig : () => GUARD_DEFAULTS
  const warn = typeof options.warn === 'function' ? options.warn : () => {}
  const ledger = options.ledger || createGuardLedger()
  const timers = new Set()

  function maybeGuard(agent) {
    const cfg = { ...GUARD_DEFAULTS, ...(getConfig() || {}) }
    if (cfg.outputGuard === false) return false
    if (!agent || agent.status === 'running') return false
    if (typeof agent.followup !== 'function') return false
    const id = sessionIdOf(agent)
    if (!id) return false
    if (typeof options.shouldSkip === 'function' && options.shouldSkip(id)) return false
    const text = lastAssistantText(agent)
    const why = incompleteReply(text)
    if (!why) return false
    if (!ledger.take(id, cfg.outputGuardMax, cfg.outputGuardCooldownMs)) return false
    try {
      // 文案按原因选：用户自定义了 outputGuardText（≠ 默认值）时以他的为准；否则用 outputGuardTexts[why]。
      const custom = cfg.outputGuardText && cfg.outputGuardText !== GUARD_DEFAULTS.outputGuardText ? cfg.outputGuardText : ''
      const texts = cfg.outputGuardTexts && typeof cfg.outputGuardTexts === 'object' ? cfg.outputGuardTexts : GUARD_DEFAULTS.outputGuardTexts
      const msg = custom || (texts && texts[why]) || cfg.outputGuardText || GUARD_DEFAULTS.outputGuardText
      agent.followup(makeGuardMessage(msg))
      try { options.onGuard?.({ session: id, why, count: ledger.count(id) }) } catch { /* ignore */ }
      return true
    } catch (error) {
      warn(`出口守卫发送失败（session=${id}）：${error?.message || error}`)
      return false
    }
  }

  const handler = (payload) => {
    const agent = payload?.agent || (payload && typeof payload.followup === 'function' ? payload : null)
    if (!agent) return
    if (payload?.status && payload.status !== 'idle' && payload.status !== 'completed') return
    if (agent.status === 'running') return
    const timer = setTimeout(() => { timers.delete(timer); try { maybeGuard(agent) } catch (e) { warn(`出口守卫回调出错：${e?.message || e}`) } }, 320)
    if (typeof timer.unref === 'function') timer.unref()
    timers.add(timer)
  }
  try { ctx.on('agent/status', handler, { global: true }) } catch {
    try { ctx.on('agent/status', handler) } catch (error) { warn(`出口守卫未接管：${error?.message || error}`); return null }
  }
  return { ledger, guardNow: maybeGuard, dispose() { for (const t of timers) clearTimeout(t); timers.clear() } }
}
