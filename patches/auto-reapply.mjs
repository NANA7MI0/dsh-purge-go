// 引擎升到已适配的新版本之后，后台自动重打补丁（由 lib/autoreapply.js 起）。
// 用法：node auto-reapply.mjs <home> <engineVersion> [engineRoot]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const [home = '', engineV = '', aiRoot = ''] = process.argv.slice(2)
const out = path.join(home, 'dsh-purge', 'auto-reapply.json')

function write(obj) {
  try {
    fs.mkdirSync(path.dirname(out), { recursive: true })
    const tmp = out + '.tmp-' + process.pid
    fs.writeFileSync(tmp, JSON.stringify({ ...obj, engine: engineV, at: new Date().toISOString() }))
    fs.renameSync(tmp, out)
  } catch {}
}

if (!home) process.exit(1)
write({ status: 'running' })
try {
  // 稍等：App 刚更新完，引擎文件可能还在写盘
  await new Promise((r) => setTimeout(r, 1500))
  const ops = await import(path.join(here, '..', 'lib', 'ops.js'))
  const r = ops.patchApply(home, { root: aiRoot || undefined, by: 'auto' })
  // 另一个补丁任务（面板「一键开启」等）正拿着锁：让它去写结果，别用 failed 覆盖它的状态
  if (r && r.busy) process.exit(0)
  const errors = (r.errors || []).map((e) => (e && (e.error || e.rel)) || String(e)).slice(0, 3)
  // ok 但一条也没打上（目标文件全缺等）：不算打成，写成 failed，别再每次启动都重来
  const good = r.ok && Number(r.applied) > 0
  write({ status: good ? 'done' : 'failed', applied: Number(r.applied) || 0, errors })
  process.exit(good ? 0 : 1)
} catch (e) {
  write({ status: 'failed', applied: 0, errors: [String((e && e.message) || e).slice(0, 200)] })
  process.exit(1)
}
