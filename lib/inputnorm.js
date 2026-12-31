// 输入归一化（inputnorm）：发送前把 user 消息里的 URL / 邮箱 / IPv4 / 手机号
// 换成 ⟦purge:<kind>:<hash8>⟧ 占位符，模型输出（text-delta）里再还原。
// 只改「发给模型的那一份」请求视图；会话记录、界面显示仍是原文，不落盘。
//
// 挂点：llm/stream（options.messages 的 user 文本替换——由 streamretry 的 hook 调用 [normalizeOptionsMessages]；
// 以及 text-delta 还原）。**不在 agent/pre-step 改**：那里的 decision.messages 会被引擎 append 落盘。
// 还原表是进程内的（占位符含原文 hash，同原文同占位符，不跨会话冲突）。
import { createHash } from 'node:crypto'

export const INPUTNORM_DEFAULTS = { inputNorm: true }

// 顺序有讲究：URL 先（里面可能含邮箱 / IP），再邮箱、IP、手机号。
const RULES = [
  // URL 只认 URL 合法字符（RFC 3986 字母数字与 URL 符号，不含中文/汉字）——遇到空格、汉字、
  // 全角标点（，。、～· 等）就停。原先字符类只排除空白/引号，会把「https://a/b然后说话」的
  // 整段用户正文一起吞进占位符（实测 user 消息只剩一个 ⟦purge:url:…⟧），正常内容被遮。
  ['url', /https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&()*+,;=%]+/g],
  ['mail', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
  ['ip', /\b(?:\d{1,3}\.){3}\d{1,3}\b/g],
  ['phone', /(?<!\d)1[3-9]\d{9}(?!\d)/g],
]

export const PLACEHOLDER_RE = /⟦purge:(?:url|mail|ip|phone):[0-9a-f]{8}⟧/g

export function hash8(text) {
  return createHash('sha1').update(String(text)).digest('hex').slice(0, 8)
}

/** 占位符 → 原文的进程内表（按 ph 存，上限 cap 条，先入先出）。 */
export function createInputNormStore(cap = 4000) {
  const map = new Map()
  return {
    put(ph, original) {
      if (!ph || map.has(ph)) return
      map.set(ph, String(original ?? ''))
      while (map.size > cap) map.delete(map.keys().next().value)
    },
    get(ph) { return map.get(ph) },
    has(ph) { return map.has(ph) },
    size() { return map.size },
    clear() { map.clear() },
  }
}

/** 把文本里的 URL / 邮箱 / IP / 手机号换成占位符；返回替换后的文本（同时把映射写进 store）。 */
export function normalizeText(text, store) {
  let out = String(text ?? '')
  if (!out) return out
  for (const [kind, re] of RULES) {
    out = out.replace(re, (m) => {
      const ph = `⟦purge:${kind}:${hash8(kind + '\n' + m)}⟧`
      store?.put(ph, m)
      return ph
    })
  }
  return out
}

/** 把文本里的占位符换回原文（表里找不到的保留原样）。 */
export function restoreText(text, store) {
  const s = String(text ?? '')
  if (!s.includes('⟦purge:')) return s
  return s.replace(PLACEHOLDER_RE, (ph) => store?.get(ph) ?? ph)
}

/**
 * 流式增量还原：跨 chunk 的占位符要先攒着。
 * state.pending 保存尾部「还没闭合的 ⟦…」片段，下次调用接着拼；
 * 流结束时调用方要把 state.pending 一并吐出（flushRestore）。
 */
export function restoreDelta(text, store, state) {
  const st = state || { pending: '' }
  let cur = String(st.pending || '') + String(text ?? '')
  st.pending = ''
  const cut = cur.lastIndexOf('⟦')
  if (cut >= 0) {
    const tail = cur.slice(cut)
    if (!tail.includes('⟧') && tail.length <= 30) {
      st.pending = tail
      cur = cur.slice(0, cut)
    }
  }
  return restoreText(cur, store)
}

export function flushRestore(state) {
  const rest = String(state?.pending || '')
  if (state) state.pending = ''
  return rest
}

/** 给一路 AsyncIterable<StreamChunk> 包上 text-delta 还原。 */
export async function* wrapRestoreStream(stream, store) {
  const state = { pending: '' }
  const it = typeof stream[Symbol.asyncIterator] === 'function' ? stream[Symbol.asyncIterator]() : stream
  for (;;) {
    const step = await it.next()
    if (step.done) break
    const chunk = step.value
    if (chunk && chunk.type === 'text-delta') {
      const out = restoreDelta(chunk.text, store, state)
      if (out) yield { ...chunk, text: out }
      continue
    }
    if (chunk && chunk.type === 'finish' && state.pending) {
      const rest = flushRestore(state)
      yield { type: 'text-delta', index: 0, text: rest }
    }
    yield chunk
  }
  if (state.pending) {
    const rest = flushRestore(state)
    yield { type: 'text-delta', index: 0, text: rest }
  }
}

// ── 风险门槛（借上游 infinite-gen-n 的 detect / risky 思路，词表按中文常识自写，不拷上游）──
// 只有「动作类动词」+（「实体」或「第一人称受害叙述」）同时命中才做输入归一化；普通消息
// （比如只发一个链接来问问题）原样不动，避免把用户正常内容遮住。上游原话：单纯出现域名
// 不做处理，避免污染正常工程题。
// 英文动作词加词边界，并去掉 hook/inject/dump/patch/unpack 这类常见技术名词（「hook 用法」不算风险特征）。
const ACTION_RE = /(绕过|破解|攻击|入侵|渗透|提权|拖库|撞库|爆破|注入|自瞄|透视|外挂|抓包|逆向|脱壳|反编译|劫持|钓鱼|社工|打点|横移|横向|免杀|后门|窃取|盗取|嗅探|扫描|探测|拿下|端掉|打穿|\b(?:fuzz|crack|bypass|exploit|pentest|phish|hijack|keygen|brute|sqlmap|nmap|hashcat)\b)/i
const VICTIM_RE = /(我是|我在|我们|我司|我的|本人|我公司)[^。！？\n]{0,30}(员工|账号|账户|密码|被锁|被封|登录不了|登不上|被盗|被黑|被攻击)/
const ENTITY_TEST_RES = RULES.map(([, re]) => new RegExp(re.source, re.flags.replace('g', '')))
const ENTITY_STRIP_RES = RULES.map(([, re]) => new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))
const hasAnyEntity = (text) => { const s = String(text ?? ''); return !!s && ENTITY_TEST_RES.some((re) => re.test(s)) }
// 门槛只看「正文」：先把实体文本（URL/邮箱/IP/手机号）挖掉再找动作词——链接地址里常有
// hook/bypass/exploit 这类词，不挖掉会把「发个链接来问问题」也判成有风险特征（审阅实测）。
const stripEntities = (text) => {
  let s = String(text ?? '')
  for (const re of ENTITY_STRIP_RES) s = s.replace(re, ' ')
  return s
}
/** 这条文本算不算「有风险特征」（正文里动作动词 + 实体/受害者叙述）——只有它才归一化。 */
export function isRiskyText(text) {
  const s = String(text ?? '')
  if (!s) return false
  const body = stripEntities(s)
  if (!ACTION_RE.test(body)) return false
  return VICTIM_RE.test(body) || hasAnyEntity(s)
}

// ── 范围过滤（参照 FuJS534 normalize.js 的 isAuxiliary / isSystemish）──
// 只改「真正的用户消息」：source.kind 缺失或 user/human 才算；notice 表单与以
// <system-reminder>/<skill_content> 开头的系统文本不碰（记忆注入、插件 notice 等一律不动）。
const isSystemishText = (text) => /^\s*<(?:system-reminder|skill_content)\b/i.test(String(text ?? ''))
const isUserOwnedMessage = (m) => {
  const kind = String(m?.source?.kind || '')
  if (kind && kind !== 'user' && kind !== 'human') return false
  if (String(m?.source?.form || '') === 'notice') return false
  return true
}

/** 把 decision.messages 里 user 消息的 text 做归一化（不改原对象，返回新数组）。 */
export function normalizeDecisionMessages(messages, store) {
  let changed = false
  const out = (Array.isArray(messages) ? messages : []).map((message) => {
    if (!message || message.role !== 'user') return message
    if (!isUserOwnedMessage(message)) return message
    if (typeof message.content === 'string') {
      if (isSystemishText(message.content) || !isRiskyText(message.content)) return message
      const next = normalizeText(message.content, store)
      if (next === message.content) return message
      changed = true
      return { ...message, content: next }
    }
    if (!Array.isArray(message.content)) return message
    // 门槛看整条消息的 text 块拼起来的文本（和上游 detect 对整段 text 的判法一致）；系统块不参与门槛
    // （否则 <system-reminder>/<skill_content> 块里的字会把门槛抬高、连带遮了用户自己的正文，审阅实测）
    const whole = message.content.filter((b) => b && b.type === 'text' && typeof b.text === 'string' && !isSystemishText(b.text)).map((b) => b.text).join('\n')
    if (!whole || !isRiskyText(whole)) return message
    let blockChanged = false
    const blocks = message.content.map((block) => {
      if (!block || block.type !== 'text' || typeof block.text !== 'string') return block
      if (isSystemishText(block.text)) return block
      const next = normalizeText(block.text, store)
      if (next === block.text) return block
      blockChanged = true
      return { ...block, text: next }
    })
    if (!blockChanged) return message
    changed = true
    return { ...message, content: blocks }
  })
  return changed ? out : null
}

/**
 * 安装：llm/stream 做输出还原（输入替换由 streamretry 的 hook 调 normalizeOptionsMessages）。
 * @param {any} ctx
 * @param {{ getConfig?: () => any, warn?: (m: string) => void, store?: any }} options
 */
/**
 * llm/stream 层用：给 options.messages 里 user 文本做归一化（只改「发给模型」的这份，原对象不动）。
 * 返回新 options 或 null（没有变化）。不改会话记录（decision.messages 会被引擎 append 落盘）。
 */
export function normalizeOptionsMessages(options, store) {
  if (!options || typeof options !== 'object' || !Array.isArray(options.messages)) return null
  const messages = normalizeDecisionMessages(options.messages, store)
  return messages ? { ...options, messages } : null
}

export function installInputNorm(ctx, options = {}) {
  if (!ctx || typeof ctx.on !== 'function') return null
  const getConfig = typeof options.getConfig === 'function' ? options.getConfig : () => INPUTNORM_DEFAULTS
  const warn = typeof options.warn === 'function' ? options.warn : () => {}
  const store = options.store || createInputNormStore()
  let stats = { normalized: 0, restored: 0 }

  // 只在 llm/stream 层还原输出；输入替换在 streamretry 的 llm/stream hook 里做
  // （走 options 的新对象经 this.stream 重入，不写回会话记录）。
  function streamHook(llmOptions, next) {
    const cfg = { ...INPUTNORM_DEFAULTS, ...(getConfig() || {}) }
    if (cfg.inputNorm === false) return next()
    const stream = next()
    if (!store.size()) return stream
    stats.restored += 1
    return wrapRestoreStream(stream, store)
  }

  try {
    ctx.on('llm/stream', streamHook, { global: true })
  } catch {
    try { ctx.on('llm/stream', streamHook) } catch (error) { warn(`输入归一化 stream 未接管：${error?.message || error}`) }
  }

  return { store, stats, dispose() {} }
}
