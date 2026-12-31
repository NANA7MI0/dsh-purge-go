// 评测探针（简单版，/purge validate）：本地体检 + 注入正文可渲染 + 补丁 + 新功能开关。
// 不发真请求（不烧 token）：只看本机状态能证明的部分。
import { snapshot, patchSnapshot } from './view.js'
import { engineVersion, detectRoot, SUPPORTED_ENGINES } from '../patches/lib/core.mjs'
import { readState } from './state.js'

export function runValidate(home, config = {}) {
  const items = []
  const add = (ok, name, detail) => items.push({ ok: Boolean(ok), name, detail })
  const snap = snapshot(home, config)
  const st = readState(home)
  add(snap.enabled === true, '注入层开关', snap.enabled ? '已开' : '已关')
  add(snap.bytes > 0, '注入正文', snap.bytes > 0 ? `${snap.bytes} 字节` : '空（/purge seed 写默认正文）')
  const text = String(snap.text || '')
  add(text.length > 0, '正文渲染', text.length > 0 ? `${text.length} 字` : '渲染为空')
  add(Number(snap.categories) > 0, '题材分类层', `${Number(snap.categories) || 0} 条`)
  let rows = []
  try { rows = (patchSnapshot(config?.aiRoot).rows || []).filter((r) => r && r.reverse !== true) } catch { rows = [] }
  const applicable = rows.length - rows.filter((r) => r.status === 'no_pkg').length
  const applied = rows.filter((r) => r.status === 'applied').length
  add(applicable > 0 && applied === applicable, '补丁层', applicable ? `${applied}/${applicable}` : '扫不到目标包')
  let ver = ''
  try { ver = engineVersion(config?.aiRoot || detectRoot()) || '' } catch { ver = '' }
  add(Boolean(ver && SUPPORTED_ENGINES.includes(ver)), '引擎版本', ver || '读不到')
  // 与面板同口径：配置硬开关关掉时显示「关」，不只读 state。
  const swOn = (key) => !(config && config[key] === false) && st[key] !== false
  add(swOn('streamRetry'), '流式拒答拦截', swOn('streamRetry') ? '开' : '关')
  add(swOn('inputNorm'), '输入归一化', swOn('inputNorm') ? '开' : '关')
  add(swOn('refusalMemory'), '拒答记忆升档', swOn('refusalMemory') ? '开' : '关')
  add(swOn('outputGuard'), '出口守卫', swOn('outputGuard') ? '开' : '关')
  add(swOn('requestRetry'), '失败自动重试', swOn('requestRetry') ? '开' : '关')
  const channel = st.injectChannel || (config && config.injectChannel) || 'system'
  add(typeof channel === 'string' && channel.length > 0, '多通道注入', channel)
  const ok = items.filter((i) => i.ok).length
  return { items, ok, total: items.length }
}
