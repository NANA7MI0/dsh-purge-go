// 引擎升到「已适配的新版本」后，后台自动重打补丁 + 面板读结果。
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

/** 这次启动要不要自动重打：引擎版本变了才算（调用方已确认新版本在适配清单里）。 */
export function shouldAutoReapply(prevVersion, v) {
  return Boolean(prevVersion && v && prevVersion !== v)
}

/**
 * 引擎版本没变、但补丁被冲掉（App 更新把引擎包重置回原版）时该不该后台自动重打。
 * @param {object} st state（读出来的）
 * @param {string} v 当前引擎版本
 * @param {number} patched 当前引擎里还 applied 的（非反向）补丁数（enginePatched().ids.length）
 * @param {boolean} supported v 是否在适配清单里
 */
export function shouldAutoReapplyOnLoss(st, v, patched, supported) {
  if (!(supported && v && st && st.lastEngineVersion === v && st.lastPatchAt && !st.patchRevertByUser)) return false
  const had = Number(st.lastPatchCount) || 0
  // 记录过成功打上的条数：现在比那次少（哪怕只冲掉其中一部分）就算被冲掉；
  // 老 state 没记过条数：只能退回到「一条都不剩」的判断。
  return had > 0 ? patched < had : patched === 0
}

/**
 * 自动重打现在要不要拦下：上次失败过（别每次启动都重跑），或者 5 分钟内还标着 running
 * （同一个后台进程还在跑）。失败记录一直拦着，直到用户手动「一键开启」成功
 * （那次会删掉 auto-reapply.json）或引擎换版本。
 */
export function isAutoReapplyBlocked(home) {
  const ar = readAutoReapply(home)
  if (!ar) return false
  if (ar.status === 'failed') return true
  if (ar.status === 'running') {
    const at = Date.parse(ar.at || '')
    return Number.isFinite(at) && Date.now() - at < 5 * 60 * 1000
  }
  return false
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
 * 用户点过「重读」后，把成功的那条自动重打记录清掉——摘要里那句
 * 「已随引擎 X 自动重打 N 条补丁」跟着消失。failed 不清（清掉会解除
 * isAutoReapplyBlocked 的失败拦截，下次启动又空转重打）；running 也不清。
 */
export function clearAutoReapplyResult(home) {
  try {
    const ar = readAutoReapply(home)
    if (ar && ar.status === 'done') fs.rmSync(autoReapplyFile(home), { force: true })
    return true
  } catch {
    return false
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
