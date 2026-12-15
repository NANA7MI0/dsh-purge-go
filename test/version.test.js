import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { RUNNING_VERSION, diskVersion, versionMismatch } from '../lib/version.js'
import { collect, buildView, isTempPath } from '../lib/dshgo.js'

function tempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-go-ver-'))
  fs.mkdirSync(path.join(home, 'dsh-purge'), { recursive: true })
  fs.writeFileSync(path.join(home, 'dsh-purge', 'state.json'), JSON.stringify({ enabled: true }))
  return home
}

test('运行态版本与磁盘版本同步时，不误报不一致', () => {
  assert.ok(RUNNING_VERSION, 'RUNNING_VERSION 不该是空的')
  assert.equal(diskVersion(), RUNNING_VERSION, '同一份代码里两者应相等')
  assert.equal(versionMismatch(), false)
})

test('面板：更新后没重启时摘要必须最优先提示', () => {
  // 平板实测过的场景：磁盘已 0.7.5、进程里还是旧模块，
  // 界面显示新版本 → 用户以为修好了，实际行为还是旧的。
  const home = tempHome()
  const stale = collect(home, {}, { versionStale: true })
  const s = String(stale.summary)
  assert.ok(s.includes('还没重启'), '摘要里要明说没重启，实际：' + s)
  assert.ok(s.includes('磁盘是') && s.includes('当前跑的仍是'), '要把两个版本号都写出来')
  assert.ok(s.includes('别信'), '要明确告诉用户面板判断不可信')

  // 底色必须跟着变：摘要已经在喊「别信」，再来个绿灯就是自相矛盾
  // （代码注释里记过一次同类坑：摘要说正文是空的、底色却是绿的）
  assert.equal(stale.tone, 'warn', '版本不一致时底色应是黄（不是坏了，只是没重启）')
  assert.notEqual(stale.tone, 'good', '绝不能是绿的')

  const fresh = collect(home, {}, { versionStale: false })
  assert.equal(String(fresh.summary).includes('还没重启'), false, '正常时不该出现这条提示')
  assert.equal(fresh.tone, 'good', '正常时该是绿的')

  // 状态条也要跟上：以前版本不一致会落到「破甲异常 · 点开处理」，
  // 点进去却是「还没重启」，两句话对不上（平板实测过）。
  assert.equal(stale.alert, true, '未重启时状态条该出现')
  assert.ok(String(stale.alertText).includes('待重启'), '状态条文案要说是待重启，实际：' + stale.alertText)
  assert.equal(String(stale.alertText).includes('异常'), false, '不能说「异常」——它不是坏了')
  assert.ok(String(stale.alertText).length <= 24, '状态条 24 字上限，实际 ' + String(stale.alertText).length)
  assert.equal(fresh.alert, false, '正常时状态条该隐藏')
  assert.equal(fresh.alertText, '', '正常时文案必须是空串')
})

test('面板：版本不一致的提示优先于「补丁没打」「正文为空」', () => {
  // 这两种情况至少面板说的是真的；版本不一致时面板说的全是旧模块算的
  const home = tempHome()
  const view = collect(home, {}, { versionStale: true })
  assert.ok(String(view.summary).startsWith('刚更新过但还没重启'), '应是第一条分支，实际：' + view.summary)
})


// 2026-12-07：原生界面副本滞后。
// 场景：手动 git pull 之后没跑收尾（install.sh / 面板更新都会跑），
// 插件代码是新的、胶囊和面板还是旧的，而 versionMismatch 两边都相等、不报警。
test('原生副本滞后：状态条要提示，主状态行说清怎么修', () => {
  const home = tempHome()
  const dir = path.join(home, 'dsh-go', 'plugins', 'dsh-go-purge')
  fs.mkdirSync(dir, { recursive: true })
  const repoVer = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '0.0.1' }))
  const view = collect(home, {})
  assert.equal(view.alert, true, '滞后时要冒状态条')
  assert.ok(String(view.alertText).includes('面板有误'), '文案不对：' + view.alertText)
  assert.ok(String(view.alertText).length <= 24, '状态条 24 字上限，实际 ' + view.alertText.length)
  assert.ok(String(view.summary).includes('原生界面副本落后'), '摘要要说清问题：' + view.summary)
  assert.ok(String(view.summary).includes('v0.0.1') && String(view.summary).includes(repoVer), '要写出两个版本号：' + view.summary)
  assert.equal(view.tone, 'warn', '用黄不用红——功能是好的，只是界面旧了')
  // 2026-12-15 起「更新」不再顶掉「重读」，改成底部常驻：有新版时高亮（primary），
  // 没有时弱化（plain）。所以这里验的是底部那个，而不是第一个按钮。
  const updBtn = (view.tailActions || []).find((b) => b.action === 'update')
  assert.ok(updBtn, '底部要有「更新」按钮')
  assert.equal(updBtn.style, 'primary', '有新版/副本落后时「更新」要高亮')
  assert.equal(view.buttonItems[0].label, '重读', '第一个按钮固定是重读，不再被顶掉')
})

test('原生副本一致 / 不存在：都不该报警', () => {
  const home = tempHome()
  const dir = path.join(home, 'dsh-go', 'plugins', 'dsh-go-purge')
  fs.mkdirSync(dir, { recursive: true })
  const repoVer = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: repoVer }))
  assert.equal(collect(home, {}).alert, false, '一致时不该报')

  fs.rmSync(path.join(home, 'dsh-go'), { recursive: true, force: true })
  assert.equal(collect(home, {}).alert, false, '没有副本（iOS 就是这样）不该报')
})


// 2026-12-09：插件装到内存盘时的两种状态。
// 场景：模型图省事把仓库 clone 到 /tmp，install.sh 或手动 link 都指向那边。
test('装在临时目录：面板只剩警告 + 重装，状态条提示重装', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-plugin-'))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-home-'))
  fs.mkdirSync(path.join(home, 'dsh-purge'), { recursive: true })
  fs.writeFileSync(path.join(home, 'dsh-purge', 'state.json'), JSON.stringify({ enabled: true }))
  fs.mkdirSync(path.join(home, 'profiles', 'web'), { recursive: true })
  // profile 指向自己 = 还没重装
  fs.writeFileSync(
    path.join(home, 'profiles', 'web', 'package.json'),
    JSON.stringify({ dependencies: { 'dsh-go-purge': 'link:' + root } }),
  )
  const view = buildView(home, root)
  // 2026-12-15：临时目录状态下也放了底部按钮区（隐藏警告条），所以是 callout + 两个 actions。
  assert.deepEqual(view.children.map((c) => c.type), ['callout', 'actions', 'actions'], '实际 ' + JSON.stringify(view.children.map((c) => c.type)))
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

test('重装跑完、App 没重开：面板只剩一句话，没有按钮', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-plugin-'))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-home-'))
  fs.mkdirSync(path.join(home, 'profiles', 'web'), { recursive: true })
  // profile 已经指向持久目录 = 重装改过了
  fs.writeFileSync(
    path.join(home, 'profiles', 'web', 'package.json'),
    JSON.stringify({ dependencies: { 'dsh-go-purge': 'link:/root/dsh-purge-go' } }),
  )
  const view = buildView(home, root)
  assert.equal(view.children.length, 1, '只该有 callout，实际 ' + view.children.length)
  assert.equal(view.children[0].type, 'callout')
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

test('临时目录判断：前缀相同的正常目录不能误判', () => {
  assert.equal(isTempPath('/tmp/x'), true)
  assert.equal(isTempPath('/dev/shm/x'), true)
  assert.equal(isTempPath('/var/tmp/x'), true)
  assert.equal(isTempPath('/root/x'), false)
  assert.equal(isTempPath('/tmpfoo'), false, '/tmpfoo 不是 /tmp 下面')
})
