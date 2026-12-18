// 引擎升到「已适配的新版本」后，后台自动重打补丁 + 面板读结果。
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

/** 这次启动要不要自动重打：引擎版本变了才算（调用方已确认新版本在适配清单里）。 */
export function shouldAutoReapply(prevVersion, v) {
  return Boolean(prevVersion && v && prevVersion !== v)
}

/** 自动重打的结果文件（patches/auto-reapply.mjs 写，面板 collect 读）。 */
export function autoReapplyFile(home) {
  return path.join(String(home || ''), 'dsh-purge', 'auto-reapply.json')
}

export function readAutoReapply(home) {
  try {
    const j = JSON.parse(fs.readFileSync(autoReapplyFile(home), 'utf8'))
    return j && typeof j === 'object' ? j : null
  } catch {
    return null
  }
}

/**
 * 起一个后台进程去重打补丁（patchApply 是几十秒的同步活，不能放进引擎进程）。
 * 和 updater.js 的 startUpdate 一个套路：sh 的 nohup + &。
 */
/** 拼出后台自动重打的命令行（单独导出方便测试断言参数透传）。 */
export function autoReapplyCommand(script, home, engineV, root) {
  return 'nohup ' + JSON.stringify(process.execPath) +
    ' ' + JSON.stringify(script) +
    ' ' + JSON.stringify(home) +
    ' ' + JSON.stringify(String(engineV || '')) +
    ' ' + JSON.stringify(String(root || '')) +
    ' >> ' + JSON.stringify(path.join(String(home || ''), 'dsh-purge', 'settle.log')) + ' 2>&1 &'
}

export function startAutoReapply(home, engineV, root = '') {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const script = path.join(here, '..', 'patches', 'auto-reapply.mjs')
    if (!fs.existsSync(script)) return false
    const out = autoReapplyFile(home)
    fs.mkdirSync(path.dirname(out), { recursive: true })
    // 原子写：面板会在别处读这个文件，写到一半被读到会当成没结果
    const tmp = out + '.tmp-' + process.pid
    fs.writeFileSync(tmp, JSON.stringify({ status: 'running', engine: engineV, at: new Date().toISOString() }))
    fs.renameSync(tmp, out)
    const cmd = autoReapplyCommand(script, home, engineV, root)
    const child = spawn('sh', ['-c', cmd], { detached: true, stdio: 'ignore', cwd: here })
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}
