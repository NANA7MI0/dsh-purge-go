// 一致性检查：仓库里的说法与实际代码/数据到底对不对得上。
//
// 为什么单独立一个文件：AGENTS 5.3 要求在推送前逐项核，靠眼睛看必漏。
// 这里把能机械核的全核了，核不了的（叙述角度、锚点语义）留给人看。
import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { probe, tally, SUPPORTED_ENGINES } from '../patches/lib/core.mjs'
import { patchAdvice, registerTools } from '../lib/tools.js'
import { buildView, collect } from '../lib/dshgo.js'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
// 补丁表本身：查「多变补丁能不能命中」要用到变体数量
const PATCHES = JSON.parse(fs.readFileSync(path.join(ROOT, 'patches', 'patches.json'), 'utf8'))
const ENGINE = process.env.DSH_AI_ROOT || '/opt/dsh/node_modules/@deepseek-ai'
const hasEngine = fs.existsSync(ENGINE)
if (!hasEngine) console.log('\n⚠ 找不到引擎包（' + ENGINE + '），跳过依赖它的数字核对；其余项照查。')
let bad = 0
let ok = 0
const fail = (msg) => { bad += 1; console.log('  ✖ ' + msg) }
const pass = (msg) => { ok += 1; console.log('  ✔ ' + msg) }

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const pkg = JSON.parse(read('package.json'))
const pjson = JSON.parse(read('patches/patches.json'))
const patches = pjson.patches || pjson

console.log('\n【1】版本号')
{
  const v = pkg.version
  const cl = read('CHANGELOG.md')
  if (!cl.includes('## ' + v)) fail('CHANGELOG 里没有 ' + v + ' 这一节')
  else pass('CHANGELOG 有 ' + v + ' 这一节')
  // CHANGELOG 里最新的那一节必须就是当前版本（不是有就行）
  const first = (cl.match(/^## (\d+\.\d+\.\d+)/m) || [])[1]
  if (first !== v) fail('CHANGELOG 最新一节是 ' + first + '，package.json 是 ' + v)
  else pass('CHANGELOG 最新一节就是当前版本')
  // 文档里出现的版本号不机械核：引擎版本（0.2.2-rc.1）、App 版本、npm 上旧包的版本
  // 都在同一批 md 里，靠正则分不清语境，硬核只会制造误报。这类交给推送前人工看。
  console.log('    （文档里其它版本号属引擎/App/npm 旧包，不机械核）')
}

console.log('\n【2】面板描述（状态页摘要/补丁格/按钮/底部按钮 + v2 四个列表页签）')
{
  const expectButtons = ['重读', '一键开启', '开关注入']
  const home = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'cons-'))
  // 先建 home 再建视图：buildView 要读 profile 判断「重装是否跑完」，
  // 不传 home 就会读真实的那份，本机装法一变测试结果就飘。
  const view = buildView(home)
  fs.mkdirSync(path.join(home, 'dsh-purge'), { recursive: true })
  fs.writeFileSync(path.join(home, 'dsh-purge', 'state.json'), JSON.stringify({ enabled: true }))
  const data = collect(home, { aiRoot: ENGINE })
  for (const b of expectButtons) {
    if (!data.buttonItems.some((x) => x.label === b)) fail('面板缺按钮：' + b)
  }
  if (data.buttonItems.length > 4) fail('按钮超过 4 个（App 会丢掉多出来的）')
  else pass('按钮 ' + data.buttonItems.length + ' 个，含 ' + expectButtons.join('/'))
  // v2：根 stack 的 children 前 4 个是页签节点（每个 stack 里包一个 list 单行：图标+标题+副标题+切页动作），
  // 后面才是当前页的块；v2 必须正好 4 个页签，缺一个/多一个都判失败。
  // v1（降级单页）没有页签，只查每个 actions 块自己的 4 个上限（已由下面那条覆盖）。
  const isTabNode = (n) => !!n && n.type === 'stack' && Array.isArray(n.children) && n.children[0]?.type === 'list' && n.children[0].items?.[0]?.action?.id === 'switchTab'
  const tabCount = (() => { const kids = view.type === 'stack' && Array.isArray(view.children) ? view.children : []; let k = 0; while (isTabNode(kids[k])) k++; return k })()
  if (view.type === 'tabs') {
    const n = (view.items || []).length
    if (n > 4) fail('页签 ' + n + ' 个 > 4')
    else pass('面板 ' + n + ' 个页签')
  } else if (view.v === 2) {
    if (tabCount !== 4) fail('v2 面板应有 4 个列表页签，实际 ' + tabCount)
    else pass('面板 4 个列表页签')
  } else {
    pass('面板 v1 单页（' + (view.children || []).length + ' 块，无页签上限）')
  }
  if (Array.isArray(data.tailActions) && data.tailActions.length > 4) fail('底部按钮超过 4 个')
  else pass('底部按钮 ' + (Array.isArray(data.tailActions) ? data.tailActions.length : 0) + ' 个')
  const flat = JSON.stringify(view)
  if (flat.includes('data.tables')) fail('面板还绑着 data.tables')
  else pass('面板没有明细表绑定')
  // 文档里不该再提已删的块
  for (const f of ['README.md', 'docs/tools.md']) {
    const t = read(f)
    if (/注入层五行|下方明细表|明细表（按状态分表）/.test(t)) fail(f + ' 还在提已删的区块')
  }
  fs.rmSync(home, { recursive: true, force: true })
}

console.log('\n【3】补丁数字（实测对照，不写死）')
if (!hasEngine) { console.log('    跳过：没有引擎包') } else {
  const rows = probe(ENGINE)
  const t = tally(rows)
  const real = rows.filter((r) => r.reverse !== true)
  const applicable = real.length - (t.no_pkg || 0)
  const applied = real.filter((r) => r.status === 'applied').length
  console.log('    实测：总 ' + rows.length + ' / 剔 reverse 后 ' + real.length + ' / 适用 ' + applicable + ' / applied ' + applied + ' / no_pkg ' + (t.no_pkg || 0))
  const docs = ['README.md', 'docs/patches.md', 'docs/tools.md', 'docs/troubleshooting.md', 'docs/restore.md']
  for (const f of docs) {
    const txt = read(f)
    // 找「60/60」「57/57」这类旧组合
    for (const m of txt.matchAll(/(\d+)\/(\d+)/g)) {
      const [, a, b] = m
      if (a === b && Number(a) !== applicable && Number(a) > 20) {
        fail(f + ' 里写 ' + m[0] + '，实测应是 ' + applicable + '/' + applicable)
      }
    }
    for (const m of txt.matchAll(/(\d+) 条 app|applied (\d+)/g)) {
      const n = Number(m[1] || m[2])
      if (n > 20 && n !== applied) fail(f + ' 说 applied ' + n + '，实测 ' + applied)
    }
  }
  pass('文档数字与实测对照完成')
}

console.log('\n【3.4】有变体的补丁至少能命中一个')
if (!hasEngine) { console.log('    跳过：没有引擎包') } else {
  // 0.7.4 的 SCRUB_HISTORY 只认一种 return 写法，另一些 dsh-go 版本会把那一行包成
  // dshGoRecall.tagHistory(...)，于是 probe 判 miss、面板一直挂「1 条待处理」、
  // 点一键开启也消不掉。加变体能解决，但下次再写新补丁还会踩同一个坑——
  // 所以这里加一条硬检查：凡是给了多个变体的补丁，不能一个都命中不了。
  const rows = probe(ENGINE)
  const byName = new Map(rows.map((r) => [r.name, r]))
  const multi = PATCHES.filter((p) => Array.isArray(p.replacements) && p.replacements.length > 1)
  if (!multi.length) {
    console.log('    跳过：没有多变的补丁')
  } else {
    let bad = 0
    for (const p of multi) {
      const row = byName.get(p.name)
      if (!row) continue
      // miss = 所有 pattern 都不在文件里、且没有我们的标记 —— 说明一个变体都对不上
      if (row.status === 'miss' || row.status === 'no_needle') {
        bad += 1
        fail(p.name + '（#' + p.id + '）有 ' + p.replacements.length + ' 个变体，但一个都命中不了：' + row.status)
      }
      // 状态是 partial 时，hits 必须小于变体数（否则说明全没打上却判成 partial）
      if (row.status === 'partial' && row.hits === p.replacements.length) {
        bad += 1
        fail(p.name + '（#' + p.id + '）判 partial 但 ' + row.hits + '/' + row.total + ' 全未命中，应按 miss 处理')
      }
    }
    if (!bad) pass(multi.length + ' 条多变补丁都至少能命中一个变体')
  }
}

console.log('\n【3.5】面板与工具卡同一套口径')
if (!hasEngine) { console.log('    跳过：没有引擎包') } else {
  // 面板（lib/dshgo.js 的 collect）和工具卡（lib/tools.js 的 patchInfo）各自算一遍数字，
  // 剔反向补丁的规则必须一致，否则同一台机器两个界面两个数（0.6.9 之前就出过：面板 58/58、工具卡 60/86）。
  const home = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'dual-'))
  fs.mkdirSync(path.join(home, 'dsh-purge'), { recursive: true })
  fs.writeFileSync(path.join(home, 'dsh-purge', 'state.json'), JSON.stringify({ enabled: true }))
  const panel = collect(home, { aiRoot: ENGINE })
  const defs = []
  registerTools({ tools: { register: (d) => defs.push(d) }, effect() {}, on() {} }, { home, config: {} })
  const st = defs.find((d) => d.name === 'purge_status')
  const info = await st.execute()
  const panelN = panel.patchText.split('/')
  // 不比 summary 里的字符串——它的措辞会变；比它返回的字段，那是同一套代码算出来的
  const applied = Number((info.patches && info.patches.tally && info.patches.tally.applied) || 0)
  const applicable = Number((info.patches && info.patches.applicable) || 0)
  if (!applicable) fail('purge_status 里读不到 applicable')
  else if (Number(panelN[0]) !== applied) {
    fail('面板分子 ' + panelN[0] + ' ≠ 工具卡 applied ' + applied + '（有一边没剔反向补丁）')
  } else pass('面板 ' + panel.patchText + ' 与工具卡 ' + applied + '/' + applicable + ' 口径一致')
  fs.rmSync(home, { recursive: true, force: true })
}

console.log('\n【4】状态词与按钮文案')
{
  const dshgo = read('lib/dshgo.js')
  // 从代码里抽全部状态条文案，不再硬编码。0.7.6 加了第四句「已更新待重启」，
  // 原来硬编码的检查还写着「三句都在」、文档也还写「三句话」，两边一起错。
  const inCode = [...dshgo.matchAll(/'([^'\n]*?\s·\s点开[^'\n]*?)'/g)].map((m) => m[1])
  const codeSet = new Set(inCode)
  if (!codeSet.size) fail('lib/dshgo.js 里一句状态条文案都没抽到（正则或代码结构变了）')
  else pass('状态条共 ' + codeSet.size + ' 句：' + [...codeSet].join(' / '))

  const docFiles = ['README.md', 'docs/tools.md', 'docs/troubleshooting.md']
  const docAll = docFiles.map((f) => read(f)).join('\n')

  // 代码 → 文档：每句都要在文档里出现（写全，或至少写了「 · 」前面的部分）
  for (const text of codeSet) {
    const head = text.split('·')[0].trim()
    if (!docAll.includes(text) && !docAll.includes(head)) {
      fail('状态条这句代码里有、文档里没写：' + text)
    }
  }
  // 文档 → 代码：文档里写的每句，代码里必须有
  for (const f of docFiles) {
    // 只认同一行内的反引号片段：不限行的话会跨代码块匹配到整段内容
    for (const m of read(f).matchAll(/`([^`\n]{4,30}·\s点开[^`\n]{2,12})`/g)) {
      if (!codeSet.has(m[1].trim())) fail(f + ' 里写「' + m[1].trim() + '」，但 lib/dshgo.js 里没有这句')
    }
  }
}

// 2026-12-09：用户可见文案全量对账。
//
// 上一轮只核了状态条那几句。但「加了状态条/加了按钮/换了面板文案」时，
// 仓库里提到它的地方可能不止一处——README 一段、docs 一段、CHANGELOG 一段，
// 改漏哪处都是「说法和实际不一致」。这条把按钮名与面板文案也拉进来。
//
// 分两档，故意的：
//   逐字核：按钮名、状态条——它们短、稳定，抄进文档不费力，不一致就是错
//   只核关键词：面板 summary——长句，要求逐字抄进 README 会把 README 写成一堆代码，
//               所以退一步，只查它提到的关键词在文档里出现过没有
// 全部文档，共用的列表。
//
// 放进块里会变成块作用域——「参数对账」那组也用它，于是报 docFilesAll is not defined
// （实测踩过）。放模块级，两组共享。
//
// 排除 CHANGELOG：它按规则只记录历史现象，旧版本的说法本来就该保持原样。
const docFilesAll = [
  'README.md',
  ...fs.readdirSync('docs').filter((f) => f.endsWith('.md')).map((f) => 'docs/' + f),
].filter((f) => fs.existsSync(f))

console.log('\n【文案对账】按钮名与面板文案 ↔ 文档')
{
  const code = read('lib/dshgo.js')
  // 全部文档一起查，不再挑子集。
  //
  // 之前只查 4 份（README / tools / states / troubleshooting），理由是
  // 「restore.md、patches.md 讲操作步骤，不是因为文案」——但界面文案一旦改，
  // 任何一份文档都可能说过它，漏掉哪份都是「说法和实际不一致」。
  // 宁可多扫一遍，也不要人工判断「这份要不要查」。
  //
  // 排除 CHANGELOG：它按规则只记录历史现象，旧版本的说法本来就该保持原样。
  const docsAll = docFilesAll.map(read).join('\n')

  // ① 按钮名：代码里出现的每个 label，文档里都要有
  //    「正在…」是过程态（点下去到返回之间显示的），不是按钮名，跳过
  //    「补丁」是 metric 的 label，不是按钮，但它出现在文档里，一并核
  const labels = [...code.matchAll(/label: '([^']{2,8})'/g)]
    .map((m) => m[1])
    .filter((s) => !s.startsWith('正在'))
  let badLabel = 0
  for (const s of new Set(labels)) {
    if (!docsAll.includes(s)) { fail('按钮/标签「' + s + '」代码里有、文档里没写'); badLabel++ }
  }
  if (badLabel === 0) pass('按钮与标签 ' + new Set(labels).size + ' 个，文档里都有')

  // ② 面板 summary：只在它提到具体功能时才核
  //
  // 拆整句做关键词匹配试过，28 处误报——自然语言里「一次搞定」「想用补丁层就点」
  // 这种说法文档不会原样出现。改成只认一张固定的名词表：
  // 面板里说了「临时目录」，文档里就必须有「临时目录」这个词；
  // 至于「重启就没了」怎么说、说几遍，不核。
  //
  // 加新功能时往这张表里加一行，就能让面板和文档对上。
  const FEATURE_WORDS = [
    // 安装位置相关
    '临时目录', '重装', '持久位置', '内存盘', '持久目录',
    // 两层状态
    '补丁', '注入', '还原补丁', '一键开启', '开关注入', '注入层', '补丁层',
    // 动作
    '重启', '更新', '重读', '划掉 App',
    // 界面载体
    '原生界面', '胶囊', '状态条', '面板',
    // 功能
    '历史清洗', '题材分类', '变体',
  ]
  const summaryText = [...code.matchAll(/summary\s*=\s*([\s\S]{0,600}?)\n\s*(?:} else|\}|$)/g)]
    .map((m) => m[1])
    .join('')
  let badWord = 0
  const hitWords = []
  for (const w of FEATURE_WORDS) {
    if (!summaryText.includes(w)) continue
    hitWords.push(w)
    if (!docsAll.includes(w)) { fail('面板文案提到「' + w + '」，但文档里一次都没出现'); badWord++ }
  }
  if (badWord === 0) {
    pass('面板提到 ' + hitWords.length + ' 个功能词，' + docFilesAll.length + ' 份文档里都有：' + hitWords.join('/'))
  }
}

// 2026-12-09：参数与子命令对账。
//
// 上一组核的是「有没有提到这个词」，这组核的是「每个取值都写全了没有」。
// 漏一个 enum 值，用户照着敲就报错——比如 purge_prompt 的 action 少了 map，
// 文档里就查不到「按模型指定变体」怎么用。
console.log('\n【参数对账】enum 取值与子命令 ↔ 文档')
{
  const code = read('lib/tools.js')
  // 用全部文档，不只 tools.md——install.sh 的参数写在 docs/install.md 里，
  // 只查 tools.md 会把已有的说明误判成「没写」
  const docs = docFilesAll.map(read).join('\n')

  // ① 工具的 enum 取值
  //    形如 action: { type: 'string', enum: ['show', 'set', ...] }
  //    逐个值在 docs/tools.md + README 里找；找不到就是文档漏了
  let badEnum = 0
  let enumCount = 0
  for (const m of code.matchAll(/enum: \[([^\]]+)\]/g)) {
    const values = m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean)
    // 往前找最近的一个 name: 'xxx'，作为报错时的工具名
    const before = code.slice(0, m.index)
    const owner = [...before.matchAll(/name: '(purge_[a-z_]+)'/g)].pop()
    const tool = owner ? owner[1] : '某个工具'
    for (const v of values) {
      enumCount++
      // 只认被反引号包起来的，避免把正文里的普通词算进去
      if (!docs.includes('`' + v + '`')) {
        fail(tool + ' 的取值「' + v + '」文档里没写成 `' + v + '`')
        badEnum++
      }
    }
  }
  if (badEnum === 0) pass('工具 enum 共 ' + enumCount + ' 个取值，文档里都写全了')

  // ② install.sh 的参数
  //    从 case 分支里抠 --xxx，逐个在 README + docs/install.md 里找
  const sh = read('install.sh')
  // 只认 case 分支里的参数（形如 "    --dry)"），不认调用子命令时传的
  // （--out、--root、--backup 是 purge-patch.mjs 的参数，不是 install.sh 的）
  const flags = [...new Set([...sh.matchAll(/^\s+(--[a-z][a-z-]+)[)|]/gm)].map((m) => m[1]))]
  let badFlag = 0
  for (const f of flags) {
    if (!docs.includes(f)) { fail('install.sh 支持 ' + f + '，文档里没提'); badFlag++ }
  }
  if (badFlag === 0) pass('install.sh 参数 ' + flags.length + ' 个，文档里都有：' + flags.join(' '))

  // ③ purge-patch.mjs 的三个子命令
  const cli = read('patches/purge-patch.mjs')
  const subs = ['probe', 'apply', 'restore'].filter(
    (s) => cli.includes("'" + s + "'") || cli.includes('"' + s + '"') || cli.includes('cmd === "' + s + '"'),
  )
  let badSub = 0
  for (const s of subs) {
    // 和 enum 一样要求反引号：裸词太容易从别处蹭到
    // （docs 里「restore」这个词在讲备份还原时会自然出现，不能算说明了子命令）
    if (!docs.includes('`' + s + '`')) {
      fail('purge-patch.mjs 有子命令 ' + s + '，文档里没写成 `' + s + '`')
      badSub++
    }
  }
  if (badSub === 0) pass('CLI 子命令 ' + subs.length + ' 个，文档里都有')
}

console.log('\n【5】工具名与命令')
{
  const toolsSrc = read('lib/tools.js')
  const named = [...toolsSrc.matchAll(/name: '([a-z_]+)'/g)].map((m) => m[1])
  const docs = read('README.md') + read('docs/tools.md')
  for (const n of new Set(named)) {
    if (!docs.includes(n)) console.log('    ⚠ 工具 ' + n + ' 在代码里有、文档没提')
  }
  pass('工具名对照完成（' + new Set(named).size + ' 个）')
  // CLI 三个子命令
  for (const c of ['probe', 'apply', 'restore']) {
    if (!read('patches/purge-patch.mjs').includes('cmd === "' + c + '"')) fail('CLI 缺子命令：' + c)
  }
  pass('CLI 三个子命令都在')
}

console.log('\n【6】文件结构')
{
  const structDoc = fs.existsSync(path.join(ROOT, 'docs/structure.md')) ? read('docs/structure.md') : ''
  if (!structDoc) fail('docs/structure.md 不存在')
  else {
    // 文档里列出的 lib/*.js 是否都真在
    for (const m of structDoc.matchAll(/lib\/([a-z]+\.js)/g)) {
      if (!fs.existsSync(path.join(ROOT, 'lib', m[1]))) fail('structure.md 提到 lib/' + m[1] + '，实际没有')
    }
    // 文档只说「19 个 .js」不逐个列名，所以核数量而不是核名单
    const jsN = fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.js')).length
    const m = structDoc.match(/lib\/\s+[^\n]*?(\d+) 个 \.js/)
    if (!m) console.log('    ⚠ structure.md 没写 lib 下有多少个 .js')
    else if (Number(m[1]) !== jsN) fail('structure.md 说 lib 有 ' + m[1] + ' 个 .js，实际 ' + jsN)
    else pass('structure.md 的 lib 数量对得上（' + jsN + '）')
    // test/ 同理
    const tN = fs.readdirSync(path.join(ROOT, 'test')).length
    const tm = structDoc.match(/test\/\s+(\d+) 个文件/)
    if (tm && Number(tm[1]) !== tN) fail('structure.md 说 test 有 ' + tm[1] + ' 个文件，实际 ' + tN)
    pass('structure.md 与实际文件对照完成')

    // README 体积表里的「N 个文件」也要和 git ls-files 对上。
    // 这一条以前没人查：structure.md 改对了，README 那张表还写着 64，两个数字各说各话。
    const readme = read('README.md')
    const vm = readme.match(/体积 \|\s*(\d+) 个文件/)
    if (!vm) {
      console.log('    ⚠ README 体积表没写文件数')
    } else {
      // git ls-files 要包 try/catch：README 教用户的归档安装方式解出来没有 .git，
      // 那种目录里跑这个脚本会抛 ChildProcessError，把后面【7】【8】两组带崩。
      let tracked = null
      try {
        // 仓库里的文件 = 已跟踪 + 未跟踪但没被忽略的（未提交的新增文件也要算，
        // 否则 README 写「全部文件」会和实际差一截）。
        const trackedList = execSync('git ls-files', { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').filter(Boolean)
        const otherList = execSync('git ls-files --others --exclude-standard', { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').filter(Boolean)
        tracked = new Set([...trackedList, ...otherList]).size
      } catch {
        console.log('    ⚠ 没有 .git 或 git 不可用，跳过文件数核对')
      }
      if (tracked !== null) {
        // 必须 if/else：fail() 只计数不 return，写成 if + 无条件 pass 的话
        // 同一件事会同时打「✖ 实际 73」和「✔ 一致（73）」，自相矛盾。
        if (Number(vm[1]) !== tracked) {
          fail('README 体积表说 ' + vm[1] + ' 个文件，git ls-files 实际 ' + tracked)
        } else {
          pass('README 体积表的文件数与 git 一致（' + tracked + '）')
        }
      }
    }
  }
}

console.log('\n【6.6】文件树一致：npm 包清单 ↔ 仓库应发文件')
{
  // issue #7 第 4 条：三条通道（npm / install.sh / 面板更新）要落到同一份文件树。
  // 这里机械核 npm 包：npm pack --dry-run 的实际清单，必须等于仓库里 files 白名单命中的文件
  // （git ls-files + 未跟踪但未忽略的文件），不多不少。
  let all = []
  try {
    all = [
      ...execSync('git ls-files', { cwd: ROOT, encoding: 'utf8' }).trim().split('\n'),
      ...execSync('git ls-files --others --exclude-standard', { cwd: ROOT, encoding: 'utf8' }).trim().split('\n'),
    ].filter(Boolean)
  } catch {
    console.log('    ⚠ 没有 .git 或 git 不可用，跳过文件树核对')
  }
  if (all.length) {
    const pats = Array.isArray(pkg.files) ? pkg.files : []
    // npm 的 files 否定规则与顺序无关：只要被 `!` 命中就始终排除（不是「后写的覆盖先写的」）
    const match = (rel, p) => rel === p || rel.startsWith(p.replace(/\/$/, '') + '/')
    const hit = (rel) => {
      if (pats.some((raw) => raw.startsWith('!') && match(rel, raw.slice(1)))) return false
      return pats.some((raw) => !raw.startsWith('!') && match(rel, raw))
    }
    const expected = new Set(all.filter(hit))
    expected.add('package.json')
    try {
      const packed = new Set(JSON.parse(execSync('npm pack --dry-run --json', { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))[0].files.map((f) => f.path))
      const missing = [...expected].filter((x) => !packed.has(x))
      const extra = [...packed].filter((x) => !expected.has(x))
      if (missing.length) fail('npm 包缺文件（应发未发）：' + missing.slice(0, 6).join(', ') + (missing.length > 6 ? ' …共 ' + missing.length + ' 个' : ''))
      if (extra.length) fail('npm 包多出不在 files 白名单的文件：' + extra.slice(0, 6).join(', '))
      if (!missing.length && !extra.length) pass('npm 包清单与仓库应发文件一致（' + packed.size + ' 个）')
    } catch (e) {
      fail('npm pack --dry-run 失败：' + (e && e.message ? e.message : e))
    }
  }
}

console.log('\n【7】README 内部锚点')
{
  const readme = read('README.md')
  const heads = [...readme.matchAll(/^##+ (.+)$/gm)].map((m) => m[1].trim())
  const slug = (s) => s.toLowerCase().replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '')
  const ids = new Set(heads.map(slug))
  for (const m of readme.matchAll(/\]\(#([^)]+)\)/g)) {
    const id = m[1]
    if (!ids.has(id) && !heads.some((h) => slug(h).startsWith(id.slice(0, 8)))) {
      fail('README 里锚点 #' + id + ' 找不到对应标题')
    }
  }
  pass('README 锚点对照完成（' + heads.length + ' 个标题）')
}

console.log('\n【8】跨文件锚点（docs 之间、docs 指 README）')
{
  // 为什么单列这一组：README 的章节重新编号过好几次（15 章压成 9 章），
  // docs/ 里那些../README.md#2-安装 之类的链接跟不上，全都指到空处。
  // 原来的第 7 组只查 README 内部，跨文件这类一直没查，实测漏了 8 处。
  const docsDir = path.join(ROOT, 'docs')
  const all = ['README.md', ...fs.readdirSync(docsDir).filter((f) => f.endsWith('.md')).map((f) => 'docs/' + f)]
  // GitHub 的锚点规则：小写 → 去掉除字母数字/中文/空格/连字符/下划线外的字符 → 每个空格各变一个连字符
  // 注意必须是 /\s/g 不能是 /\s+/g：标题「有备份 / 备份没了」去掉斜杠后是两个连续空格，
  // GitHub 会生成「有备份--备份没了」（双连字符）。用 \s+ 合并成一个连字符，检查器就会
  // 认可单连字符、而用户点了跳不过去——那样检查器就成了「把错的判成对的」。
  const ghSlug = (s) =>
    s.trim().toLowerCase().replace(/[^\w\u4e00-\u9fa5 \-]/g, '').replace(/\s/g, '-')
  const table = {}
  for (const f of all) {
    const set = new Set()
    for (const m of read(f).matchAll(/^#{1,6} (.+)$/gm)) set.add(ghSlug(m[1]))
    table[f] = set
  }
  let bad8 = 0
  for (const f of all) {
    for (const m of read(f).matchAll(/\]\(([^)\s#]*\.md)?#([^)\s]+)\)/g)) {
      const target = m[1] ? path.normalize(path.join(path.dirname(f), m[1])) : f
      const want = decodeURIComponent(m[2]).toLowerCase()
      const set = table[target]
      if (!set) { fail(f + ' 里的链接指向不存在的文件 ' + target); bad8++; continue }
      if (!set.has(want)) { fail(f + ' 里的锚点 ' + target + '#' + m[2] + ' 找不到对应标题'); bad8++ }
    }
  }
  if (bad8 === 0) pass('跨文件锚点全部有效（' + all.length + ' 份文档）')
}

console.log('\n【9】引擎版本 / 补丁数字 / 行数 / 路径')
{
  // 以前这些全靠人记：加引擎版本忘改表、加补丁忘改「N 条」、改代码忘改行数、
  // 路径写错。全部从实际文件算出来对账；文档里匹配不到也算失败——
  // 说明措辞变了、这条校验已经失效，不能悄悄通过。
  let gbad = 0
  const bad9 = (msg) => { gbad += 1; fail(msg) }

  // 1) 引擎适配清单 ↔ README / docs/patches.md 的适配表、示例、范围句
  const engines = SUPPORTED_ENGINES.slice().sort()
  const newest = engines[engines.length - 1]
  const readme = read('README.md')
  const pdoc = read('docs/patches.md')
  const tableEngines = (md) => [...md.matchAll(/^\| \*\*\x60([^\x60]+)\x60\*\* \| \*\*✅ 已适配\*\* \|/gm)].map((m) => m[1]).sort()
  for (const [name, md] of [['README.md', readme], ['docs/patches.md', pdoc]]) {
    const got = tableEngines(md)
    if (got.join(',') !== engines.join(',')) {
      bad9(name + ' 的适配表与 SUPPORTED_ENGINES 不一致：[' + got.join(', ') + '] vs [' + engines.join(', ') + ']')
    }
  }
  {
    const m = pdoc.match(/export const SUPPORTED_ENGINES = \[([^\]]+)\]/)
    if (!m) bad9('docs/patches.md 里找不到 SUPPORTED_ENGINES 示例')
    else {
      const got = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort()
      if (got.join(',') !== engines.join(',')) bad9('docs/patches.md 的 SUPPORTED_ENGINES 示例与代码不一致：[' + got.join(', ') + ']')
    }
  }
  {
    const m = readme.match(/引擎版本支持 [0-9][\w.-]+ 到 ([0-9][\w.-]+)/)
    if (!m) bad9('README 里找不到「引擎版本支持 … 到 …」')
    else if (m[1] !== newest) bad9('README 的版本范围只写到 ' + m[1] + '，清单里最新是 ' + newest)
  }

  // 2) 补丁条数 / 最大编号 / 空号 ↔ 文档里的 N 条
  const N = patches.length
  const maxId = Math.max(...patches.map((p) => p.id))
  const ids = new Set(patches.map((p) => p.id))
  const gaps = []
  for (let i = 1; i <= maxId; i += 1) if (!ids.has(i)) gaps.push(i)
  const structDoc = read('docs/structure.md')
  const countChecks = [
    ['README.md', readme, /共 (\d+) 条，逐条见/g],
    ['README.md', readme, /不是全部 (\d+) 条/g],
    ['docs/patches.md', pdoc, /## (\d+) 条补丁的命中情况/g],
    ['docs/patches.md', pdoc, /(\d+) 条里，手机上有目标/g],
    ['docs/patches.md', pdoc, /一句话总结\*\*：(\d+) 条里/g],
    ['docs/patches.md', pdoc, /(\d+) 条覆盖提示词/g],
    ['docs/patches.md', pdoc, /完整 (\d+) 条见/g],
    ['docs/structure.md', structDoc, /patches\.json（(\d+) 条）/g],
    ['docs/structure.md', structDoc, /补丁怎么打\/怎么还原、(\d+) 条命中情况/g],
    ['docs/tools.md', read('docs/tools.md'), /不是全部 (\d+) 条/g],
  ]
  for (const [name, text, re] of countChecks) {
    const found = [...text.matchAll(re)]
    if (found.length === 0) { bad9(name + ' 里找不到「' + re.source + '」这种写法，数字校验失效'); continue }
    for (const m of found) {
      if (Number(m[1]) !== N) bad9(name + ' 写「' + m[0].trim() + '」，实际补丁表有 ' + N + ' 条')
    }
  }
  {
    const m = pdoc.match(/^(\d+) 条，历史编号最大到 (\d+)，中间空了 (\d+) 个（([^）]+)）/m)
    if (!m) bad9('docs/patches.md 里找不到「N 条，历史编号最大到 M，中间空了 K 个」')
    else {
      if (Number(m[1]) !== N) bad9('docs/patches.md 补丁编号段写 ' + m[1] + ' 条，实际 ' + N)
      if (Number(m[2]) !== maxId) bad9('docs/patches.md 写最大编号 ' + m[2] + '，实际 ' + maxId)
      const listed = [...m[4].matchAll(/#(\d+)/g)].map((x) => Number(x[1]))
      if (Number(m[3]) !== gaps.length || listed.join(',') !== gaps.join(',')) {
        bad9('docs/patches.md 空号写 ' + m[3] + ' 个（' + listed.join(',') + '），实际 ' + gaps.length + ' 个（' + gaps.join(',') + '）')
      }
    }
  }

  // 3) 行数 ↔ README 规模行；单测个数 ↔ docs/structure.md
  const newlines = (p) => (read(p).match(/\n/g) || []).length
  const libFiles = fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.js')).map((f) => 'lib/' + f)
  const pmjs = [
    ...fs.readdirSync(path.join(ROOT, 'patches')).filter((f) => f.endsWith('.mjs')).map((f) => 'patches/' + f),
    ...fs.readdirSync(path.join(ROOT, 'patches', 'lib')).filter((f) => f.endsWith('.mjs')).map((f) => 'patches/lib/' + f),
  ]
  const libLines = libFiles.reduce((n, f) => n + newlines(f), 0)
  const libPatchLines = libLines + pmjs.reduce((n, f) => n + newlines(f), 0)
  {
    const m = readme.match(/lib 目录 ([\d,]+) 行、lib\+patches ([\d,]+) 行/)
    if (!m) bad9('README 规模行里找不到「lib 目录 X 行、lib+patches Y 行」')
    else {
      if (Number(m[1].replace(/,/g, '')) !== libLines) bad9('README 写 lib 目录 ' + m[1] + ' 行，实际 ' + libLines + ' 行（lib/*.js 换行数）')
      if (Number(m[2].replace(/,/g, '')) !== libPatchLines) bad9('README 写 lib+patches ' + m[2] + ' 行，实际 ' + libPatchLines + ' 行')
    }
  }
  {
    const actualTests = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.js')).length
    const m = structDoc.match(/单元测试 (\d+) 个/)
    if (!m) bad9('docs/structure.md 里找不到「单元测试 N 个」')
    else if (Number(m[1]) !== actualTests) bad9('docs/structure.md 写单元测试 ' + m[1] + ' 个，实际 ' + actualTests + ' 个')
  }

  // 4) docs/structure.md 里写的 patches/lib/ 路径要真实存在
  for (const name of ['core.mjs', 'settle-steps.mjs', 'replace-repo.sh', 'update-archive.sh']) {
    if (!structDoc.includes('lib/' + name)) bad9('docs/structure.md 里没写 lib/' + name)
    if (!fs.existsSync(path.join(ROOT, 'patches', 'lib', name))) bad9('patches/lib/' + name + ' 不存在')
  }
  if (!fs.existsSync(path.join(ROOT, 'patches', 'native-sync.mjs'))) bad9('patches/native-sync.mjs 不存在')

  if (gbad === 0) pass('引擎版本 / 补丁数字 / 行数 / 路径 一致（补丁 ' + N + ' 条、最大编号 ' + maxId + '、空号 ' + gaps.length + ' 个）')
}

console.log('\n' + (bad === 0 ? '一致：' + ok + ' 组检查通过' : '不一致：' + bad + ' 处，通过 ' + ok + ' 组'))
process.exitCode = bad === 0 ? 0 : 1
