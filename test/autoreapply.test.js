// 引擎升级后自动重打：判据与结果读取
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { shouldAutoReapply, readAutoReapply, autoReapplyCommand } from '../lib/autoreapply.js'

test('shouldAutoReapply：只有版本变了才自动重打', () => {
  assert.equal(shouldAutoReapply('', '0.3.0-rc.2'), false)
  assert.equal(shouldAutoReapply('0.3.0-rc.2', '0.3.0-rc.2'), false)
  assert.equal(shouldAutoReapply('0.3.0-rc.1', '0.3.0-rc.2'), true)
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
