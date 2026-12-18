// npm/pnpm 安装的机器点「更新」的后台进程：`dsh plugin add` 装新版 → 跑收尾。
//
// 为什么单独一个文件：git 克隆那条路是 pull / 下载归档覆盖仓库目录；
// npm 安装的目录在 profile 的 node_modules 里（pnpm 管），换版本只能走 dsh plugin add。
//
// 用法：node npm-update-worker.mjs <home> <profile> <到哪个版本>
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const [home = '', profile = '', to = ''] = process.argv.slice(2)
const statePath = path.join(home, 'dsh-purge', 'update-state.json')
const logPath = path.join(home, 'dsh-purge', 'settle.log')
const t0 = Date.now()

function log(step, detail, extra) {
  const line = JSON.stringify({ at: new Date().toISOString(), step, detail, ms: Date.now() - t0, ...extra }) + '\n'
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    fs.appendFileSync(logPath, line)
  } catch {}
}

function setState(patch) {
  try {
    let prev = {}
    try { prev = JSON.parse(fs.readFileSync(statePath, 'utf8')) || {} } catch {}
    fs.mkdirSync(path.dirname(statePath), { recursive: true })
    // 原子写：被手机杀掉时不能留半截 JSON（readUpdateState 对半截返回 null，面板会当从没更新过）。
    const tmp = statePath + '.tmp-' + process.pid
    fs.writeFileSync(tmp, JSON.stringify({ ...prev, ...patch, at: new Date().toISOString() }))
    fs.renameSync(tmp, statePath)
  } catch {}
}

function fail(reason, extra) {
  setState({ status: 'failed', error: String(reason).slice(0, 200), ...extra })
  log('fail', 'abort', { reason: String(reason).slice(0, 200), ...extra })
  process.exit(1)
}

if (!home || !profile || !to) fail('用法不对：需要 <home> <profile> <版本>')
setState({ status: 'running', via: 'npm', to })
log('start', 'enter', { home, profile, to })

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts })
    let out = ''
    let err = ''
    child.stdout?.on('data', (b) => { out += String(b) })
    child.stderr?.on('data', (b) => { err += String(b) })
    child.on('error', (e) => resolve({ code: -1, out, err: err + String((e && e.message) || e) }))
    child.on('close', (code) => resolve({ code: typeof code === 'number' ? code : -1, out, err }))
  })
}

// 1. 装新版：dsh plugin 把参数转发给 profile 目录的 pnpm（add <name>@<version>）。
const add = await run('dsh', ['plugin', '--profile', profile, 'add', 'dsh-go-purge@' + to], { cwd: home })
log('npm-add', add.code === 0 ? 'ok' : 'failed', { code: add.code, err: String(add.err || '').slice(0, 200) })
if (add.code !== 0) fail('dsh plugin add 失败：' + String(add.err || add.out || '').slice(0, 160))

// 2. 收尾：关注入 → 还原补丁 → 按新版本重打 → 同步原生目录 → 恢复注入（和 update-worker 同一套）
//
// 必须用**新装好的那份**代码：worker 自己的路径还在旧版本的 pnpm 目录里，按 here 的上一级
// import 会加载到旧版 ops/补丁表。profile 下的 node_modules/dsh-go-purge 才是指向新版本的那条链接。
const pkgLink = path.join(home, 'profiles', profile, 'node_modules', 'dsh-go-purge')
let pkgDir = pkgLink
try { pkgDir = fs.realpathSync(pkgLink) } catch {}
if (!fs.existsSync(path.join(pkgDir, 'lib', 'ops.js'))) fail('找不到新装的插件目录：' + pkgLink)
let mods = null
try {
  mods = {
    ops: await import(path.join(pkgDir, 'lib', 'ops.js')),
    sync: await import(path.join(pkgDir, 'lib', 'sync.js')),
    state: await import(path.join(pkgDir, 'lib', 'state.js')),
    prepare: await import(path.join(pkgDir, 'lib', 'prepare.js')),
    core: await import(path.join(pkgDir, 'patches', 'lib', 'core.mjs')),
  }
} catch (error) {
  fail('加载插件模块失败：' + String((error && error.message) || error).slice(0, 80))
}

let root = ''
try { root = mods.core.detectRoot() } catch { root = '' }
if (!root) fail('找不到引擎目录')

let wasOn = true
try { wasOn = mods.state.readState(home).enabled !== false } catch { wasOn = true }

let problems = []
try {
  const { runSettleSteps } = await import(path.join(pkgDir, 'patches', 'lib', 'settle-steps.mjs'))
  const res = await runSettleSteps({ home, root, wasOn, ops: mods.ops, sync: mods.sync, state: mods.state, prepare: mods.prepare, log })
  problems = Array.isArray(res?.problems) ? res.problems : []
} catch (error) {
  problems = ['收尾没跑起来：' + String((error && error.message) || error).slice(0, 60)]
  log('settle', 'failed', { error: String((error && error.message) || error).slice(0, 120) })
}

setState({ status: problems.length ? 'done-with-problems' : 'done', to, problems })
log('done', problems.length ? 'with-problems' : 'clean', { problems })
process.exit(problems.length ? 1 : 0)
