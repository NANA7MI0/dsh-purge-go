import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { collect, buildView } from '../lib/dshgo.js'
import { writeState } from '../lib/state.js'

// 引擎版本不适配（autoOff）时，面板主按钮要同时有「重读」和「更新」。
// 以前是二选一：没新版时只剩「重读」，用户不知道作者发了新版后这里会变。
// 造这个状态需要本机引擎版本不在适配清单里——用 DSH_AI_ROOT 指向一个版本号为
// 9.9.9 的最小引擎根，且本文件单独一个进程，engineSupportedNow 的 10 秒缓存是空的。
test('引擎版本不适配：主按钮同时有「重读」和「更新」，状态条和单页面板都在', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-go-autooff-'))
  const root = path.join(tmpRoot, '@deepseek-ai')
  fs.mkdirSync(path.join(root, 'dsh-base'), { recursive: true })
  fs.writeFileSync(path.join(root, 'dsh-base', 'package.json'), JSON.stringify({ version: '9.9.9' }), 'utf8')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-go-autooff-home-'))
  writeState(home, { enabled: false, engineAutoOff: '0.3.0-rc.1→9.9.9' })

  const oldRoot = process.env.DSH_AI_ROOT
  process.env.DSH_AI_ROOT = root
  try {
    const d = collect(home, { aiRoot: root })
    const labels = (d.buttonItems || []).map((b) => b.label)
    assert.ok(labels.includes('重读'), '要有重读：' + labels.join(','))
    assert.ok(labels.includes('更新'), '要有更新：' + labels.join(','))
    assert.equal(labels.length, 2, '主按钮就这两个：' + labels.join(','))
    assert.equal(d.alert, true, '版本不适配要出状态条')
    assert.equal(d.alertText, '破甲暂停 · 引擎更新')
    assert.equal(buildView(home).v, 1, '异常态走单页 v1')
  } finally {
    if (oldRoot === undefined) delete process.env.DSH_AI_ROOT
    else process.env.DSH_AI_ROOT = oldRoot
    fs.rmSync(tmpRoot, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  }
})
