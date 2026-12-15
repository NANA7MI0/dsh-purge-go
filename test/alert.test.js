import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { collect } from '../lib/dshgo.js'
import { writeState } from '../lib/state.js'

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'purge-go-alert-'))
}

const hideBtn = (d) => (d.tailActions || []).some((b) => b.action === 'hideAlert')

// 2026-12-15：隐藏警告条从「永久隐藏」改成「按告警内容指纹隐藏」。
// 这条路径以前没有任何测试覆盖，改完之后「隐藏完全不生效」两个子代理都发现了，
// 而 144 项测试全绿——所以单独把它钉住。
test('隐藏警告条：同一条隐藏后收起，换了内容会重新出现', () => {
  const home = tempHome()
  // 造一条真实告警：关掉注入层
  writeState(home, { enabled: false })

  const first = collect(home, {}, {})
  assert.equal(first.alert, true, '有告警时状态条该出现')
  assert.equal(hideBtn(first), true, '有告警时底部该有「隐藏警告条」')
  assert.ok(String(first.alertText).length > 0, '有告警时文案不能是空串')

  // 模拟用户点了「隐藏警告条」
  writeState(home, { enabled: false, alertHiddenKey: first.summary, alertHiddenByUser: true })
  const hidden = collect(home, {}, {})
  assert.equal(hidden.alert, false, '隐藏后状态条该收起')
  assert.equal(hideBtn(hidden), false, '收起后不该再摆着「隐藏警告条」')

  // 告警内容变了（指纹对不上）→ 重新出现
  writeState(home, { enabled: false, alertHiddenKey: '另一条完全不同的告警', alertHiddenByUser: true })
  const changed = collect(home, {}, {})
  assert.equal(changed.alert, true, '告警内容变了要重新出现')
  assert.equal(hideBtn(changed), true, '重新出现后按钮也要回来')

  // 老 state：只有 alertHiddenByUser、没有指纹 → 不误隐藏
  writeState(home, { enabled: false, alertHiddenKey: '', alertHiddenByUser: true })
  assert.equal(collect(home, {}, {}).alert, true, '没有指纹时不该当成已隐藏')

  fs.rmSync(home, { recursive: true, force: true })
})

test('隐藏警告条：没有告警时底部不出现这个按钮', () => {
  const home = tempHome()
  writeState(home, { enabled: true })
  const d = collect(home, {}, {})
  assert.equal(hideBtn(d), d.alert, '按钮显隐必须与状态条一致')
  fs.rmSync(home, { recursive: true, force: true })
})