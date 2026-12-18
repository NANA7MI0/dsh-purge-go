// /purge 新子命令：status --json / prompt hash / snapshots / restore
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { runPurge } from '../lib/commands.js'
import { seedInject } from '../lib/prompt.js'
import { injectPath } from '../lib/home.js'
import { listPatchBackups, mirrorBackup, patchApply, patchRevert } from '../lib/ops.js'

// 隔离仓库根（listPatchBackups/snapshots 默认会扫 repo 根的 backup-*）
process.env.DSH_PURGE_REPO_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-cmd-repo-'))

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'purge-cmd-'))
}

test('status --json：可解析且补丁行字段齐', () => {
  const home = tempHome()
  const out = runPurge('status --json', { home, config: {} })
  const j = JSON.parse(out)
  assert.equal(typeof j.version, 'string')
  assert.ok(j.patches && Array.isArray(j.patches.rows))
  for (const k of ['total', 'applicable', 'applied', 'tally']) assert.ok(k in j.patches, k)
  if (j.patches.rows.length) {
    const row = j.patches.rows[0]
    for (const k of ['id', 'name', 'status', 'skipOn', 'targets']) assert.ok(k in row, k)
    assert.ok(Array.isArray(row.targets))
    // 被 skipOn 跳过的补丁也要在 rows 里（status: 'skip'，且 skipOn 非空）
    const skips = j.patches.rows.filter((r) => r.status === 'skip')
    if (skips.length) assert.ok(skips.every((r) => r.skipOn.length > 0))
  }
})

test('status 文本输出保持原样（不是 JSON）', () => {
  const home = tempHome()
  const t = runPurge('status', { home, config: {} })
  assert.ok(!t.trim().startsWith('{'))
  assert.ok(t.includes('破甲：'))
})

test('prompt hash：输出当前正文的 sha256', () => {
  const home = tempHome()
  seedInject(home)
  const want = createHash('sha256').update(fs.readFileSync(injectPath(home), 'utf8'), 'utf8').digest('hex')
  const out = runPurge('prompt hash', { home, config: {} })
  assert.ok(out.includes(want), out)
})

test('snapshots：列出快照；restore 对不存在的名字报错', () => {
  const home = tempHome()
  const out = runPurge('snapshots', { home, config: {} })
  assert.ok(out.startsWith('补丁快照') || out.includes('没有补丁快照'))
  assert.throws(() => runPurge('restore nope-nope', { home, config: {} }), /没有这个快照/)
})

test('mirrorBackup：复制到仓库根 backup-<名>-m，且只留最新一份', () => {
  const home = tempHome()
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-cmd-repo-'))
  const src = path.join(home, 'dsh-purge', 'patch-backup', 'abc123')
  fs.mkdirSync(path.join(src, 'files', 'dsh-base', 'lib'), { recursive: true })
  fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify({ at: '2026-12-19T00:00:00.000Z', engine: { version: '0.3.0-rc.2' }, files: [] }))
  fs.writeFileSync(path.join(src, 'files', 'dsh-base', 'lib', 'index.js'), 'x\n')
  mirrorBackup(src, repo)
  assert.ok(fs.existsSync(path.join(repo, 'backup-abc123-m', 'files', 'dsh-base', 'lib', 'index.js')))
  const src2 = path.join(home, 'dsh-purge', 'patch-backup', 'def456')
  fs.mkdirSync(src2, { recursive: true })
  fs.writeFileSync(path.join(src2, 'manifest.json'), '{}')
  mirrorBackup(src2, repo)
  const left = fs.readdirSync(repo).filter((n) => /^backup-.*-m$/.test(n))
  assert.deepEqual(left, ['backup-def456-m'])
})

test('patchApply：有活动锁时返回 busy，不再同时改引擎', () => {
  const home = tempHome()
  const dir = path.join(home, 'dsh-purge')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'patch.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), token: 'x' }))
  const r = patchApply(home, { root: '/tmp/purge-nonexistent' })
  assert.equal(r.ok, false)
  assert.equal(r.busy, true)
  assert.match(String(r.errors[0] && r.errors[0].error), /另一个补丁任务/)
  assert.ok(fs.existsSync(path.join(dir, 'patch.lock')), '不是自己的锁不能删')
})

test('patchApply：陈旧锁（进程不在 / 内容损坏）会被回收后继续', () => {
  for (const bad of [
    JSON.stringify({ pid: 2147483646, at: new Date().toISOString(), token: 'dead' }),
    '{ 不是 JSON',
  ]) {
    const home = tempHome()
    const dir = path.join(home, 'dsh-purge')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'patch.lock'), bad)
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-root-'))
    const r = patchApply(home, { root })
    assert.notEqual(r.busy, true, '陈旧锁要被回收，不该报 busy')
    assert.equal(fs.existsSync(path.join(dir, 'patch.lock')), false, '结束后锁要释放')
  }
})

test('patchApply：返回后锁要释放，下次能再拿', () => {
  const home = tempHome()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-root-'))
  const r1 = patchApply(home, { root })
  assert.notEqual(r1.busy, true)
  assert.equal(fs.existsSync(path.join(home, 'dsh-purge', 'patch.lock')), false)
  const r2 = patchApply(home, { root })
  assert.notEqual(r2.busy, true)
})

test('patchApply：活进程的锁哪怕时间很旧也不回收（不按超时判死）', () => {
  const home = tempHome()
  const dir = path.join(home, 'dsh-purge')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'patch.lock'), JSON.stringify({ pid: process.pid, at: new Date(Date.now() - 60 * 60 * 1000).toISOString(), token: 'long' }))
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-root-'))
  const r = patchApply(home, { root })
  assert.equal(r.busy, true)
  assert.ok(fs.existsSync(path.join(dir, 'patch.lock')))
})

test('patchRevert：有活动锁时返回 busy，不写引擎', () => {
  const home = tempHome()
  const dir = path.join(home, 'dsh-purge')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'patch.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), token: 'x' }))
  const r = patchRevert(home, {})
  assert.equal(r.ok, false)
  assert.equal(r.busy, true)
  assert.match(String(r.errors[0] && r.errors[0].error), /另一个补丁任务/)
})

test('操作审计：patchApply / patchRevert 写 ops-audit.jsonl', () => {
  const home = tempHome()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-root-'))
  const f = path.join(home, 'dsh-purge', 'ops-audit.jsonl')
  patchApply(home, { root })
  assert.ok(fs.existsSync(f))
  let lines = fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(lines[lines.length - 1].op, 'apply')
  assert.equal(typeof lines[lines.length - 1].at, 'string')
  patchRevert(home, {})
  lines = fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(lines[lines.length - 1].op, 'revert')
  assert.equal(lines[lines.length - 1].ok, false)
})

test('listPatchBackups：不完整的假备份被标为不可用', () => {
  const home = tempHome()
  const dir = path.join(home, 'dsh-purge', 'patch-backup', '20260101000000')
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    at: '2026-01-01T00:00:00.000Z', engine: { version: '0.0.0-fake' }, files: ['a.js'],
  }))
  const r = listPatchBackups(home)
  const hit = r.list.find((x) => x.name === '20260101000000')
  assert.ok(hit)
  assert.equal(hit.usable, false)
  assert.ok(hit.why.length > 0)
})
