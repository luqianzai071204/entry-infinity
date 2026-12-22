# Klio：过程账本

```mermaid
sequenceDiagram
    autonumber
    participant C as 调用方
    participant P as Polaris
    participant T as 受控执行 / Vega
    participant K as Klio

    C->>P: 请求（request_id）
    P->>K: 记录准入决定
    alt 被拒绝
        P-->>C: 拒绝原因
        P->>K: 记录拒绝事件
    else 放行
        P->>T: 执行 / 检索
        T-->>P: 结果与引用
        P->>K: 记录结果（trace_id 关联）
        P-->>C: 返回结果
    end
```

**不变量**

1. 追加写：业务路径不修改历史事件。
2. 可校验：关键事件串联哈希链，周期性对账能发现断链/篡改。
3. 可关联：`request_id` / `trace_id` 能把准入、执行、检索引用串起来复盘。
4. 不反向影响业务：账本用于复盘与审计，不直接修改档案或覆盖业务数据。
