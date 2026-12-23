// 守「启动后桥接清单缓存过期时把原生注册补回并清掉 undeclared」：首次注册同步做；
// 启动后 0/150/500/1000/3000 毫秒各做一次清空重装（先注销到 0 再装回）。
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { installNative } from '../lib/native.js'
import { writeState } from '../lib/state.js'

function makeBridge() {
  const counts = { strip: 0, panel: 0, off: 0 }
  const go = {
    strip: (id, fn) => { counts.strip += 1; try { fn('s', () => {}) } catch {} return () => { counts.off += 1 } },
    panel: (id, spec) => { counts.panel += 1; try { spec.view() } catch {} return () => { counts.off += 1 } },
    on: () => {},
    refresh: () => {},
  }
  return { go, counts }
}

test('native：首次立即注册；启动后 3 秒内多次清空重装，之后每 10 分钟一次', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-native-h-'))
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-native-r-'))
  try {
    // 这组补救（多次清空重装 + 看门狗）由设置页「修复插件找不到提示」开关控制，默认关；这里打开它。
    writeState(home, { nativeRepair: true })
    const { go, counts } = makeBridge()
    const effects = []
    const ctx = {
      get: (name) => (name === 'dshGo' ? go : null),
      effect: (fn) => { const stop = fn(); if (typeof stop === 'function') effects.push(stop) },
    }
    installNative(ctx, { home, config: { aiRoot: root }, warn: () => {} })
    assert.equal(counts.strip, 1, '首次注册同步完成')
    assert.equal(counts.panel, 2)
    assert.equal(counts.off, 0)

    // 启动后 0/150/500/1000/3000 毫秒各一次清空重装（5 次，每次注销 3 项）
    mock.timers.tick(300_000)
    assert.equal(counts.off, 15, '启动 3 秒内五次清空重装')
    assert.equal(counts.strip, 6)
    assert.equal(counts.panel, 12)

    // 第 10 分钟看门狗再做一次清空重装
    mock.timers.tick(300_000)
    assert.equal(counts.off, 18)
    assert.equal(counts.strip, 7)
    assert.equal(counts.panel, 14)

    for (const stop of effects) stop()
    const offAfter = counts.off
    const stripAfter = counts.strip
    mock.timers.tick(1_200_000)
    assert.equal(counts.off, offAfter, '清理后不再注销')
    assert.equal(counts.strip, stripAfter, '清理后不再重装')
  } finally {
    mock.timers.reset()
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('native：修复插件找不到提示默认关闭时，只做首次注册，不装补注册定时器', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-native-h-'))
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-native-r-'))
  try {
    const { go, counts } = makeBridge()
    const ctx = {
      get: (name) => (name === 'dshGo' ? go : null),
      effect: () => {},
    }
    installNative(ctx, { home, config: { aiRoot: root }, warn: () => {} })
    assert.equal(counts.strip, 1, '首次注册同步完成')
    mock.timers.tick(300_000)
    assert.equal(counts.off, 0, '默认关时不做清空重装')
    assert.equal(counts.strip, 1, '默认关时不再叠加定时注册')
  } finally {
    mock.timers.reset()
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(root, { recursive: true, force: true })
  }
})
