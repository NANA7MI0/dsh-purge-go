import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runPurge } from '../lib/commands.js'

test('doctor：逐项体检输出注入层/正文/变体/补丁层/引擎版本/快照/最近操作', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-doctor-'))
  const out = runPurge('doctor', { home, config: {} })
  for (const key of ['注入层', '注入正文', '变体', '补丁层', '引擎版本', '补丁快照', '最近操作']) {
    assert.ok(out.includes(key), `${key} 缺失：${out}`)
  }
  assert.match(out, /^[✓✗] 注入层：/m)
})
