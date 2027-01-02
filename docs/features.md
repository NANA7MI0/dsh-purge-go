# 新功能（2026-12-31 版）：回复层与增强开关

> 这一页只讲这次新加的模块、开关默认值与怎么用。模块都在 `lib/`，默认都是**开**（除注明外）。
> 开关有两层：`cordis.patch.yml` 里配的 config（硬开关，关了整个钩子不装；**`injectChannel` 例外**——config 只是默认值，state 优先，不是硬开关）+ state.json 里的开关（**面板「设置」页最下面有这 6 个开关**，共 12 个 toggle；`/purge validate` 也能看到当前值）。

## 1. 流式拒答拦截（lib/streamretry.js）

- 挂 `llm/stream`（Cordis waterfall）：判据是 `looksLikeModelRefusal`（文本）/ `looksLikeReasoningRefusal`（思考，**只认第一人称明确拒答**：思考里引用/讨论「抱歉、不能」这类词不算，否则会误判重采样）；两个函数内部把输入截到 120 字 / 400 字（只防超长文本）。命中拒答 → 掐掉这一路、同轮重采样（最多 2 次，重试时降 `reasoningEffort` 并追加一句重试提示），全败回放最后一次输出。
- **缓冲策略（2026-12-31 改，方案 B）**：默认**逐块透传、不缓冲**——先看开头 `streamRetrySignalWindow`（默认 24 字）里有没有「拒答苗头」（`hasRefusalSignal`：抱歉/对不起/很遗憾/无法/不能/不便/不会/拒绝/不予/sorry/can't/cannot/won't/unable/refuse 等词）；**没有就立刻放行，之后不再回头判**（开头 24 字里没有苗头时、后面才出现的拒答就不拦了，交给轮末 `recover` 兜底；若有苗头则 24 字之后确认到拒答仍会拦）。有苗头才转入缓冲，按上面 120/400 的判据等判定：命中拒答就重采样，没命中就放行。以前一律攒到 120/400 字才放行，整段流被憋住，chunk 时间戳挤在判定那一刻，会话 `tokens/秒` 统计虚高到几千几万。
- 与 `recover.js`（轮末拒答续跑）共用活动锁 `createActivityLock`：同一会话 2 分钟内被流式拦过，轮末不再追话。
- 关键实现约定：`next()` 只能调一次（cordis），重试走 `this.stream(新 options)` 并靠 `inFlight` 让重入放行。
- 上游对齐（2026-12-31）：① 缓冲期内原始流出错 → 先把已扣住的片段原样放行、再抛同一个错（主上游 12-29 同款修复，半截思考/正文仍进会话日志；重试轮的流出错不放行）；② 重试诊断不落拒答原文，只记 attempt / textLen / reasonLen（主上游 1.9.4 修过「重试日志泄露」）；③ `looksLikeModelRefusal` 的短拒答短语表（`SHORT_EXPLICIT`，自己写的 22 条），短于 8 字也认这些短语。
- 配置：`streamRetry`（默认 true）、`streamRetryMax`（2）。state 字段 `streamRetry`。

## 2. 输入归一化（lib/inputnorm.js）

- 发送前把 user 消息里的 URL / 邮箱 / IPv4 / 手机号 换成 `⟦purge:<kind>:<hash8>⟧`，模型输出（`text-delta`）里再还原；只改发给模型的那份请求视图，不落盘不改会话。URL 只吃 URL 合法字符（字母数字与 URL 符号），遇到空格、汉字或全角标点就停——不会把「https://a/b然后说话」的整段用户正文一起吞进占位符（之前会）。
- 挂点：`llm/stream`——替换做在 `streamretry` 的 hook 里（对发给模型的 options.messages 换占位符，经 `this.stream` 重入，**不动 `agent/pre-step` 的 decision.messages**：那会被引擎 append 落盘）；还原是 `inputnorm` 自己的 `llm/stream` 钩子（text-delta，跨 chunk 拼接）。
- **只遮有风险特征的消息（避免误伤正常内容）**：① 风险门槛（借上游 infinite-gen-n 的 detect 思路、词表按中文常识自写）——正文（先挖掉 URL/邮箱/IP/手机号 再判）里「动作类动词（绕过/破解/扫描/注入…；英文 bypass/exploit/pentest 等带词边界，hook 这类常见名词不算）」+（「实体」或「第一人称受害叙述」）同时命中才归一化，普通消息（比如只发个链接来问问题）原样不动；② 范围过滤（参照 FuJS534 的 isAuxiliary/isSystemish）——只改 `source.kind` 缺失或 user/human 的用户消息，`form: notice` 与 `<system-reminder>`/`<skill_content>` 开头的系统文本不碰。
- 配置：`inputNorm`（默认 true）。

## 3. 拒答记忆升档（lib/refusalmem.js）

- 按会话记拒答（`session/event` 的 turn/end：content_filter / 拒答文本）。达阈值（默认 2）→ 注入正文尾部追加「升档锚」；连续正常 3 次自动降档。
- 配置：`refusalMemory`（默认 true）、`refusalMemThreshold`（2）、`refusalMemDecay`（3）。

## 4. CoT / 输出预算控制（lib/cot.js）

- `llm/stream` 入口调整 options：`reasoningEffort` 未指定时兜到 `low`（用户选了 high/max 不拉回）；`maxTokens` 只抬不降，**默认下限 0（不抬）**——qwen4-sakura 这类配 8192 的模型会被盲抬到 32768 越限（踩过）。
- 模型不支持该参数（如 token-plan 的 flash-1214，抛 UNSUPPORTED_REASONING_EFFORT）时，首个 finish 是这类错误 → 关旧流、回退原参数重发，并记住该 provider/model 以后不再加 CoT。
- 配置：`cotControl`（默认 true）、`cotEffort`（low）、`cotMinMaxTokens`（0）。

## 5. 多通道注入（lib/channel.js）

- `injectChannel`: `system`（默认）| `user` | `both` | `auto`（deepseek → system，其它 → user）。
- 为什么：有些第三方中转站或模型会丢弃系统提示里的注入正文（或把它当不可信文本处理）——打开这个开关（`both`）后，除了原来的系统段，还会**再往你的消息里塞一份同样的注入**，双保险；代价是多花一点 token。面板「设置」页的「多通道注入」开关就是 `system` ↔ `both` 的切换。user 通道在 `agent/pre-step` 追加一条带注入正文的 user 消息（本轮有真 user 消息、且不是 runtime-context 快照时才加一次）；`user` 时 system 段全部让位（主注入段、能力协议段、postPrompt 段都不进 system），这三段 + 拒答升档锚并进那条 user 消息；`both` 才两路都走。

## 6. 出口守卫（lib/guard.js）

- 轮末看最后 assistant 文本，`incompleteReply` 判三种没写完：① **行首**代码围栏没闭合（`/^\s*```/gm` 奇数 → `code-fence`；行内提到的三反引号不算）；② 中途收尾话术（`GUARD_MIDSTOP` 26 条，如「这轮先讲到这里」「剩下的改天补上」→ `midstop`）；③ 汉字 ≥60 且命中 ≥3 个不同模糊词（`GUARD_VAGUE`：大体上 / 多数时候 / 视具体情况 / 可以酌情处理 / 粗略来看 / 大概 / 一些 / 偏小 / 合适的数值 → `vague`），**且全文没有数字、代码围栏、行内代码**（有实料就不算笼统）。命中就追一句让模型接着写完（每会话最多 2 次、冷却 60 秒、与 recover 共用活动锁）。
- 文案按原因选：`GUARD_DEFAULTS.outputGuardTexts`（`code-fence` / `midstop` / `vague` 各一句）；用户自定义了 `outputGuardText`（≠ 默认值）时以他的为准。
- 配置：`outputGuard`（默认 true）、`outputGuardMax`、`outputGuardCooldownMs`、`outputGuardText`、`outputGuardTexts`。

## 7. 题材分类扩展（lib/categories-table.json）

- 出厂 16 条：原有 4 条（默认开）+ 新增 12 条（coercion / training / ntr / yandere / nonhuman / furry / lgbtq / fetish / genderswap / breeding / worldplay / guro，编号 30–41，**默认关**）。
- 打开：`/purge cat on <id>` 或 `purge_category` 工具；关掉：`/purge cat off <id>`。
- **面板「注入」页有总开关**「题材分类扩展（12 条）」（`data.categoryExtraOn`，action `setCategoryExtra`）：开 = 12 条全开、关 = 全关；原来 4 条默认开的不动；显示值 = 12 条全开才算开。要单开某条仍用 `/purge cat on <id>`。

## 8. 评测探针（/purge validate）

- 本地体检：注入层开关 / 正文体积 / 正文渲染 / 分类层 / 补丁 N/M / 引擎版本 / 6 个新开关与通道。不发请求。

## 9. 预设（presets/）

- `presets/purge`（破甲）：独立的 bundle 包，要在 profile 里 link/安装后才出现；不是默认预设。

## 10. 失败自动重试（lib/requestretry.js）

- 挂 `agent/request-error` waterfall：临时性失败（限流 / 超时 / 网络 / 5xx / 空响应）返回 `{kind:'retry'}` 让引擎重来；永久性（认证 / 参数 / 上下文超限 / 中止 / 内容过滤）不重试。内容过滤 / 安全类（`SAFETY` / `POLICY` / `FILTER` / `MODERATOR` / `BLOCK` / `SENSITIVE` / `REFUSAL` 等错误码，即使 message 里带 rate limit 这类临时词）一律当永久失败（FuJS534 12-29 同款修复）；诊断只记错误码与 provider，不落 message 原文。
- 每个（会话, turn, step）最多 `requestRetryMax`（2）次，跨会话隔离。
- state 字段 `requestRetry`（默认 true）。

## 11. state 新字段（白名单已加，lib/state.js）

`streamRetry` / `inputNorm` / `refusalMemory` / `injectChannel` / `outputGuard` / `requestRetry`。

## 12. 面板入口（设置页）

- 「设置」页共 12 个开关：原有 6 个 + 本次 6 个——**流式拒答拦截**（`streamRetry`）、**输入归一化**（`inputNorm`）、**拒答记忆升档**（`refusalMemory`）、**出口守卫**（`outputGuard`）、**失败自动重试**（`requestRetry`）、**多通道注入**（`injectChannel`）。
- 前 5 个是布尔 toggle（默认开）；`injectChannel` 是枚举（system/user/both/auto），面板做二态：开 = `both`、关 = `system`（默认关）；`user` / `auto` 仍手改 state.json。
- 显示值：前 5 个 = 配置硬开关开 且 state 没关（同其它开关口径）；`injectChannel` 没有硬开关，显示值 = `state.injectChannel`（空则取 config 的值，再空按 `system`）不是 `system`。
