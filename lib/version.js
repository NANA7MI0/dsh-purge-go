// 版本号：一处读，两边用。
//
// 为什么要单独立一个文件：index.js 会 import tools.js，tools.js 再回头 import index.js
// 就成了循环依赖。版本信息两边都要，所以抽出来。
//
// 为什么需要区分「运行中」和「磁盘」：
//   面板「更新」只换磁盘代码、不重启引擎进程。正在跑的模块还是旧的，
//   但版本号读的是磁盘 package.json —— 于是界面显示新版本、行为还是旧模块。
//   平板实测过一次：更新到 0.7.5 后、重启前，recover 仍按旧逻辑把「引用」判成拒绝，
//   而界面写着 0.7.5，用户以为已经修好了。
//
// RUNNING_VERSION 在模块被 import 时求值一次，之后不再变 —— 它代表「现在真正在跑的那份代码」。
// diskVersion() 每次现读 —— 它代表「下次重启会加载的那份」。
import fs from 'node:fs'
import path from 'node:path'

function readDisk() {
  try {
    const raw = fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    return String(JSON.parse(raw).version || '')
  } catch { return '' }
}

/** 本模块被加载时的磁盘版本。加载之后即使磁盘变了，这个值也不动。 */
export const RUNNING_VERSION = readDisk()

/** 磁盘上的当前版本（每次现读，会随更新变化）。 */
export function diskVersion() {
  return readDisk()
}

/**
 * 运行态和磁盘是否一致。false 说明「更新了但没重启」，界面上的版本号不可信。
 */
export function versionMismatch() {
  const disk = diskVersion()
  if (!disk || !RUNNING_VERSION) return false
  return disk !== RUNNING_VERSION
}

/** 原生界面副本（胶囊、面板骨架、按钮）在手机上的位置。 */
export function nativeDir(home) {
  return home ? path.join(String(home), 'dsh-go', 'plugins', 'dsh-go-purge') : ''
}

/**
 * 原生界面副本和仓库版本是否一致。
 *
 * 为什么需要单独判：原生副本是 install.sh 复制过去的一份独立拷贝，
 * 不在 profile 的模块图里，也不受 versionMismatch 管辖。
 * 只要有人手动 git pull 之后没跑收尾（install.sh / 面板更新都会跑），
 * 就会出现「插件代码是新的、胶囊和面板还是旧的」这种混合态：
 * 重启后 versionMismatch 两边都是新版本、不报警，副本滞后被静默忽略。
 *
 * @returns {{native: string, repo: string} | null} 一致或不判时返回 null
 */
export function nativeMismatch(home) {
  const dir = nativeDir(home)
  if (!dir) return null
  const repo = diskVersion()
  if (!repo) return null
  try {
    const raw = fs.readFileSync(path.join(dir, 'package.json'), 'utf8')
    const native = String(JSON.parse(raw).version || '')
    if (!native) return null
    return native === repo ? null : { native, repo }
  } catch {
    // 目录不存在 = 这台机器没装原生副本（iOS 就没有），不是异常，不报
    return null
  }
}
