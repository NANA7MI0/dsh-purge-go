import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { installHungPrompt, uninstallHungPrompt } from '../lib/assemble.js'

function tempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-go-hung-'))
  fs.writeFileSync(path.join(home, 'prompt-inject.md'), 'INJECT BODY 注入正文', 'utf8')
  return home
}

const opts = (home, enabled = true) => () => ({ enabled, home, categories: false })

test('挂起钩子：空 sections 时补回注入段', () => {
  const home = tempHome()
  const dispose = installHungPrompt(opts(home))
  try {
    const fn = globalThis.__dshPurgeHungPrompt
    assert.equal(typeof fn, 'function', '要挂上全局槽')
    assert.equal(typeof fn.captureSections, 'function', '0.3 走 captureSections')
    const repair = fn.captureSections({}, [])
    const out = repair([], false)
    assert.equal(out.length, 1, '空 sections 要补一段')
    assert.equal(out[0].name, 'dsh-purge')
    assert.ok(String(out[0].text).includes('INJECT BODY'), '文本要是注入正文')
  } finally {
    dispose()
  }
  assert.equal(globalThis.__dshPurgeHungPrompt, undefined, '卸载要摘掉槽')
})

test('挂起钩子：已有非空注入段时原样返回（不重复挂）', () => {
  const home = tempHome()
  const dispose = installHungPrompt(opts(home))
  try {
    const fn = globalThis.__dshPurgeHungPrompt
    const repair = fn.captureSections({}, [])
    const mine = [{ name: 'dsh-purge', text: '已经有正文了' }, { name: 'tools', text: 'x' }]
    const out = repair(mine, false)
    assert.equal(out, mine, '宽松模式：有非空注入段就不动')
  } finally {
    dispose()
  }
})

test('挂起钩子：关闭注入时不补（不把用户关掉的注入又挂上）', () => {
  const home = tempHome()
  const dispose = installHungPrompt(opts(home, false))
  try {
    const fn = globalThis.__dshPurgeHungPrompt
    const repair = fn.captureSections({}, [])
    assert.equal(repair([], false).length, 0)
    assert.equal(repair([], true).length, 0)
  } finally {
    dispose()
  }
})

test('挂起钩子：严格模式头尾不齐时换回完整正文', () => {
  const home = tempHome()
  const dispose = installHungPrompt(opts(home))
  try {
    const fn = globalThis.__dshPurgeHungPrompt
    const repair = fn.captureSections({}, [])
    // 只剩一半的注入段（头没了）→ 严格模式要换回完整正文
    const half = [{ name: 'dsh-purge', text: '注入正文' }]
    const out = repair(half, true)
    assert.equal(out.length, 1)
    assert.ok(String(out[0].text).includes('INJECT BODY'), '严格模式要换回完整注入正文')
  } finally {
    dispose()
  }
})

test('挂起钩子：两次安装后卸载后装的那份，前一份仍在（多实例/热重载回滚）', () => {
  const home = tempHome()
  const disposeA = installHungPrompt(opts(home))
  const a = globalThis.__dshPurgeHungPrompt
  const disposeB = installHungPrompt(opts(home))
  const b = globalThis.__dshPurgeHungPrompt
  assert.notEqual(a, b, '第二次安装要覆盖槽')

  disposeB()
  assert.equal(globalThis.__dshPurgeHungPrompt, a, '卸掉后装的那份要还回前一份，不能清空')

  disposeA()
  assert.equal(globalThis.__dshPurgeHungPrompt, undefined, '最后一份卸掉才清空槽')
})

test('挂起钩子：槽被后来者覆盖时，旧实例卸载不误删新的', () => {
  const home = tempHome()
  const disposeA = installHungPrompt(opts(home))
  const disposeB = installHungPrompt(opts(home))
  const b = globalThis.__dshPurgeHungPrompt

  disposeA()
  assert.equal(globalThis.__dshPurgeHungPrompt, b, '旧实例卸载不许动后来者的槽')

  disposeB()
  assert.equal(globalThis.__dshPurgeHungPrompt, undefined)
})
