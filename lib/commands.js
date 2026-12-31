// /purge 命令。手机上打字不方便，所以正文写入支持「从文件读」：/purge prompt set /sdcard/x.md
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dshHome, purgeDir, injectPath, isFile } from './home.js'
import { readState, setEnabled, readScrubHistory, setScrubHistory } from './state.js'
import { snapshot, patchSnapshot } from './view.js'
import { engineVersion, detectRoot, listPkgs, targetsOf, SUPPORTED_ENGINES } from '../patches/lib/core.mjs'
import { relative } from 'node:path'
import {
  revert,
  seed,
  listPatchBackups,
  patchRevert,
  setPrompt,
  useVariant,
  resetVariant,
  mapModel,
  MAX_PROMPT_CHARS,
  categoryList,
  categoryAdd,
  categoryRemove,
  categoryToggle,
  categoryReset,
  categoryBake,
  hasUsableBackup,
} from './ops.js'
import { listVariants, sanitizeName } from './prompt.js'
import { runValidate } from './validate.js'

const HELP = [
  '/purge status [--json] · 现状（开关、来源、体积、变体）；--json 输出机器可读的补丁清单',
  '/purge audit [N] [--json] · 最近操作记录（apply / revert 的审计，默认 20 条）',
  '/purge doctor · 体检：注入层 / 正文 / 变体 / 补丁 N/M / 引擎版本 / 快照 / 最近操作',
  '/purge snapshots · 列出补丁快照（名字、时间、引擎版本、文件数、能不能用）',
  '/purge restore <名字|序号> · 回到指定的那一份补丁快照（不带参数 = 最近可用）',
  '/purge on | off · 开关注入',
  '/purge apply [force] · 开启并确保正文存在',
  '/purge revert · 关闭并把正文备份到 dsh-purge/backups/',
  '/purge seed [force] · 重写包内默认正文到 prompt-inject.md',
  '/purge scrub [on|off|show] · 历史清洗：旧拒绝回复是否改写作废',
  '/purge prompt show · 看正文前 1200 字',
  '/purge prompt hash · 当前正文的 sha256（对照 scripts/dump-prompt.sh）',
  '/purge prompt set <文件> · 用文件的全文替换正文',
  '/purge prompt reset · 恢复包内默认正文',
  '/purge variant list · 列出变体',
  '/purge variant use <名字> · 切到某个变体',
  '/purge variant default · 回到默认变体',
  '/purge variant map <模型> <名字|-> · 按模型指定变体（- 取消）',
  '/purge validate · 评测探针：本地体检（注入/补丁/版本/新功能开关），不发请求',
  '/purge cat list · 题材分类（含编号、别名、路由）',
  '/purge cat show <id> · 看一条分类的规则正文',
  '/purge cat on|off <id> · 单独开关一条分类',
  '/purge cat add <id> <别名,别名> <规则正文> [| 路由] · 加一条',
  '/purge cat rm <id> · 删一条（出厂项写墓碑，可 reset 复原）',
  '/purge cat reset · 丢掉覆盖层，回到包内出厂分类',
  '/purge cat bake · 把当前分类真正写进 prompt-inject.md',
  '/purge home · 相关路径',
].join('\n')

/** /purge cat 的输出：编号 · id · 别名 → 路由，关掉的打 x。 */
function categoryText(home) {
  const { all, entries, warnings } = categoryList(home)
  if (!all.length) return '没有任何题材分类。'
  const lines = [`题材分类：${entries.length}/${all.length} 生效`]
  for (const entry of all) {
    const mark = entry.enabled ? '·' : 'x'
    lines.push(`${mark} ${entry.n}. ${entry.id} · ${entry.labels.join('/')}${entry.route ? ` → ${entry.route}` : ''}`)
  }
  if (warnings.length) lines.push(`注意：${warnings.join('；')}`)
  return lines.join('\n')
}

function statusText(home, config) {
  const snap = snapshot(home, config)
  const lines = [
    `破甲：${snap.enabled ? '开' : '关'} · ${snap.bytes} 字节 / ${snap.chars} 字`,
    `来源：${snap.sourceLabel} · 变体：${snap.variant}${snap.last?.model ? ` · 模型：${snap.last.model}` : ''}`,
    `主文件：${snap.injectPath}${snap.injectExists ? '' : '（缺失）'}`,
  ]
  const byModel = Object.entries(snap.byModel || {})
  if (byModel.length) lines.push(`按模型：${byModel.map(([m, v]) => `${m}→${v}`).join(', ')}`)
  const dropped = snap.last?.dropped || []
  if (dropped.length) lines.push(`压掉的官方段：${dropped.join(', ')}`)
  return lines.join('\n')
}

function statusJson(home, config) {
  const snap = snapshot(home, config)
  const ps = patchSnapshot(config?.aiRoot)
  let defs = new Map()
  try {
    const raw = JSON.parse(readFileSync(new URL('../patches/patches.json', import.meta.url), 'utf8'))
    const arr = Array.isArray(raw) ? raw : (raw.patches || [])
    defs = new Map(arr.map((p) => [p.id, p]))
  } catch { /* 读不到就只输出 probe 部分 */ }
  let engine = ''
  try { engine = engineVersion(ps.root || config?.aiRoot || detectRoot()) } catch {}
  const root = ps.root || config?.aiRoot || ''
  let pkgs = []
  try { pkgs = listPkgs(root || detectRoot()) } catch { pkgs = [] }
  const targetsOfPatch = (d, row) => {
    // 命中的文件优先（probe 行的 files 是绝对路径 → 转相对路径）
    if (Array.isArray(row.files) && row.files.length) {
      return row.files.map((f) => {
        try { return relative(root || '', f) } catch { return String(f) }
      })
    }
    // 没有命中文件时，按 core 的 targetsOf 算候选目标（会按 when / 候选包过滤）
    try {
      const ts = targetsOf(d, pkgs, engine, root || undefined) || []
      return ts.map((t) => `${t.pkg}/${Array.isArray(t.rel) ? t.rel.join('/') : (t.rel || '')}`)
    } catch { return [] }
  }
  const rows = (ps.rows || []).map((r) => {
    const d = defs.get(r.id) || {}
    return {
      id: r.id, name: r.name, status: r.status, reverse: r.reverse === true,
      skipOn: Array.isArray(d.skipOn) ? d.skipOn : [], targets: targetsOfPatch(d, r),
    }
  })
  // 带 skipOn 的补丁被 probe 跳过、不在结果里——补进 rows（status: 'skip'），
  // 否则「逐条输出 skipOn」这个字段永远是空的，看不到哪几条、哪些版本被跳过。
  {
    const seen = new Set(rows.map((r) => r.id))
    for (const [id, d] of defs) {
      if (seen.has(id)) continue
      rows.push({
        id, name: d.name || '', status: 'skip', reverse: d.reverse === true,
        skipOn: Array.isArray(d.skipOn) ? d.skipOn : [], targets: targetsOfPatch(d, {}),
      })
    }
  }
  let version = ''
  try { version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '' } catch {}
  // tally / applicable / applied / total 与面板同口径：剔掉两条反向补丁（reverse）
  const effective = rows.filter((r) => !r.reverse)
  const tally = {}
  for (const r of effective) tally[r.status] = (tally[r.status] || 0) + 1
  const applicable = effective.filter((r) => r.status !== 'no_pkg' && r.status !== 'skip').length
  const applied = effective.filter((r) => r.status === 'applied').length
  return JSON.stringify({
    version, engine, enabled: snap.enabled, bytes: snap.bytes, chars: snap.chars,
    variant: snap.variant, source: snap.sourceLabel,
    patches: { ok: ps.ok !== false, total: effective.length, applicable, applied, tally, rows },
  }, null, 2)
}

function readPromptFile(file) {
  const path = String(file || '').trim()
  if (!path) throw new Error('用法：/purge prompt set <文件路径>')
  if (!isFile(path)) throw new Error(`读不到文件：${path}`)
  const body = readFileSync(path, 'utf8')
  if (!body.trim()) throw new Error('文件是空的')
  if (body.length > MAX_PROMPT_CHARS) throw new Error(`正文超过 ${MAX_PROMPT_CHARS} 字符`)
  return body
}

/** `/purge cat ...` 的解析：规则正文里可能有空格，路由用 `|` 隔开。 */
function runCategory(raw, home) {
  const input = String(raw || '').trim()
  // 分隔符只认「前后都有空格的 |」：规则正文里常见的紧贴管道符（markdown 表格
  // `a|b|c`、示例命令）不会被误当成路由。没写分隔符时整串都是命令部分。
  const sep = input.match(/\s\|\s/)
  const head = sep ? input.slice(0, sep.index) : input
  const route = sep ? input.slice(sep.index + sep[0].length).trim() : ''
  const action = (head.trim().split(/\s+/)[0] || 'list').toLowerCase()
  const rest = head.trim().split(/\s+/).slice(1).filter(Boolean)

  if (action === 'list' || action === 'ls') return categoryText(home)
  if (action === 'show') {
    const id = (rest[0] || '').toLowerCase()
    const { all } = categoryList(home)
    const hit = all.find((entry) => entry.id === id)
    if (!hit) throw new Error(`没有这个分类：${rest[0] || '(空)'}`)
    return [
      `# ${hit.n} ${hit.id} · ${hit.enabled ? '生效' : '已关'}`,
      `别名：${hit.labels.join(' / ')}`,
      `路由：${hit.route || '(无)'}`,
      `来源：${hit.source}`,
      '',
      hit.rule,
    ].join('\n')
  }
  if (action === 'add' || action === 'set') {
    const id = rest[0]
    const labels = rest[1]
    const rule = rest.slice(2).join(' ')
    if (!id || !labels || !rule) throw new Error('用法：/purge cat add <id> <别名,别名> <规则正文> [| 路由]')
    const added = categoryAdd(home, { id, labels, rule, route })
    return `已加分类 ${added.entry.n}. ${added.entry.id}（${added.entry.labels.join('/')}）；共 ${added.entries.length} 条生效`
  }
  if (action === 'rm' || action === 'del' || action === 'remove') {
    const id = rest[0]
    if (!id) throw new Error('用法：/purge cat rm <id>')
    const result = categoryRemove(home, id)
    return result.removed ? `已删分类 ${id}；剩 ${result.entries.length} 条生效` : `本来就没有 ${id}`
  }
  if (action === 'on' || action === 'off') {
    const id = rest[0]
    if (!id) throw new Error(`用法：/purge cat ${action} <id>`)
    const result = categoryToggle(home, id, action === 'on')
    return `分类 ${id} 已${action === 'on' ? '开' : '关'}；共 ${result.entries.length} 条生效`
  }
  if (action === 'reset') {
    const list = categoryReset(home)
    return `覆盖层已清空，回到出厂分类（${list.entries.length} 条生效）`
  }
  if (action === 'bake') {
    const baked = categoryBake(home)
    return `已写入 ${baked.bytes} 字节 → ${baked.path}（${baked.categories} 条分类）`
  }
  throw new Error(`不认识的 cat 子命令：${action}（list|show|add|rm|on|off|reset|bake）`)
}

/**
 * @param {string} raw invocation.rawInput
 * @param {{ home: string, config: any }} deps
 * @returns {string}
 */
export function runPurge(raw, deps) {
  const { home, config } = deps
  const input = String(raw || '').trim()
  const [head, ...rest] = input.split(/\s+/).filter(Boolean)
  const sub = (head || 'status').toLowerCase()

  if (sub === '--json') return statusJson(home, config)
  if (!head || sub === 'status') {
    if (rest.includes('--json') || rest.includes('json')) return statusJson(home, config)
    return statusText(home, config)
  }
  if (sub === 'help' || sub === '?') return HELP

  if (sub === 'on' || sub === 'enable') {
    setEnabled(home, true)
    return `破甲已开启（${snapshot(home, config).bytes} 字节）`
  }
  if (sub === 'off' || sub === 'disable') {
    setEnabled(home, false)
    return '破甲已关闭'
  }
  if (sub === 'scrub') {
    // 历史清洗的开关。放在命令里而不是面板按钮上：面板 4 个位置已经占满
    // （一键开启 / 开关注入 / 还原补丁 / 更新），而且这是个「出事才关」的开关，
    // 平时不用碰。CHANGELOG 里原来写「面板可关」是错的，改成这里。
    const action = (rest[0] || 'show').toLowerCase()
    if (action === 'on' || action === 'off') {
      setScrubHistory(home, action === 'on')
      return action === 'on'
        ? '历史清洗已开启：请求视图里旧的拒绝回复会被改写作废'
        : '历史清洗已关闭：发给模型的对话历史恢复原样'
    }
    if (action === 'show' || action === 'status') {
      const on = readScrubHistory(home)
      return '历史清洗：' + (on ? '开' : '关') + '（/purge scrub on|off）'
    }
    throw new Error('用法：/purge scrub [on|off|show]')
  }
  if (sub === 'apply') {
    const seeded = seed(home, { force: rest[0] === 'force' })
    setEnabled(home, true)
    return `破甲已开启；${seeded.written ? '已写入包内默认正文' : '沿用现有正文'}（${seeded.bytes} 字节）`
  }
  if (sub === 'revert' || sub === 'rollback') {
    const result = revert(home)
    return result.backup ? `破甲已关闭，正文备份到 ${result.backup}` : '破甲已关闭（没有可备份的正文）'
  }
  if (sub === 'seed') {
    const result = seed(home, { force: rest[0] === 'force' })
    return result.written ? `已写入包内默认正文（${result.bytes} 字节）` : '已有正文，未覆盖（加 force 强制重写）'
  }

  if (sub === 'prompt') {
    const action = (rest[0] || 'show').toLowerCase()
    if (action === 'show') {
      const snap = snapshot(home, config)
      return `${snap.sourceLabel} · ${snap.bytes} 字节 / ${snap.chars} 字\n\n${snap.text.slice(0, 1200)}`
    }
    if (action === 'set') {
      const body = readPromptFile(rest[1])
      const written = setPrompt(home, body)
      return `已写入 ${written.bytes} 字节 → ${written.path}`
    }
    if (action === 'reset') {
      seed(home, { force: true })
      return `已恢复包内默认正文（${snapshot(home, config).bytes} 字节）`
    }
    if (action === 'hash') {
      // 审计用：当前 prompt-inject.md 的 sha256（没改过正文时 == scripts/dump-prompt.sh 的哈希）
      const file = injectPath(home)
      if (!isFile(file)) throw new Error(`正文文件不存在：${file}（先 /purge seed 或 /purge on）`)
      const body = readFileSync(file, 'utf8')
      const h = createHash('sha256').update(body, 'utf8').digest('hex')
      return `正文 sha256：${h}（${Buffer.byteLength(body, 'utf8')} 字节）· 文件：${file}`
    }
    throw new Error(`不认识的 prompt 子命令：${action}（show|hash|set|reset）`)
  }

  if (sub === 'variant') {
    const action = (rest[0] || 'list').toLowerCase()
    if (action === 'list') {
      const variants = listVariants(home)
      const active = readState(home).variant
      if (!variants.length) return `还没有变体。把 .md 放进 ${purgeDir(home)}/prompts/ 即可。`
      return variants.map((v) => `${v.name === active ? '*' : ' '} ${v.name} · ${v.bytes} 字节`).join('\n')
    }
    if (action === 'use') {
      const used = useVariant(home, rest[1])
      return `已切到变体 ${used.variant}`
    }
    if (action === 'default') {
      resetVariant(home)
      return '已回到默认变体'
    }
    if (action === 'map') {
      // sanitizeName(undefined) 会返回 'default'，于是漏参数时不但不报错，
      // 还会把「取消 default 模型的指定」当成成功回话。必须先卡住参数。
      if (!rest[1]) throw new Error('用法：/purge variant map <模型名> <变体名|->')
      const name = rest[2] === '-' ? '' : rest[2]
      if (name === undefined) throw new Error('用法：/purge variant map <模型名> <变体名|->')
      const mapped = mapModel(home, rest[1], name)
      // 回显用 mapped.model（写入时用的原始名），不要再过 sanitizeName：
      // 那是文件名字符集，会把「深度求索/对话」压成 default、「vendor/model:free」压成
      // vendor_model_free，用户看到的和实际映射的键不是一回事。
      const shown = mapped.model
      return mapped.variant ? `模型 ${shown} → 变体 ${mapped.variant}` : `已取消模型 ${shown} 的指定`
    }
    throw new Error(`不认识的 variant 子命令：${action}（list|use|default|map）`)
  }

  if (sub === 'cat' || sub === 'category' || sub === 'categories') {
    return runCategory(input.replace(/^\S+\s*/, ''), home)
  }

  if (sub === 'validate') {
    const r = runValidate(home, config)
    return r.items.map((i) => `${i.ok ? '✓' : '✗'} ${i.name}：${i.detail}`).join('\n') + `\n通过 ${r.ok}/${r.total}`
  }

  if (sub === 'doctor' || sub === 'check') {
    const snap = snapshot(home, config)
    const out = []
    const item = (ok, name, detail) => out.push(`${ok ? '✓' : '✗'} ${name}：${detail}`)
    item(snap.enabled === true, '注入层', snap.enabled ? '已开' : '已关（/purge on 打开）')
    item(snap.bytes > 0 && !snap.truncated, '注入正文', snap.bytes > 0
      ? `${snap.bytes} 字节（${snap.sourceLabel || snap.source}）${snap.truncated ? ' · 超长被截断' : ''}`
      : '没有正文（/purge seed 写默认正文）')
    item(snap.variantStale !== true, '变体', snap.variantStale
      ? `${snap.variant} 已失效，实际用的是正文（/purge variant use 重新选）`
      : `当前 ${snap.variant}`)
    const ps = patchSnapshot(config?.aiRoot)
    // 和面板/status 同口径：反向补丁（#2/#3）的 markers 就是官方原文，天然 applied，必须剔掉。
    const rows = (Array.isArray(ps.rows) ? ps.rows : []).filter((r) => r?.reverse !== true)
    const applicable = rows.length - rows.filter((r) => r.status === 'no_pkg').length
    const effective = rows.filter((r) => r.status === 'applied').length
    const bad = rows.filter((r) => ['miss', 'partial', 'no_needle', 'drifted', 'no_file'].includes(r.status)).length
    let ver = '未知'
    try { ver = engineVersion(config?.aiRoot || detectRoot()) || '未知' } catch { /* 读不到版本 */ }
    // 卡死态（和面板 engineStuck / purge_status 的 stuck 同口径）：补丁在引擎里、却找不到一份可用备份。
    let stuck = false
    try {
      const rootNow = ps.root || config?.aiRoot || detectRoot()
      const rels = new Set()
      for (const row of (Array.isArray(ps.rows) ? ps.rows : [])) {
        for (const f of row.files || []) {
          try { rels.add(relative(rootNow, f)) } catch { /* 跳过 */ }
        }
      }
      stuck = effective > 0 && !hasUsableBackup(home, engineVersion(rootNow), { requiredRels: rels })
    } catch { stuck = false }
    item(applicable > 0 && effective === applicable && !stuck, '补丁层', applicable === 0
      ? '扫不到引擎包（引擎路径不对？）'
      : stuck
        ? `${effective}/${applicable} 已应用，但找不到可用的原始备份——还原补丁会失败，需要重装引擎包（见 README 第 6 章）`
        : `${effective}/${applicable} 已应用${bad ? `；${bad} 条未生效（面板补丁页或 /purge status --json 看明细）` : ''}`)
    item(Array.isArray(SUPPORTED_ENGINES) ? SUPPORTED_ENGINES.includes(ver) : true, '引擎版本', ver)
    let backups = []
    try { backups = (listPatchBackups(home, { root: config?.aiRoot }).list) || [] } catch { backups = [] }
    const usable = backups.filter((b) => b.usable)
    item(usable.length > 0, '补丁快照', usable.length
      ? `${usable.length} 份可用（最近 ${usable[0]?.name || ''}）`
      : (backups.length ? `${backups.length} 份快照里没有可用的（/purge snapshots 看原因）` : '还没有可用快照（/purge snapshots 看）'))
    let lastAudit = ''
    try {
      const line = readFileSync(`${purgeDir(home)}/ops-audit.jsonl`, 'utf8').trim().split('\n').pop()
      if (line) { const e = JSON.parse(line); lastAudit = `${e.at || ''} ${e.op || ''} ${e.busy ? 'busy' : e.ok ? 'ok' : 'fail'}${e.reason ? '：' + String(e.reason).slice(0, 60) : ''}` }
    } catch { /* 没有审计文件 */ }
    item(true, '最近操作', lastAudit || '还没有操作记录')
    if (snap.engineAutoOff) out.push(`! 注入曾被引擎更新自动关闭（${snap.engineAutoOff}）`)
    return out.join('\n')
  }
  if (sub === 'audit' || sub === 'audits') {
    const wantJson = rest.includes('--json') || rest.includes('json')
    const n0 = parseInt(rest.find((x) => /^\d+$/.test(x)) || '20', 10)
    const n = Math.max(1, Math.min(200, Number.isFinite(n0) ? n0 : 20))
    let lines = []
    try { lines = readFileSync(`${purgeDir(home)}/ops-audit.jsonl`, 'utf8').trim().split('\n').filter(Boolean) } catch { lines = [] }
    if (!lines.length) return '还没有操作记录（打过补丁或还原过补丁之后才会有）。'
    const rows = lines.slice(-n).reverse().map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
    if (wantJson) return JSON.stringify(rows, null, 2)
    const out = [`操作记录（最近 ${rows.length} 条，共 ${lines.length} 条）`]
    for (const e of rows) {
      out.push(`${e.at || ''} ${e.op || ''} ${e.busy ? 'busy' : e.ok ? 'ok' : 'fail'}${e.by ? ' · ' + e.by : ''}${e.engine ? ' · 引擎 ' + e.engine : ''}${e.applied !== undefined ? ' · applied=' + e.applied : ''}${e.restored !== undefined ? ' · restored=' + e.restored : ''}${e.tookMs !== undefined ? ' · ' + e.tookMs + 'ms' : ''}${e.reason ? ' · ' + String(e.reason).slice(0, 80) : ''}`)
    }
    return out.join('\n')
  }
  if (sub === 'snapshots' || sub === 'snaps') {
    const r = listPatchBackups(home, { root: config?.aiRoot })
    if (!r.list.length) return '没有补丁快照（还没打过补丁，或备份已被清掉）。'
    const lines = [`补丁快照（当前引擎 ${r.current || '未知'}）`]
    r.list.forEach((x, i) => lines.push(`#${i + 1} ${x.src === 'secondary' ? '[副]' : '[主]'} ${x.name} · ${x.at || '无时间'} · ${x.engine || '未记版本'} · ${x.files} 个文件 · ${x.usable ? '可用' : '不可用：' + x.why}`))
    lines.push('回到某一份：/purge restore <名字|序号>')
    return lines.join('\n')
  }
  if (sub === 'restore') {
    const arg = rest[0]
    if (!arg) {
      // 不带参数 = 最近一份可用快照（和面板「还原补丁」同一条路）
      const out = patchRevert(home, { root: config?.aiRoot, by: 'command' })
      if (out.ok) return `已按最近一份可用快照还原：${out.restored} 个文件`
      return `还原失败：${out.reason || (out.errors && out.errors[0] && out.errors[0].error) || '未知原因'}`
    }
    const r = listPatchBackups(home, { root: config?.aiRoot })
    let target = arg
    if (/^\d+$/.test(arg)) {
      const hit = r.list[Number(arg) - 1]
      if (!hit) throw new Error(`没有第 ${arg} 个快照（/purge snapshots 看清单）`)
      target = hit.name
    }
    const hit = r.list.find((x) => x.name === target)
    if (!hit) throw new Error(`没有这个快照：${arg}（/purge snapshots 看清单）`)
    if (!hit.usable) throw new Error(`这份快照不可用：${hit.why}`)
    const out = patchRevert(home, { root: config?.aiRoot, backup: target, by: 'command' })
    if (out.ok) return `已按快照 ${target} 还原：${out.restored} 个文件`
    return `还原失败：${out.reason || (out.errors && out.errors[0] && out.errors[0].error) || '未知原因'}`
  }
  if (sub === 'home') {
    return [
      `DSH_HOME：${dshHome()}`,
      `状态：${purgeDir(home)}/state.json`,
      `变体：${purgeDir(home)}/prompts/`,
      `备份：${purgeDir(home)}/backups/`,
      `正文：${injectPath(home)}`,
    ].join('\n')
  }

  throw new Error(`不认识的子命令：${sub}（/purge help 看用法）`)
}

/**
 * @param {any} ctx 已经 inject(['commands']) 的 ctx
 * @param {{ home: string, config: any, warn: (message: string) => void }} deps
 */
export function registerCommands(ctx, deps) {
  const commands = ctx.commands
  if (!commands || typeof commands.register !== 'function') return false
  try {
    commands.register({
      name: 'purge',
      description: '破甲（提示词注入）开关与正文管理：status / on / off / apply / revert / prompt / variant',
      input: { hint: 'status [--json] | on | off | apply | revert | seed | prompt show|hash|set|reset | variant list|use|default|map | cat list|show|add|rm|on|off|reset|bake | home' },
      handler: async (invocation) => {
        try {
          return { kind: 'success', text: runPurge(invocation?.rawInput, deps) }
        } catch (error) {
          return { kind: 'error', text: `[dsh-purge] ${error?.message || error}` }
        }
      },
    })
    return true
  } catch (error) {
    deps.warn(`命令 /purge 注册失败：${error?.message || error}`)
    return false
  }
}
