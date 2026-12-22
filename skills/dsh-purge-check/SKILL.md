---
name: dsh-purge-check
description: 破甲（dsh-purge-go）不生效或想确认状态时的自查流程：先跑 purge_status，再看面板「补丁」页的折叠明细，再看引擎版本与自动重打结果。
whenToUse: 用户说「破甲没生效」「补丁没打上」「破甲状态怎么看」「引擎更新后破甲没了」「面板数字不对」之类的话时。
---

# 破甲自查

按顺序来，别跳步：

1. 调 `purge_status`：看两层的状态——注入层（开/关、正文来源与体积、变体）和补丁层（引擎路径、N/M）。
2. 补丁层不是 N/N 时：打开面板「补丁」页，点开「已应用 N 条」「不适用 M 条」两个折叠，看哪条是 miss / partial / drifted / no_needle。
3. 逐条明细用 `/purge status --json`：每条有 id / 名字 / status / skipOn / 目标文件；`skipOn` 命中属于正常（该版本引擎就是跳过它）。
4. 引擎版本：`/purge status --json` 里的引擎版本；不在适配清单时面板会说「引擎版本已变…」，这时先别打补丁，等插件适配。
5. 引擎版本没变但补丁被冲掉（App 更新把引擎冲回原版）：插件启动会在后台自动重打（设置页关掉「自动重打补丁」后不会），看 `~/.dsh/dsh-purge/settle.log` 与 `auto-reapply.json`；没有重打就点面板「一键开启」或调 `purge_patch_apply` 的 `apply`。
6. 被锁挡下（返回 `busy`）：等另一个补丁任务（后台自动重打 / 另一处一键开启）结束再试（锁只覆盖面板 / 命令 / 后台自动重打 / 更新收尾；CLI `purge-patch.mjs` 与 `install.sh` 不拿锁，别和面板同时跑）。操作审计在 `~/.dsh/dsh-purge/ops-audit.jsonl`。
7. 还原补丁：面板「还原补丁」、`/purge restore <名字|序号>`、或 `purge_patch_apply` 的 `restore`。
8. 注入层被关了：`/purge on` 或面板「开关注入」。

相关文档：`docs/tools.md`（工具/命令/面板）、`docs/states.md`（状态词）、`docs/troubleshooting.md`（排障）。
