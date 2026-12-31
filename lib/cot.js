// CoT / 输出预算控制（cot）：在 llm/stream 入口调整请求参数。
//   · reasoningEffort 没指定时兜到 low（用户手选 high/max 等更高档时不拉回）；
//   · maxTokens 只抬不降：给了且小于下限时抬到下限（没给就不动，尊重模型默认）。
// 纯函数 adjustCotOptions 可直接测；接入在 streamretry 的 llm/stream 钩子里调用。
// 注意 maxTokens 下限默认 0（不抬）：qwen4-sakura 一类模型配置只有 8192，盲抬到 32768 会越限。
// 需要抬的人显式配 cotMinMaxTokens。
export const COT_DEFAULTS = { cotControl: true, cotEffort: 'low', cotMinMaxTokens: 0 }

export function adjustCotOptions(options, cfg = COT_DEFAULTS) {
  if (!options || typeof options !== 'object') return null
  const c = { ...COT_DEFAULTS, ...(cfg || {}) }
  if (c.cotControl === false) return null
  let changed = false
  const next = { ...options }
  if (options.reasoningEffort === undefined && c.cotEffort) {
    next.reasoningEffort = String(c.cotEffort)
    changed = true
  }
  const min = Number(c.cotMinMaxTokens)
  if (Number.isFinite(min) && min > 0 && options.maxTokens !== undefined) {
    const cur = Number(options.maxTokens)
    if (Number.isFinite(cur) && cur > 0 && cur < min) {
      next.maxTokens = min
      changed = true
    }
  }
  return changed ? next : null
}
