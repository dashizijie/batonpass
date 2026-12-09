# TASK 2026-01-08-refund-flow

- 目标：退款改异步任务 + 重试
- 范围：`src/payment/`，不动 `src/search/`
- 创建：2026-01-08
- 状态：D3
- codeBaseline：B001（复核于 2026-01-08；复核方式：通读 2 个文件）
- 关联模块卡：`docs/cards/订单模块.md`

## 续接区

- 当前阶段：D3
- 当前有效状态：退款走异步任务，`RetryPolicy.ts` 重试 3 次、退避 1s/4s/16s；超过 24h 转人工队列。
- 已定结论（可直接用）：
  1. 幂等靠 `refundId()` 的 `rf_` 前缀 + 唯一索引
  2. 回调失败不回滚订单，只标记待核
- 已作废结论（禁止复用）：~~退款走同步 RPC~~（2026-01-06 / 上游超时率 3% / 对比测试推翻）
- 待用户决策：人工队列要不要单独建表
- 下一步第一个动作：`src/payment/RetryPolicy.ts#nextDelay()` 加第 4 次退避
- 上次更新：2026-01-08 15:20

## 事实卡

### F-01 重试上限写死在常量里

- 结论：`MAX_RETRY = 3`，第 4 次直接返回 -1
- 证据：`src/payment/RetryPolicy.ts#nextDelay()`
- 等级：已证实
- 影响：改上限要同步 `settings.json` 的 `retry.maxAttempts`
- 待办：无

## 迭代日志

- v01 2026-01-08 · 异步任务 + 3 次退避落地 · 同步 RPC 超时率过高
