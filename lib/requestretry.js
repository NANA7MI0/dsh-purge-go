// 请求失败自动重试（requestretry）：挂 agent/request-error 这个 waterfall，
// 对「临时性」失败返回 {kind:'retry'}（引擎会 continue 重来）；永久性失败不重试。
// 每个 (turn, step) 最多重试 requestRetryMax 次，避免死循环。
export const REQUESTRETRY_DEFAULTS = { requestRetry: true, requestRetryMax: 2 }

const TRANSIENT = /RATE|LIMIT|TIMEOUT|NETWORK|CONNECTION|ECONN|ETIMEDOUT|ECONNRESET|SERVER|OVERLOAD|EMPTY_RESPONSE|5\d\d|429/i
// SAFETY / FILTER / POLICY / MODERAT / BLOCK / SENSITIVE / REFUSAL：内容过滤/安全类失败永不重试
// （FuJS534 12-29 fix(auto-retry): never retry content-filter/safety failures 的同类词表）。
const PERMANENT = /AUTH|INVALID|FORBIDDEN|NOT_FOUND|CONTEXT|ABORT|CANCEL|CONTENT|UNSUPPORTED|BAD_REQUEST|MISSING|SAFETY|FILTER|POLICY|MODERAT|BLOCK|SENSITIVE|REFUSAL/i

/** 这个失败该不该重试：临时性错误才重试，永久/中止类不重试。纯函数。 */
export function isTransientFailure(failure) {
  if (!failure || typeof failure !== 'object') return false
  const code = String(failure.code || '')
  const msg = String(failure.message || '')
  if (PERMANENT.test(code)) return false
  if (ABORT_RE.test(code)) return false
  return TRANSIENT.test(code) || TRANSIENT.test(msg)
}
const ABORT_RE = /ABORT|CANCEL/i

export function createRetryCounter(cap = 200) {
  const byKey = new Map()
  return {
    take(key, max) {
      const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 0
      if (!key || limit <= 0) return false
      const n = byKey.get(key) || 0
      if (n >= limit) return false
      byKey.set(key, n + 1)
      while (byKey.size > cap) byKey.delete(byKey.keys().next().value)
      return true
    },
    reset() { byKey.clear() },
    size() { return byKey.size },
  }
}

export function installRequestRetry(ctx, options = {}) {
  if (!ctx || typeof ctx.on !== 'function') return null
  const getConfig = typeof options.getConfig === 'function' ? options.getConfig : () => REQUESTRETRY_DEFAULTS
  const warn = typeof options.warn === 'function' ? options.warn : () => {}
  const counter = options.counter || createRetryCounter()
  const stats = { retries: 0 }

  const hook = async (...args) => {
    const next = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
    const info = args[0] && typeof args[0] === 'object' ? args[0] : {}
    const decision = next ? await next() : undefined
    if (decision) return decision
    const cfg = { ...REQUESTRETRY_DEFAULTS, ...(getConfig() || {}) }
    if (cfg.requestRetry === false) return decision
    if (!isTransientFailure(info.failure)) return decision
    // 会话隔离：payload 里带 agent（dsh-agent 的 fused 加上的）；没有就退空串。
    const sid = String(info.agent?.session?.id || info.agent?.id || info.sessionId || '')
    const key = `${sid}:${info.turn || 0}:${info.step || 0}`
    if (!counter.take(key, cfg.requestRetryMax)) return decision
    stats.retries += 1
    // 诊断不落原始 failure/message（可能带用户内容或上游回显）；只记错误码与 provider。
    try { options.onRetry?.({ key, code: String(info.failure?.code || ''), provider: info.provider }) } catch { /* ignore */ }
    return { kind: 'retry' }
  }

  try { ctx.on('agent/request-error', hook, { global: true }) } catch (error) {
    try { ctx.on('agent/request-error', hook) } catch (error2) { warn(`请求失败自动重试未接管：${error2?.message || error2}`); return null }
  }
  return { stats, counter, dispose() {} }
}
