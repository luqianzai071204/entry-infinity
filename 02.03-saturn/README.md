# 02.03-saturn · Agent 准入门控

> 分类号 **02.03** · Saturn 土星 · 服务　｜　规范见 [../04.01-vesta/CLASSIFICATION.md](../04.01-vesta/CLASSIFICATION.md)

Agent 准入门控网关（agent-gate.mjs）。

## 这是什么

**Agent 准入门控**：外部或本地 Agent 要调服务前先过这道闸。管的是"谁能进、能调什么、调了多少次"，不是业务逻辑本身。

## 结构

- `agent-gate.mjs` — 单文件网关：准入校验、转发、限流/计次。
- 无依赖包、无构建步骤。

体量：2 个文件 / 20K。

## 怎么跑

```bash
node agent-gate.mjs
```

监听地址与准入凭据由环境变量注入，源码内不含明文。

## 数据与凭据

- 准入令牌运行时读取，不入库。
- 计次/审计数据落服务侧，不随仓发布。

## 实测

2026-12-16，Node 22：`node --check agent-gate.mjs` **通过**。
未做端到端准入验证（需真实调用方与凭据）。

## 相关

- `02.01-jupiter` — 被门控的下游服务。
- `02.02-mercury` — 对话侧调用同样经此闸。
