# Polaris：动作门禁

```mermaid
flowchart LR
    REQ["动作请求<br/>查询 / 读取 / 写入 / 外部调用"] --> SCOPE["能力与范围检查"]
    SCOPE -->|不在范围| DENY["拒绝"]
    SCOPE -->|在范围| RISK{"需要显式授权?"}
    RISK -->|是| WAIT["等待用户或策略批准"]
    RISK -->|否| ALLOW["放行"]
    WAIT -->|批准| ALLOW
    WAIT -->|拒绝 / 超时| DENY
    ALLOW --> RUN["受控执行"]
    DENY --> OUT["返回原因"]
    RUN --> OUT2["返回结果"]
    ALLOW -.-> LOG[("Klio 记录决定")]
    DENY -.-> LOG
    RUN -.-> LOG2[("Klio 记录结果")]
```

**不变量**

- 默认拒绝；放行决定必须带范围和原因。
- 拒绝不是异常静默，而是可解释的返回，并留下账本事件。
- 模型生成的工具参数同样要过范围检查，不能因为“来自模型”而跳过门禁。
