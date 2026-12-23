// dsh-go 原生界面：状态条 + 两个面板 + 输入区按钮。
// 没有 dsh-go 桥接的主机（纯终端、桌面）走不到这里，插件其余部分照常工作。
import fs from 'node:fs'
import path from 'node:path'
import { snapshot } from './view.js'
import { installDshGo, uninstallDshGo } from './dshgo.js'
import { appendDiag } from './home.js'
import { readState } from './state.js'

const T = (locale, zh, en) => (locale === 'en' ? en : zh)

/**
 * @param {any} ctx 已经 inject(['dshGo']) 的 ctx
 * @param {{ home: string, config: any, warn: (message: string) => void }} deps
 */
/** 把诊断写进文件——引擎的 stderr 指向 /dev/null，console 输出看不到。 */
/**
 * 把诊断追加进文件——引擎的 stderr 指向 /dev/null，console 输出看不到。
 * 用追加而不是覆盖：之前用 writeFileSync，后面的 stage:'done' 会把前面的
 * bridge-probe 记录整个冲掉，实验做了等于没做。
 */
// 统一走 home.js 的 appendDiag：它管大小上限、按行截断。
// 这里原来自己实现了一份（append + trimDiag 按字节砍半），
// 而另外四个地方（index/prompt/table-read/categories）各写各的、完全没上限——
// 同一个日志文件，五种写法，其中四种会把 JSON 行切成两半。
// trimDiag 那种切法还会把第一行切成半截 JSON（实测过），
// 现在按行砍，首尾都还是完整记录。
function diag(home, payload) {
  appendDiag(home, { stage: 'native', ...payload })
}

export function installNative(ctx, deps) {
  const { home, config, warn } = deps
  // 设置页的「修复插件找不到提示」开关（state.nativeRepair，默认关）。
  // 关着时只做一次同步注册，不做等待轮询、启动后多次清空重装、定时 refresh 与看门狗。
  const repairOn = () => {
    try { return readState(home).nativeRepair === true } catch { return false }
  }
  // 不能写 ctx.dshGo：cordis 会抛 cannot get property "dshGo" without inject。
  // ctx.get(name, false) 是唯一不声明 inject 也能拿服务的口子。
  let bridge = null
  try {
    bridge = typeof ctx?.get === 'function' ? ctx.get('dshGo', false) : null
  } catch {
    bridge = null
  }
  // 先把「拿到什么」记下来，再去判断——出问题时这行是唯一的线索
  diag(home, {
    stage: 'enter',
    hasCtx: Boolean(ctx),
    hasBridge: Boolean(bridge),
    bridgeType: typeof bridge,
    bridgeKeys: bridge && typeof bridge === 'object' ? Object.keys(bridge) : [],
    strip: bridge ? typeof bridge.strip : 'n/a',
    panel: bridge ? typeof bridge.panel : 'n/a',
    on: bridge ? typeof bridge.on : 'n/a',
    refresh: bridge ? typeof bridge.refresh : 'n/a',
  })
  if (!bridge || typeof bridge !== 'object') {
    if (!repairOn()) {
      // 修复开关关着（默认）：不轮询等桥接，本次注册直接跳过（重启引擎后、桥接已在时再注册）。
      diag(home, { stage: 'skip-wait-bridge', reason: '修复插件找不到提示 未开启' })
      return false
    }
    // 破甲可能比 dsh-go-bridge 先加载（启动顺序），或 dshGo 服务还没提供。
    // 旧行为是直接放弃、之后也没人再补——App 在启动头几秒请求状态条时会一直
    // 拿到 404「插件已停用或找不到 /runtime/purge-alert」。这里改成等 dshGo 出现
    // 再装：每 200ms 看一次，最多 30 秒；超时仍没有就记一条日志放弃（与旧行为一致）。
    diag(home, { stage: 'wait-bridge' })
    let tries = 0
    let stopped = false
    let wait = null
    // 生命周期：热重载/卸载后旧定时器要停，不能再拿已作废的 ctx 进 installNative
    // （否则会重新注册、再起一个 600 秒的看门狗）。与下面 timers 一样挂 ctx.effect。
    try {
      if (typeof ctx?.effect === 'function') {
        ctx.effect(() => () => {
          stopped = true
          if (wait) clearInterval(wait)
        }, 'dsh-go-purge: wait-bridge')
      }
    } catch { /* 没有 effect 就只靠 stopped 标志 */ }
    wait = setInterval(() => {
      if (stopped) { clearInterval(wait); return }
      tries += 1
      let live = null
      try {
        live = typeof ctx?.get === 'function' ? ctx.get('dshGo', false) : null
      } catch {
        live = null
      }
      if (live && typeof live === 'object') {
        clearInterval(wait)
        wait = null
        installNative(ctx, deps)
        return
      }
      if (tries >= 150) {
        clearInterval(wait)
        wait = null
        diag(home, { stage: 'abort', reason: 'bridge 不存在（等待 30 秒超时）' })
      }
    }, 200)
    if (typeof wait.unref === 'function') wait.unref()
    return false
  }


  const snap = () => snapshot(home, config)

  /**
   * 让 App 重新拉一次状态条。
   * 协议里的 bridge.refresh 只通知 strip（见引擎 dsh-client-bridge core.js），
   * 面板重绘走 action 返回值里的 { refresh: true }——两条通道各管一半，都要用。
   */
  const pushes = new Set()
  const bump = () => {
    try {
      bridge.refresh?.()
    } catch {
      /* 旧桥接没有 refresh，忽略 */
    }
    for (const push of [...pushes]) {
      try {
        push()
      } catch {
        /* 单个订阅坏了不影响其它 */
      }
    }
  }

  const guarded = (label, fn) => (...args) => {
    try {
      return fn(...args)
    } catch (error) {
      warn(`dsh-go ${label}: ${error?.message || error}`)
      return { toast: T(args?.[1]?.locale, '操作失败', 'Failed'), refresh: true }
    }
  }

  // 状态条还在（见 dshgo.js 里的 go.strip(ALERT_ID)：只在异常时出现，正常时发空串自己隐藏），
  // 这里只是不再额外注册它——胶囊和「正文」走 composer.actions / composer.tools。

  const on = (id, handler) => {
    try {
      if (typeof bridge.on === 'function') bridge.on(id, guarded(id, handler))
    } catch (error) {
      warn(`按钮 ${id} 注册失败：${error?.message || error}`)
    }
  }

  // 状态条 + 面板：view 只给静态骨架，数据由 data() 推（30 秒一次）。
  // 旧实现把扫盘塞进 view，App 每次重绘都会跑一遍，把手机拖死过。
  //
  // 这里不用 ctx.inject(['dshGo'], cb) 拿 scoped：那个子 fiber 会在桥接服务换代时
  // 被销毁，连带清掉我们的注册，而它未必会再跑一次回调（手机上实测过：引擎启动后
  // 注册 339 毫秒就被清空，之后再没人补，App 一直报「插件还没处理这一项」）。
  // 改成用插件自己的 ctx 注册，并每秒看一眼 dshGo 换没换实例，换了就重新注册。
  let registered = []

  let lastLive = false

  // 上一次真正注册完成的时间。
  //
  // 原来这里是 `typeof registered?.isLive === 'function' ? registered.isLive() : false`，
  // 但 registered 是 installDshGo 返回的**注册项名数组**（形如
  // ['strip:purge-alert', 'panel:status']），数组上从来没有 isLive 方法
  // ——那行恒为 false，「还活着就别动它」这条分支一次都没走过。
  //
  // 结果是启动后 1s/3s/8s/20s 那四次补注册全都变成了「拆掉重装」。
  // 拆和装之间有个空档，App 正好在那时调 /runtime/purge-alert 就报
  // 「插件已停用或找不到」（实测 native-diag.log 里 56 秒内 rearm 了 7 次，
  // wasLive 全是 false）。
  //
  // 改成按时间窗判：刚装完就别再拆。窗口 25 秒盖住那四个补注册点，
  // 真正的桥接换实例由下一轮 rearm 处理，不靠这里反复拆。
  let armedAt = 0

  // 只按时间窗判：刚装完就别再拆。窗口盖住四个补注册点，避免「拆→装」空档
  // 让 App 报「插件已停用」。isLive 在这个桥接上实测恒为 false（日志 wasLive 从来没真过），
  // 不能拿它当「还活着」的依据，否则补注册点会每次都拆装。
  const rearm = (quiet = false) => {
    const live = registered.length > 0 && Date.now() - armedAt < 25_000
    // 还活着就别动它——重注册会让 App 取消订阅再重订，状态条会闪一下
    if (live) {
      lastLive = true
      return
    }
    // 先把新的一份装上，再去清旧的一份：
    // 旧版先 uninstall 再 install，中间有个空档——App 正好那时去取面板 view / 状态条，
    // 就会看到「破甲插件已消失」+ 刷新按钮（旧版每 5 分钟做一次 rearm，停在面板上会周期性碰上）。
    // 桥接 #remove 带 token 校验（见 /opt/dsh-go/.../native/core.js），旧 cleanup 的 token
    // 已被新注册顶掉，调它不会删新注册，所以可以安全地先装后卸。
    const prev = registered
    let next = []
    try {
      next = installDshGo(ctx, { ...deps, diag })
    } catch (error) {
      warn(`dsh-go 原生界面注册失败：${error?.message || error}`)
      return
    }
    registered = next
    armedAt = Date.now()
    try {
      uninstallDshGo(prev)
    } catch {
      /* 旧注册已经没了 */
    }
    // 周期补注册是常规动作，不写 diag——每 10 分钟一条会把日志刷满，
    // 真出问题时反而找不到重点。启动那次仍然记。
    if (!quiet) diag(home, { stage: 'rearm', registered, wasLive: lastLive })
  }

  // 首次注册必须同步在 apply 里做完：App 在引擎刚开始监听的那一刻就会拉插件清单，
  // 这里若延后（setTimeout 0 在插件加载期会被阻塞近 1 秒），App 就拉到一份「还没注册」
  // 的清单，把「插件已停用或找不到 /runtime/purge-alert」缓存住。
  rearm()

  // 但同步注册可能撞上桥接 scan() 的 2 秒清单缓存（加载期更早的插件扫描时本插件
  // 还没建好 fiber，缓存里没有它）→ 注册会被记 undeclared。桥接在 fiber 变 active
  // （internal/status）后会 markDirty，下一轮 scan 就能认出本插件；所以启动后头几拍
  // 再连续做几次「清空重装」（下面循环里的 0/150/500/1000/3000 毫秒点），在 App
  // 拉清单之前把这条告警清干净。
  let disposed = false
  const later = []

  // 引擎启动那一小段时间里，桥接服务会被换掉一次，把我们先前的注册一起带走
  // （实测：注册 339 毫秒后被清空，之后再没人补，App 一直报「插件还没处理这一项」）。
  // 没法便宜地判断服务有没有换实例——ctx.dshGo 每次访问都返回新代理——所以启动后
  // 在几个时间点各补一次动作，覆盖那段窗口：3 秒点做一次清空重装（见下面的
  // cleanRearm），其余点只 refresh 让 App 重拉清单。之后不再重复，免得反复触发 App 重拉清单。
  //
  // 句柄要留着：插件热重载/卸载后这些定时器还会到点触发，把注册重新装回已经作废的 ctx。
  // 启动后的一次「清空—重装」。
  //
  // 首次 rearm 是在 apply 里同步跑的，这时桥接的 manifest 扫描可能还没把本插件
  // 算进去（桥接按 mtime 缓存 package.json 解析，扫描结果还有缓存）。注册 strip 时
  // 桥接会记一条 undeclared:strips:purge-alert —— App 插件详情 → 原生界面显示
  // 「1 项有误：插件已停用或找不到 /runtime/purge-alert」，注册本身仍生效。
  // 桥接只在 #add 时「注册项数掉到 0 且曾经 stale」才 #resetHealth 清掉这些 issue，
  // 而每次 rearm 是「先装新再卸旧」，注册表从不掉到 0，那条 issue 就一直挂着。
  // 这里在启动 3 秒后做一次「卸到 0 → 再 rearm」：#remove 把注册表清空并置 stale，
  // 下一次 #add 触发 #resetHealth 清掉旧 issue；此时 loader 早已加载完本插件，
  // 扫描能查到声明，不会再记新的。卸载与重装在同一段同步代码里连做，没有可感知的空窗。
  // 清空重装：先注销到 0 再装回（触发桥接的 #resetHealth 清掉 undeclared 告警）。
  // 启动后 0/150/500/1000/3000 毫秒各做一次（覆盖桥接清单缓存 2 秒的过期窗口），
  // 之后只 refresh；周期看门狗每 10 分钟也用它（见文件末尾）。
  const rearmClean = () => {
    if (disposed) return
    try { uninstallDshGo(registered) } catch { /* 已经没了 */ }
    registered = []
    armedAt = 0
    rearm(true)
  }
  if (repairOn()) for (const delay of [0, 150, 500, 1_000, 3_000, 8_000, 20_000]) {
    // 前 5 个点（≤3 秒）做清空重装，覆盖桥接 2 秒清单缓存的过期窗口；
    // 之后两个点只 refresh，让 App 重拉清单。
    const t = setTimeout(() => {
      if (disposed) return
      if (delay <= 3_000) rearmClean()
      try {
        const live = typeof ctx?.get === 'function' ? ctx.get('dshGo', false) : null
        if (live && typeof live.refresh === 'function') live.refresh()
      } catch { /* 没有 refresh 就跳过 */ }
    }, delay)
    if (typeof t.unref === 'function') t.unref()
    later.push(t)
  }
  // 周期补注册的句柄。声明在 effect 之前——dispose 里要清它，而 effect 先于
  // 下面那个 setInterval 执行，晚声明会撞暂时性死区。
  let rearmer = null

  // 清理回调优先挂 ctx.effect：dshGo 桥实测没有 effect（bridgeKeys 里没有它），
  // 原来挂在 bridge 上等于没挂，disposed 永远是 false——热重载后旧定时器会在已作废的
  // ctx 上重新注册，日志里就是「cannot create effect on inactive context」。
  try {
    const effectHost = typeof ctx?.effect === 'function' ? ctx : bridge
    if (typeof effectHost.effect === 'function') {
      effectHost.effect(() => () => {
        disposed = true
        for (const t of later) clearTimeout(t)
        if (rearmer) clearInterval(rearmer)
        try {
          uninstallDshGo(registered)
        } catch {
          /* 已经没了 */
        }
      }, 'dsh-go-purge: native timers')
    }
  } catch {
    /* 没有 effect 就退化成「只靠 disposed 标志」 */
  }

  // 运行中注册被清掉（桥接 core 重建、插件层热重载、App 切后台再回来、引擎重连），
  // 原先只有启动那一次 rearm，丢了就再也没人补，表现是胶囊和面板突然消失、
  // App 报「插件已停用或找不到 /runtime/purge-alert」，只能重启引擎。
  //
  // 这里每 10 分钟做一次 rearmClean（卸到 0 再装回），不是空转的：
  // 桥接没有「你还认不认我的注册」这种查询（isLive 实测恒 false），只能定期重建兜底；
  // 而旧版每 5 分钟的 rearm(true) 是「先装新再卸旧」，注册表从不掉到 0，
  // 桥接的 #resetHealth（#add 时「注册数掉回 0 且曾 stale」才清）永远不触发，
  // 启动时记下的 undeclared 告警会一直挂着。改成卸到 0 再装回，补注册和清告警一起做。
  // 代价是每 10 分钟有一瞬间的拆装；卸与装在同一段同步代码里连做，App 请求插不进来，
  // 状态条正常时是空串也看不到闪；真丢了最迟 10 分钟内自己回来。
  if (repairOn()) {
    rearmer = setInterval(() => {
      if (disposed) return
      try {
        rearmClean()
      } catch {
        /* 下一轮再试 */
      }
    }, 600_000)
    if (typeof rearmer.unref === 'function') rearmer.unref()
  }

  diag(home, { stage: 'done', registered })

  return true
}
