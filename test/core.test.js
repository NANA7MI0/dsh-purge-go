import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { apply, restore, sha256, verifyFile, probe, targetsOf, candidatesFor, relOf, marked, loadPatches, SUPPORTED_ENGINES } from '../patches/lib/core.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** 造一个假引擎：两个包，一个 .js 一个 .yml，内容都带可替换的标记串。 */
function fakeEngine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-core-'))
  const a = path.join(root, 'dsh-alpha', 'lib')
  const b = path.join(root, 'dsh-beta')
  fs.mkdirSync(a, { recursive: true })
  fs.mkdirSync(b, { recursive: true })
  fs.writeFileSync(path.join(a, 'index.js'), 'export const x = "OLD_JS_TOKEN"\n')
  fs.writeFileSync(path.join(b, 'cordis.patch.yml'), '- id: demo\n  config:\n    mode: OLD_YML_TOKEN\n')
  return root
}

const PATCHES = [
  { id: 901, name: 'JS_PATCH', file: 'alpha', rel: ['lib', 'index.js'], replacements: [{ pattern: 'OLD_JS_TOKEN', replace: 'NEW_JS_TOKEN' }], markers: ['NEW_JS_TOKEN'] },
  { id: 902, name: 'YML_PATCH', file: 'beta', rel: 'cordis.patch.yml', replacements: [{ pattern: 'OLD_YML_TOKEN', replace: 'NEW_YML_TOKEN' }], markers: ['NEW_YML_TOKEN'] },
]

test('sha256 对同一文件稳定，对改动敏感', () => {
  const f = path.join(os.tmpdir(), 'sha-' + Date.now() + '.txt')
  fs.writeFileSync(f, 'hello')
  const h1 = sha256(f)
  assert.equal(h1, sha256(f))
  fs.writeFileSync(f, 'hello!')
  assert.notEqual(h1, sha256(f))
  fs.rmSync(f)
})

test('verifyFile 放行合法 JSON，拦住坏 JSON', () => {
  const ok = path.join(os.tmpdir(), 'v-' + Date.now() + '.json')
  fs.writeFileSync(ok, '{"a":1}')
  assert.equal(verifyFile(ok), null)
  fs.writeFileSync(ok, '{"a":')
  assert.match(verifyFile(ok) || '', /JSON/)
  fs.rmSync(ok)
})

test('verifyFile 放行合法 YAML（含 !!js 自定义标签）', () => {
  const f = path.join(os.tmpdir(), 'v-' + Date.now() + '.yml')
  fs.writeFileSync(f, '- id: a\n  config:\n    root: !!js dshHomePath(\'x\')\n')
  const err = verifyFile(f)
  // 有 yaml 包时应该通过；没有时退化为 null（不校验）
  assert.ok(err === null, '合法 YAML 不应报错，实际：' + err)
  fs.rmSync(f)
})

test('verifyFile 拦住写坏的 YAML', () => {
  const f = path.join(os.tmpdir(), 'v-' + Date.now() + '.yml')
  // 缩进错乱 + 未闭合引号
  fs.writeFileSync(f, '- id: a\n   bad: "unclosed\n  - - -\n')
  const err = verifyFile(f)
  // 装不到 yaml 时返回 null，这条就跳过（不算失败）
  if (err !== null) assert.match(err, /YAML/)
  fs.rmSync(f)
})

test('apply 打完两个文件，manifest 记录了 root 与哈希', () => {
  const root = fakeEngine()
  const backupDir = path.join(root, '__bk')
  const report = apply(root, { backupDir, patches: PATCHES })
  assert.equal(report.rolledBack, false)
  assert.equal(report.applied, 2)
  assert.equal(report.errors.length, 0)

  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.root, root)
  assert.equal(manifest.files.length, 2)
  for (const f of manifest.files) {
    assert.ok(f.sha256 && f.sha256.length === 64, 'sha256 应有值')
    assert.ok(f.size > 0)
  }
  // 文件确实被改了
  assert.match(fs.readFileSync(path.join(root, 'dsh-alpha/lib/index.js'), 'utf8'), /NEW_JS_TOKEN/)
  assert.match(fs.readFileSync(path.join(root, 'dsh-beta/cordis.patch.yml'), 'utf8'), /NEW_YML_TOKEN/)
})

test('apply 校验失败时全部回滚，applied 归零', () => {
  const root = fakeEngine()
  const backupDir = path.join(root, '__bk2')
  // 故意让 YAML 的替换结果变成非法 YAML
  const bad = [
    PATCHES[0],
    { id: 903, name: 'BAD_YML', file: 'beta', rel: 'cordis.patch.yml', replacements: [{ pattern: 'OLD_YML_TOKEN', replace: '"unclosed' }], markers: ['"unclosed'] },
  ]
  const report = apply(root, { backupDir, patches: bad })
  assert.equal(report.rolledBack, true, '应标记为已回滚')
  assert.equal(report.applied, 0, '回滚后成功数必须归零')
  assert.ok(report.errors.length > 0, '必须有错误记录')
  assert.equal(report.failed, 1)
  // 两个文件都应回到原样——包括先改成功的那个 .js
  assert.match(fs.readFileSync(path.join(root, 'dsh-alpha/lib/index.js'), 'utf8'), /OLD_JS_TOKEN/, '.js 应被回滚')
  assert.match(fs.readFileSync(path.join(root, 'dsh-beta/cordis.patch.yml'), 'utf8'), /OLD_YML_TOKEN/, '.yml 应被回滚')
})

test('restore 按 manifest 还原，缺文件时记错而不是静默跳过', () => {
  const root = fakeEngine()
  const backupDir = path.join(root, '__bk3')
  apply(root, { backupDir, patches: PATCHES })
  // 删掉备份里的一个文件，模拟备份不完整
  fs.rmSync(path.join(backupDir, 'files/dsh-beta/cordis.patch.yml'))
  const report = restore(backupDir, { root })
  assert.ok(report.errors.length > 0, '缺文件必须记错')
  assert.equal(report.restored, 1, '只有完好的那个能还原')
  // .js 应该被还原
  assert.match(fs.readFileSync(path.join(root, 'dsh-alpha/lib/index.js'), 'utf8'), /OLD_JS_TOKEN/)
})

test('restore 在 restored=0 时不能算成功（调用方据此判 ok）', () => {
  const root = fakeEngine()
  const backupDir = path.join(root, '__bk4')
  fs.mkdirSync(path.join(backupDir, 'files'), { recursive: true })
  // 空备份：manifest 说 0 个文件
  fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify({ root, at: new Date().toISOString(), files: [] }))
  const report = restore(backupDir, { root })
  assert.equal(report.restored, 0)
})

test('restore 报出 root 不一致', () => {
  const root = fakeEngine()
  const backupDir = path.join(root, '__bk5')
  apply(root, { backupDir, patches: PATCHES })
  const other = fakeEngine()
  const report = restore(backupDir, { root: other })
  assert.equal(report.rootMismatch, true, '备份的 root 与目标不同时必须报')
})

test('probe 对「打了一部分」判 partial，不判 applied', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-partial-'))
  fs.mkdirSync(path.join(root, 'dsh-gamma', 'lib'), { recursive: true })
  fs.writeFileSync(path.join(root, 'dsh-gamma/lib/index.js'), 'A_OLD B_NEW\n')
  const patches = [{
    id: 910, name: 'PARTIAL', file: 'gamma', rel: ['lib', 'index.js'],
    replacements: [{ pattern: 'A_OLD', replace: 'A_NEW' }, { pattern: 'B_OLD', replace: 'B_NEW' }],
    markers: ['B_NEW'],
  }]
  const rows = probe(root, patches)
  assert.equal(rows[0].status, 'partial', '只替换了一半必须判 partial')
  assert.equal(rows[0].hits, 1)
  assert.equal(rows[0].total, 2)
})

test('probe 对「pattern 全不在且无 marker」判 miss，不判 applied', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-miss-'))
  fs.mkdirSync(path.join(root, 'dsh-delta', 'lib'), { recursive: true })
  fs.writeFileSync(path.join(root, 'dsh-delta/lib/index.js'), 'nothing here\n')
  const patches = [{
    id: 911, name: 'MISS', file: 'delta', rel: ['lib', 'index.js'],
    replacements: [{ pattern: 'NEVER_THERE', replace: 'X' }],
    markers: ['NEVER_THERE_MARKER'],
  }]
  const rows = probe(root, patches)
  assert.equal(rows[0].status, 'miss', '没有 marker 不能算 applied')
})

test('写失败时 applied 归零并回滚已改文件', () => {
  const root = fakeEngine()
  const backupDir = path.join(root, '__bkw')
  // 把第二个目标文件设成只读，让写入抛错
  const target = path.join(root, 'dsh-beta/cordis.patch.yml')
  fs.chmodSync(target, 0o444)
  const report = apply(root, { backupDir, patches: PATCHES })
  fs.chmodSync(target, 0o644)
  // 以 root 身份运行时 chmod 拦不住，这种情况跳过断言（环境相关）
  if (report.failed > 0) {
    assert.equal(report.applied, 0, '回滚后成功数必须归零')
    assert.equal(report.rolledBack, true)
    assert.match(fs.readFileSync(path.join(root, 'dsh-alpha/lib/index.js'), 'utf8'), /OLD_JS_TOKEN/, '.js 应被回滚')
  }
})

test('备份阶段失败时干净中止，不留下改过的文件', () => {
  const root = fakeEngine()
  // 把 backupDir 指向一个「父路径是文件」的位置，mkdir 必然失败
  const blocker = path.join(root, 'blocker')
  fs.writeFileSync(blocker, 'not a directory')
  const backupDir = path.join(blocker, 'sub')
  let threw = null
  try {
    apply(root, { backupDir, patches: PATCHES })
  } catch (error) {
    threw = error
  }
  // 备份建不起来时，什么都没改——引擎保持原样
  assert.ok(threw, '备份失败应当抛错，不能假装成功')
  assert.match(fs.readFileSync(path.join(root, 'dsh-alpha/lib/index.js'), 'utf8'), /OLD_JS_TOKEN/, '文件不应被改')
})

test('restore 的 root 不一致只是警告，不把 ok 判成失败', () => {
  const root = fakeEngine()
  const backupDir = path.join(root, '__bkm')
  apply(root, { backupDir, patches: PATCHES })
  const other = fakeEngine()
  const report = restore(backupDir, { root: other })
  assert.equal(report.rootMismatch, true)
  // 警告不该进 errors —— 否则还原成功也会被判失败
  assert.equal(report.warnings.length > 0, true, '应有警告')
  assert.equal(report.errors.length, 0, 'root 不一致不该算 error')
  assert.ok(report.restored > 0, '文件仍应被还原')
})


test('apply：文件里已有 marker 也要把剩余未打的 pattern 补上（partial 不能永远修不好）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-partial-'))
  const dir = path.join(root, 'dsh-gamma', 'lib')
  fs.mkdirSync(dir, { recursive: true })
  // 同一文件里两处 pattern：第一处已经打过了（replacement 在里面），第二处还是原文
  const file = path.join(dir, 'index.js')
  fs.writeFileSync(
    file,
    ['// [dsh-purge] 已改过的一处', 'export const a = "NEW_A"', 'export const b = "OLD_B"', ''].join('\n'),
  )

  const patches = [
    {
      id: 900,
      name: 'PARTIAL_CASE',
      file: ['gamma'],
      markers: ['[dsh-purge] 已改过的一处'],
      replacements: [
        { pattern: 'export const a = "OLD_A"', replace: 'export const a = "NEW_A"' },
        { pattern: 'export const b = "OLD_B"', replace: 'export const b = "NEW_B"' },
      ],
    },
  ]

  const res = apply(root, { patches, backupDir: path.join(root, 'bk') })
  const text = fs.readFileSync(file, 'utf8')

  assert.equal(res.applied, 1, '应当有一个文件被改写')
  assert.ok(text.includes('NEW_B'), '第二处必须真的打上——旧逻辑会因为 marker 把它整片跳过')
  assert.ok(text.includes('NEW_A'), '第一处保持已改好的样子')
  assert.ok(!text.includes('OLD_B'), '原文不该残留')
})


// ── targets：一条补丁改同包内多个文件 ──────────────────────────────────

test('targetsOf 有 targets 时完全取代 file/rel（不合并）', () => {
  const p = {
    id: 920, name: 'TGT', file: ['pkg-a'], rel: ['lib', 'index.js'],
    targets: [{ pkg: 'pkg-b', rel: ['presets', 'x.yml'] }],
  }
  const out = targetsOf(p, ['pkg-a', 'pkg-b'])
  assert.equal(out.length, 1, 'targets 存在时不能把 file 也加进来')
  assert.equal(out[0].pkg, 'pkg-b')
  assert.deepEqual(out[0].rel, ['presets', 'x.yml'])
})

test('targetsOf 的 when 支持数组：同一套位置给多个引擎版本共用', () => {
  const p = {
    id: 924, name: 'WHEN-ARR',
    targets: [{ pkg: 'pkg-a', rel: ['lib', 'index.js'], when: ['0.3.0-rc.1', '0.3.0-rc.2'] }],
  }
  assert.equal(targetsOf(p, ['pkg-a'], '0.3.0-rc.1').length, 1, '数组里的 rc.1 要匹配')
  assert.equal(targetsOf(p, ['pkg-a'], '0.3.0-rc.2').length, 1, '数组里的 rc.2 要匹配')
  assert.equal(targetsOf(p, ['pkg-a'], '0.3.0-rc.3').length, 0, '不在数组里的版本要跳过')
  // 字符串写法照旧（0.2 那些 when 不能因此坏掉）
  const q = { id: 925, name: 'WHEN-STR', targets: [{ pkg: 'pkg-a', rel: ['lib', 'index.js'], when: '0.2.2-rc.1' }] }
  assert.equal(targetsOf(q, ['pkg-a'], '0.2.2-rc.1').length, 1, '字符串 when 照旧匹配')
  assert.equal(targetsOf(q, ['pkg-a'], '0.3.0-rc.2').length, 0, '字符串 when 不匹配时要跳过')
})

test('targetsOf：fallback:false 时版本不匹配不许回退 file（跨版本泄漏）', () => {
  // 真实场景 #95：#55 的 file 是 agent-loop，rc2 的新写法在 0.2 的 agent-loop 里也存在。
  // 若允许回退，0.2 用户重打时会被改成 rc2 的语义（跨版本回归）。
  const p = {
    id: 926, name: 'NO-FALLBACK', file: ['agent-loop'], fallback: false,
    targets: [{ pkg: 'dsh-agent-loop', rel: ['lib', 'index.js'], when: ['0.3.0-rc.2'] }],
  }
  assert.equal(targetsOf(p, ['dsh-agent-loop'], '0.3.0-rc.2').length, 1, '命中的版本要出目标')
  assert.deepEqual(targetsOf(p, ['dsh-agent-loop'], '0.2.2-rc.1'), [], '不命中的版本不许回退到 file')
  // 没写 fallback:false 的照旧回退（0.2 的补丁全靠这条）
  const q = {
    id: 927, name: 'FALLBACK', file: ['agent-loop'],
    targets: [{ pkg: 'dsh-agent-loop', rel: ['lib', 'index.js'], when: ['0.3.0-rc.2'] }],
  }
  assert.equal(targetsOf(q, ['dsh-agent-loop'], '0.2.2-rc.1').length, 1, '默认行为仍是回退 file')
})

test('targetsOf 没有 targets 时与旧 candidatesFor+relOf 逐字等价', () => {
  // 刻意用非默认 rel：如果实现偷懒只取 relOf 的默认值，这条会红。
  // 期望值写死字面量，不拿被测函数自己算——那样是同义反复，改坏了也照样绿。
  const p = { id: 921, name: 'OLD', file: 'alpha', rel: ['lib', 'deep.js'] }
  const out = targetsOf(p, ['dsh-alpha', 'dsh-beta'])
  assert.deepEqual(out, [{ pkg: 'dsh-alpha', rel: ['lib', 'deep.js'] }],
    '老路径必须是「候选包 × rel」，且 rel 不能退化成默认的 lib/index.js')

  // 候选包有多个时必须全出，不能只取第一个——这是 targets 之前就有的能力，
  // 别因为加了新写法就把它丢了。
  // 用 ALIAS 里的真实同义名：conversation-client 会同时映射到三个包名，
  // 三个都装了就该三个都列（普通包名精确命中后不再模糊匹配，构造不出多候选）。
  const multi = { id: 923, name: 'MULTI', file: 'conversation-client', rel: ['lib', 'client.js'] }
  const out2 = targetsOf(multi, ['dsh-conversation-client', 'dsh-client-ui-conversation', 'dsh-client-ui-chat', 'unrelated'])
  assert.deepEqual(out2.map((t) => t.pkg).sort(),
    ['dsh-client-ui-chat', 'dsh-client-ui-conversation', 'dsh-conversation-client'],
    '三个同义包名都要列出，unrelated 不该入选')
})

test('probe 按 targets 扫多个文件，全打上才算 applied', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-tgt-'))
  const dir = path.join(root, 'dsh-web-app', 'presets')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'a.yml'), 'prefix: OLD_A\n')
  fs.writeFileSync(path.join(dir, 'b.yml'), 'prefix: OLD_B\n')
  const patches = [{
    id: 922, name: 'MULTI',
    targets: [
      { pkg: 'dsh-web-app', rel: ['presets', 'a.yml'] },
      { pkg: 'dsh-web-app', rel: ['presets', 'b.yml'] },
    ],
    // 替换结果必须是合法 YAML，否则 apply 会因 YAML 校验失败而整体回滚
    replacements: [
      { pattern: 'prefix: OLD_A', replace: 'prefix: ""\n# MARK_A' },
      { pattern: 'prefix: OLD_B', replace: 'prefix: ""\n# MARK_A' },
    ],
    markers: ['MARK_A'],
  }]
  const before = probe(root, patches)
  // 一条补丁的多个 pattern 会分头应用到各自的 target 文件：每个文件都能打上自己那句，
  // 打完就全好。所以初始状态是 hit（可打、未打），不是 partial。
  // 口径变更说明：probe 现在只统计「本机源码里存在的写法」，不存在的写法不算没打全。
  assert.equal(before[0].status, 'hit', '每个文件都能打自己那句，判 hit')
  assert.equal(before[0].files.length, 2, '两个文件都要扫到')
  apply(root, { backupDir: path.join(root, 'bk'), patches })
  const after = probe(root, patches)
  assert.equal(after[0].status, 'applied', '两个文件都打上才算 applied')
  assert.match(fs.readFileSync(path.join(dir, 'a.yml'), 'utf8'), /MARK_A/)
  assert.match(fs.readFileSync(path.join(dir, 'b.yml'), 'utf8'), /MARK_A/)
})

// ── forbid 不是 marker ────────────────────────────────────────────────

test('forbid 里的原始文案不能当成「已打过」的标记', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-forbid-'))
  fs.mkdirSync(path.join(root, 'dsh-eps', 'lib'), { recursive: true })
  // 文件里还留着原始文案（forbid 命中），pattern 也在 —— 应该是 hit（待打）
  fs.writeFileSync(path.join(root, 'dsh-eps/lib/index.js'), 'const s = "ORIGINAL_TEXT"\n')
  const patches = [{
    id: 930, name: 'FORBID', file: 'eps', rel: ['lib', 'index.js'],
    replacements: [{ pattern: 'ORIGINAL_TEXT', replace: 'PATCHED_TEXT' }],
    markers: ['[dsh-purge] eps marker'],
    forbid: ['ORIGINAL_TEXT'],
  }]
  const rows = probe(root, patches)
  assert.equal(rows[0].status, 'hit',
    'forbid 命中只说明还是原始状态，不能据此判 applied/drifted')
  assert.equal(marked(patches[0], 'const s = "ORIGINAL_TEXT"'), false,
    'marked() 不该读 forbid')
})

test('真打过之后带着 marker，才判 applied', () => {
  // 这个用例要给「把 forbid 塞回 marked()」的旧写法留杀伤力：
  // 文件里同时有 marker 和 forbid 的原文案时，两种实现都返回 true，测不出来。
  // 所以这里构造「marker 在、forbid 的原串已被替换掉」——
  // 旧实现因为 forbid 不在而不认，新实现只认 marker，结论相反。
  const p = {
    id: 931, name: 'FORBID2', file: 'eps', rel: ['lib', 'index.js'],
    replacements: [{ pattern: 'ORIGINAL_TEXT', replace: 'PATCHED_TEXT' }],
    markers: ['[dsh-purge] eps marker'],
    forbid: ['ORIGINAL_TEXT'],
  }
  const patched = 'const s = "PATCHED_TEXT" // [dsh-purge] eps marker\n'
  assert.equal(marked(p, patched), true, 'marker 命中就算打过（forbid 原串不在也不影响）')

  // 反向：marker 不在、forbid 原串在 → 绝不能算打过
  const pristine = 'const s = "ORIGINAL_TEXT"\n'
  assert.equal(marked(p, pristine), false, '只有 forbid 命中时不能算打过')
})


// ── targets 里不存在的包要被跳过，不能算成 no_file ──────────────────────

test('targetsOf 遇到包里不存在的项：收进来但打 absent 标记', () => {
  // 以前这里是「直接跳过」。跳过有个盲区：目标包被整个删掉时，probe 完全看不见，
  // 一条本该 no_file 的补丁仍判 applied，「已全部打上」的短路就让删掉的文件永远修不回来
  // （实测：删掉 dsh-acp-app 整个包，probe 仍报 60 applied，而手动 restore 能补回来）。
  // 所以改成「收进来 + absent 标记」，由 probe 决定是判 no_pkg 还是算「缺目标」。
  const p = {
    id: 924, name: 'GONE',
    targets: [
      { pkg: 'dsh-exists', rel: ['lib', 'a.js'] },
      { pkg: 'dsh-missing', rel: ['lib', 'b.js'] },
    ],
  }
  const out = targetsOf(p, ['dsh-exists'])
  assert.equal(out.length, 2, '两项都要在，缺的那项带标记')
  assert.deepEqual(out[0], { pkg: 'dsh-exists', rel: ['lib', 'a.js'] })
  assert.equal(out[1].pkg, 'dsh-missing')
  assert.equal(out[1].absent, true, '不存在的包要标 absent，否则 probe 看不见它')
})

test('probe 对「targets 里有包没装」判 no_pkg，不判 no_file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-gone-'))
  fs.mkdirSync(path.join(root, 'dsh-here', 'lib'), { recursive: true })
  fs.writeFileSync(path.join(root, 'dsh-here/lib/index.js'), 'OLD' + String.fromCharCode(10))
  const patches = [{
    id: 925, name: 'MIXED',
    targets: [
      { pkg: 'dsh-here', rel: ['lib', 'index.js'] },
      { pkg: 'dsh-absent', rel: ['lib', 'index.js'] },
    ],
    replacements: [{ pattern: 'OLD', replace: 'NEW' }],
    markers: ['NEW'],
  }]
  const rows = probe(root, patches)
  // 剩下的那个包有文件，所以不是 no_file；状态取决于文件内容
  assert.notEqual(rows[0].status, 'no_file', '跳过的包不该让整条变成 no_file')
  assert.equal(rows[0].files.length, 1, '只扫到真实存在的那个文件')
})

// ── 真实补丁表的跨版本规则（2026-12-17 加：锁住「rc2 新写法漏到 0.2」和「when 漏版本」） ──
test('真实补丁表：when 数组 / skipOn / 0.2 不误伤 / rc1 与 rc2 目标差异受控', () => {
  const table = loadPatches(path.join(HERE, '..', 'patches', 'patches.json'))
  assert.ok(Array.isArray(table) && table.length > 50, '读到补丁表')
  const engines = SUPPORTED_ENGINES.slice()
  const v03 = engines.filter((v) => v.startsWith('0.3.'))
  // 假包列表：把补丁表里出现过的包名都算「装着」，这样 targetsOf 不会被「包不存在」影响
  const pkgs = [...new Set(table.flatMap((p) => {
    const list = []
    for (const t of p.targets || []) if (t && t.pkg) list.push(t.pkg)
    for (const f of Array.isArray(p.file) ? p.file : [p.file]) {
      if (!f) continue
      const base = String(f).replace(/_/g, '-')
      list.push(base, 'dsh-' + base)
    }
    return list
  }))]

  // 1) when 必须是数组、非空、元素都在适配清单里；skipOn 同理
  for (const p of table) {
    for (const t of p.targets || []) {
      if (t.when === undefined) continue
      assert.ok(Array.isArray(t.when), '#' + p.id + ' 的 when 要写数组')
      assert.ok(t.when.length > 0, '#' + p.id + ' 的 when 不能空')
      for (const v of t.when) assert.ok(engines.includes(v), '#' + p.id + ' 的 when 含未适配版本 ' + v)
    }
    for (const v of p.skipOn || []) assert.ok(engines.includes(v), '#' + p.id + ' 的 skipOn 含未适配版本 ' + v)
  }

  // 2) 含 0.3.x 的 when：要么覆盖全部 0.3.x，要么 fallback:false（新写法拆分）或 skipOn 覆盖缺的版本
  for (const p of table) {
    for (const t of p.targets || []) {
      if (!Array.isArray(t.when)) continue
      if (!t.when.some((v) => v.startsWith('0.3.'))) continue
      for (const v of v03.filter((x) => !t.when.includes(x))) {
        const excused = p.fallback === false || (p.skipOn || []).includes(v)
        assert.ok(excused, '#' + p.id + ' 的 target when 漏了 ' + v + '，既没 fallback:false 也没 skipOn')
      }
    }
  }

  // 2b) 含 0.4.x 的 when：同样要覆盖全部 0.4.x（0.4.0-rc.1 与 0.4.0-rc.2 锚点一致，漏一个就有一版掉回 fallback）
  const v04 = engines.filter((v) => v.startsWith('0.4.'))
  for (const p of table) {
    for (const t of p.targets || []) {
      if (!Array.isArray(t.when)) continue
      if (!t.when.some((v) => v.startsWith('0.4.'))) continue
      for (const v of v04.filter((x) => !t.when.includes(x))) {
        const excused = p.fallback === false || (p.skipOn || []).includes(v)
        assert.ok(excused, '#' + p.id + ' 的 target when 漏了 ' + v + '，既没 fallback:false 也没 skipOn')
      }
    }
  }

  // 3) 标了 fallback:false、又没有 0.2 显式目标的补丁，在 0.2 上不许落任何目标
  for (const p of table) {
    if (!Array.isArray(p.targets) || p.fallback !== false) continue
    const has02 = (p.targets || []).some((t) => Array.isArray(t.when) && t.when.some((v) => v.startsWith('0.2.')))
    if (has02) continue
    assert.deepEqual(targetsOf(p, pkgs, '0.2.2-rc.1'), [], '#' + p.id + ' 标了 fallback:false，0.2 上却还有目标')
  }

  // 4) rc1 与 rc2 的目标集合不同时，要么在白名单（新写法拆分），要么 skipOn 覆盖差异版本
  const ALLOW_RC_SPLIT = new Set([55, 95])
  const keyOf = (ts) => ts.map((t) => t.pkg + '/' + t.rel.join('/')).sort().join(',')
  for (const p of table) {
    if (!Array.isArray(p.targets)) continue
    const a = keyOf(targetsOf(p, pkgs, '0.3.0-rc.1'))
    const b = keyOf(targetsOf(p, pkgs, '0.3.0-rc.2'))
    if (a === b) continue
    if (ALLOW_RC_SPLIT.has(p.id)) continue
    assert.ok((p.skipOn || []).includes('0.3.0-rc.2') || (p.skipOn || []).includes('0.3.0-rc.1'),
      '#' + p.id + ' 在 rc1/rc2 目标不同（' + a + ' vs ' + b + '）：补 when、加 skipOn，或进白名单')
  }

  // 5) 两个具体回归：#55 只管 rc1 / 0.2，#95 只管 rc2
  const byId = new Map(table.map((p) => [p.id, p]))
  assert.deepEqual(targetsOf(byId.get(95), pkgs, '0.2.2-rc.1'), [], '#95 不许落 0.2')
  assert.deepEqual(targetsOf(byId.get(95), pkgs, '0.3.0-rc.1'), [], '#95 只管 rc2')
  assert.ok(targetsOf(byId.get(95), pkgs, '0.3.0-rc.2').length > 0, '#95 要在 rc2 命中')
  assert.deepEqual(targetsOf(byId.get(55), pkgs, '0.3.0-rc.2'), [], '#55 在 rc2 跳过')
  assert.ok(targetsOf(byId.get(55), pkgs, '0.2.2-rc.1').length > 0, '#55 在 0.2 有显式目标')
})

test('0.4.0-rc.1 / 0.4.0-rc.2：新目标包与 skipOn 生效', () => {
  const table = loadPatches(path.join(HERE, '..', 'patches', 'patches.json'))
  const byId = new Map(table.map((p) => [p.id, p]))
  const pkgs = [...new Set(table.flatMap((p) => [
    ...((p.targets || []).map((t) => t.pkg).filter(Boolean)),
    ...(Array.isArray(p.file) ? p.file : [p.file]).filter(Boolean).flatMap((f) => [f, 'dsh-' + String(f).replace(/_/g, '-')]),
  ]))]
  for (const ver of ['0.4.0-rc.1', '0.4.0-rc.2']) {
    for (const id of [13, 14, 35]) {
      assert.ok(targetsOf(byId.get(id), pkgs, ver).some((t) => t.pkg === 'dsh-sandbox'), '#' + id + ' 应落到 dsh-sandbox（' + ver + '）')
    }
    const t60 = targetsOf(byId.get(60), pkgs, ver).map((t) => t.pkg + '/' + t.rel.join('/'))
    for (const want of ['dsh-tool-registry-ptc/lib/index.js', 'dsh-tools/lib/index.js', 'dsh-sandbox/lib/index.js', 'dsh-exec-host/lib/daemon.js']) {
      assert.ok(t60.includes(want), '#60 应覆盖 ' + want + '（' + ver + '）')
    }
    assert.ok(targetsOf(byId.get(62), pkgs, ver).some((t) => t.pkg === 'dsh-tools'), '#62 应覆盖 dsh-tools（' + ver + '）')
    assert.ok(byId.get(87).skipOn.includes(ver) && byId.get(88).skipOn.includes(ver), '#87/#88 要在 ' + ver + ' 跳过')
    assert.ok(targetsOf(byId.get(36), pkgs, ver).some((t) => t.pkg === 'dsh-sandbox'), '#36 应覆盖 dsh-sandbox（' + ver + '）')
    assert.ok(targetsOf(byId.get(96), pkgs, ver).some((t) => t.pkg === 'dsh-experimental-inspector'), '#96 应覆盖 dsh-experimental-inspector（' + ver + '）')
  }
  // 0.3 上 dsh-sandbox 包也存在，但它没有 0.4 的锚点；这些补丁在 0.3 上不能把 dsh-sandbox 算成目标
  for (const id of [13, 14, 34, 35]) {
    assert.ok(!targetsOf(byId.get(id), pkgs, '0.3.0-rc.2').some((t) => t.pkg === 'dsh-sandbox'), '#' + id + ' 在 0.3 不应落到 dsh-sandbox')
  }
  assert.ok(!targetsOf(byId.get(36), pkgs, '0.3.0-rc.2').some((t) => t.pkg === 'dsh-sandbox'), '#36 在 0.3 不应落到 dsh-sandbox')
})
