---
name: dsh-purge-features
description: 破甲（dsh-purge-go）新功能速查：流式拒答拦截、输入归一化、拒答记忆升档、CoT 控制、多通道注入、出口守卫、失败自动重试、题材分类扩展、评测探针、预设。
whenToUse: 用户问「破甲新加了什么」「流式拦截怎么关」「题材分类怎么开」「/purge validate」之类的话时。
---

# 破甲新功能速查（2026-12-31）

完整说明见 `docs/features.md`。要点：

- 开关都在 `state.json` 白名单：`streamRetry` / `inputNorm` / `refusalMemory` / `injectChannel` / `outputGuard` / `requestRetry`；config 里同名项是硬开关（`injectChannel` 例外：config 只是默认值、state 优先）。面板「设置」页共 12 个开关（多通道注入：开 = both、关 = system）。
- `/purge validate`：本地体检（注入/补丁/版本/新开关），不发请求。
- `/purge cat list|on|off <id>`：题材分类 16 条（4 默认开 + 12 按需）。
- 流式拒答拦截在 `llm/stream`：命中硬拒掐流重采样（≤2 次），全败回放；与轮末 `recover` 共用活动锁。
- CoT 控制默认只补 `reasoningEffort: low`（不指定才补），maxTokens 默认不抬；模型不支持时自动回退原参数并记住。
- 失败自动重试（`agent/request-error`）：临时性失败返回 retry，每（会话, turn, step）最多 2 次；state 字段 `requestRetry`。