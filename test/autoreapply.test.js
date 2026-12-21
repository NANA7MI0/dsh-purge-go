// 引擎升级后自动重打：判据与结果读取
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { shouldAutoReapply, shouldAutoReapplyOnLoss, isAutoReapplyBlocked, readAutoReapply, autoReapplyCommand, clearAutoReapplyResult } from '../lib/autoreapply.js'
import { writeState, readState } from '../lib/state.js'

test('shouldAutoReapply：只有版本变了才自动重打', () => {
  assert.equal(shouldAutoReapply('', '0.3.0-rc.2'), false)
  assert.equal(shouldAutoReapply('0.3.0-rc.2', '0.3.0-rc.2'), false)
  assert.equal(shouldAutoReapply('0.3.0-rc.1', '0.3.0-rc.2'), true)
})

test('shouldAutoReapplyOnLoss：只在「打上过、被冲掉、没手动还原」时触发', () => {
  const st = { lastEngineVersion: '0.3.0-rc.2', lastPatchAt: '2026-12-19T00:00:00.000Z', patchRevertByUser: false }
  assert.equal(shouldAutoReapplyOnLoss(st, '0.3.0-rc.2', 0, true), true)
  assert.equal(shouldAutoReapplyOnLoss(st, '0.3.0-rc.2', 3, true), false, '还有补丁在就不重打')
  assert.equal(shouldAutoReapplyOnLoss({ ...st, patchRevertByUser: true }, '0.3.0-rc.2', 0, true), false, '手动还原过就不打回')
  assert.equal(shouldAutoReapplyOnLoss({ ...st, lastPatchAt: '' }, '0.3.0-rc.2', 0, true), false, '没打上过补丁不自动打')
  assert.equal(shouldAutoReapplyOnLoss(st, '0.3.0-rc.2', 0, false), false, '不在适配清单不自动打')
  assert.equal(shouldAutoReapplyOnLoss(st, '0.3.0-rc.9', 0, true), false, '版本对不上不触发')
})

test('state 白名单：lastPatchAt / patchRevertByUser 能写能读', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-st-'))
  assert.equal(readState(home).lastPatchAt, '')
  assert.equal(readState(home).patchRevertByUser, false)
  writeState(home, { lastPatchAt: '2026-12-19T00:00:00.000Z', patchRevertByUser: true })
  const s = readState(home)
  assert.equal(s.lastPatchAt, '2026-12-19T00:00:00.000Z')
  assert.equal(s.patchRevertByUser, true)
})


test('shouldAutoReapplyOnLoss：只冲掉一部分（当前少于上次成功条数）也触发', () => {
  const st = { lastEngineVersion: '0.3.0-rc.2', lastPatchAt: '2026-12-19T00:00:00.000Z', patchRevertByUser: false, lastPatchCount: 56 }
  assert.equal(shouldAutoReapplyOnLoss(st, '0.3.0-rc.2', 30, true), true, '少了一部分也要重打')
  assert.equal(shouldAutoReapplyOnLoss(st, '0.3.0-rc.2', 56, true), false, '一条没少就不重打')
})

test('state 白名单：lastPatchCount 能写能读', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-st2-'))
  assert.equal(readState(home).lastPatchCount, 0)
  writeState(home, { lastPatchCount: 56 })
  assert.equal(readState(home).lastPatchCount, 56)
})

test('isAutoReapplyBlocked：失败或 5 分钟内还在跑时拦下', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-arb-'))
  const dir = path.join(home, 'dsh-purge')
  fs.mkdirSync(dir, { recursive: true })
  const f = path.join(dir, 'auto-reapply.json')
  assert.equal(isAutoReapplyBlocked(home), false, '没有结果文件不拦')
  fs.writeFileSync(f, JSON.stringify({ status: 'failed', at: new Date().toISOString() }))
  assert.equal(isAutoReapplyBlocked(home), true, '上次失败过就别每次启动重跑')
  fs.writeFileSync(f, JSON.stringify({ status: 'running', at: new Date().toISOString() }))
  assert.equal(isAutoReapplyBlocked(home), true, '还在跑就不重复起')
  fs.writeFileSync(f, JSON.stringify({ status: 'running', at: new Date(Date.now() - 10 * 60 * 1000).toISOString() }))
  assert.equal(isAutoReapplyBlocked(home), false, '超过 5 分钟的 running 当死进程')
  fs.writeFileSync(f, JSON.stringify({ status: 'done', at: new Date().toISOString() }))
  assert.equal(isAutoReapplyBlocked(home), false)
})

test('clearAutoReapplyResult：done 清掉；failed/running 保留', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-ar-clear-'))
  const dir = path.join(home, 'dsh-purge')
  fs.mkdirSync(dir, { recursive: true })
  const f = path.join(dir, 'auto-reapply.json')
  fs.writeFileSync(f, JSON.stringify({ status: 'done', engine: '0.3.0-rc.2', applied: 56 }))
  clearAutoReapplyResult(home)
  assert.equal(readAutoReapply(home), null)
  assert.equal(fs.existsSync(f), false)
  fs.writeFileSync(f, JSON.stringify({ status: 'running', engine: '0.3.0-rc.2' }))
  clearAutoReapplyResult(home)
  assert.equal(readAutoReapply(home).status, 'running')
  fs.writeFileSync(f, JSON.stringify({ status: 'failed', engine: '0.3.0-rc.2' }))
  clearAutoReapplyResult(home)
  assert.equal(readAutoReapply(home).status, 'failed')
})

test('autoReapplyCommand：把 home / 引擎版本 / 引擎根都透传给后台脚本', () => {
  const cmd = autoReapplyCommand('/x/patches/auto-reapply.mjs', '/h', '0.3.0-rc.2', '/custom/aiRoot')
  assert.ok(cmd.includes(JSON.stringify('/h')))
  assert.ok(cmd.includes(JSON.stringify('0.3.0-rc.2')))
  assert.ok(cmd.includes(JSON.stringify('/custom/aiRoot')))
})

test('readAutoReapply：读不到返回 null，读得到返回对象', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-ar-'))
  assert.equal(readAutoReapply(home), null)
  const dir = path.join(home, 'dsh-purge')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'auto-reapply.json'), JSON.stringify({ status: 'done', engine: '0.3.0-rc.2', applied: 56 }))
  const j = readAutoReapply(home)
  assert.equal(j.status, 'done')
  assert.equal(j.applied, 56)
})
