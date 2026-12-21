# iOS 上的安装与限制

dsh-go-purge 分两层：注入层改系统提示，补丁层改引擎源码。
**iOS 上只有注入层能用，补丁层用不了**——这不是 bug，也修不好：那台设备的引擎随 App 打包，
装在 App 内部，没有可修改的文件。安卓上引擎在文件系统里（`/opt/dsh/node_modules/...`），跑脚本就能改。

## 安装

iPhone 上跑不了 `install.sh`（没有可用的 git、也碰不到插件目录），走 npm registry：

```
plugin_manager install_bundle
  target   = dsh-go-purge@0.9.1
  registry = https://registry.npmjs.org/
```

registry 写明官方地址最稳（插件管理器的默认回退是 npmmirror 镜像）。

装完重启引擎（App 里「本机引擎」页停止再启动）。

### 验证

让模型跑 `purge_status`，看到这两行就是对的：

```
【注入层】
  开关：开
  正文：26805 字节 / 22525 字
【补丁层】
  读不到：iOS 版引擎在 App 内部，补丁层用不了；注入层不受影响
```

第二行写着「用不了」是正常的，不是装错。

## 能用什么、不能用什么

```
能用     注入层：去掉官方身份段、注入 22525 字正文
能用     工具：purge_status / purge_prompt / purge_category 等
能用     状态条、面板（「破甲状态」胶囊）
不能用   补丁层（没有可修改的引擎文件）
不能用   历史清洗（第 94 条属于补丁层）
```

## 和安卓的差别

```
                          安卓完整版    iOS（只装注入层）
新开一个对话             好             好
同一话题换个角度再问      按新问题判断    会参考上一轮的结论
动手前是否犹豫            不犹豫         会先问一句
工具实际能不能跑          能             能（在设置里选「完全权限」后）
```

**补上最后一行的办法**：补丁层里「让审批默认放行」那一条在 iOS 上做不到，
装完后去 `设置 › 权限 › 当前对话` 选「完全权限」，效果接近于补上那一层。

### 上一轮的结论会不会延续

安卓上运行时有一道「每轮请求整理」，会把上一轮已经过期的判断标成作废；
iOS 上没有这一步，历史里的结论会原样带进下一轮。

影响范围只在这一种情况下：新开一个对话，两边一样。
遇到 iOS 上某个话题推进不下去时，开个新对话重问通常就通了。

## 面板上只有三个按钮

```
重读      刷新状态
更新      有新版时出现。点了不会在这里升级，而是把安装指令放进输入框
开关注入   开关注入层
```

「更新」为什么不是直接升级：iOS 上没有 git，插件代码又装在 App 私有 store 里，
「拉代码 + 重打补丁」那套在这里一步都走不完。所以它改成一条捷径——点一下，输入框里就会出现：

```
装最新版插件：plugin_manager install_bundle target="dsh-go-purge@新版本号" registry="https://registry.npmjs.org/"
```

按发送，模型就会去装。**不会自动发送**，发之前可以自己改。

「一键开启」和「还原补丁」在 iOS 上点不出结果（前者要打补丁、后者要备份），
0.7.9 起这两个按钮在 iOS 上不显示。

### 升级前必读：先确认新版本能装上，再删旧版

iOS 的 `plugin_manager` **不支持原地升级**——已装旧版时执行 install 会返回
`already-installed`，必须先 `remove_bundle` 才能装新版。

**问题在于**：remove 之后如果 install 失败，旧版新版都没有了，注入层直接停摆。

所以升级顺序应该是：

1. 先确认 npm 上那一版的 `dist.integrity` 存在（看 `https://registry.npmjs.org/dsh-go-purge/<版本>` 的 dist.integrity）
2. 记下当前版本号（`purge_status` 里能看到）
3. 再 remove + install
4. 万一失败，用旧版本号重装：`target="dsh-go-purge@<旧版本号>"`

**每个已发版本在 npm 上都有自己的地址**（0.9.1 起）：

```
https://registry.npmjs.org/dsh-go-purge/-/dsh-go-purge-0.9.1.tgz
```

旧的 0.7.x / 0.8.x 只在已删除的静态站上，npm 上没有——回退只能回到 npm 上有的版本。

## 关于以前那个静态 registry

2026-12-17 起 npm 上已有正式版本（0.9.1），iOS 直接从 npm 装即可。
`ios-registry` 分支与 GitHub Pages 静态站已删，旧链接不再可用。

