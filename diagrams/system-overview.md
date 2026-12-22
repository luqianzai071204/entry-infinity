# 系统总览

```mermaid
flowchart LR
    subgraph C["客户端"]
        CY["Cygnus Android"]
        API["其他调用方<br/>脚本 / 自动化"]
    end

    subgraph P["平台逻辑层"]
        POL["Polaris<br/>准入与执行门禁"]
        VEG["Vega<br/>档案与检索"]
        KLI["Klio<br/>过程账本"]
    end

    subgraph R["运行与数据"]
        RAW["原始档案"]
        IDX["索引"]
        EXEC["受控执行环境"]
        EXT["外部服务"]
    end

    CY -->|HTTPS| POL
    API -->|契约| POL
    POL -->|授权后检索| VEG
    POL -->|授权后动作| EXEC
    EXEC -->|按授权访问| EXT
    VEG --> RAW
    VEG --> IDX
    POL -.->|准入/拒绝事件| KLI
    VEG -.->|检索事件与引用| KLI
    EXEC -.->|执行结果| KLI
    KLI -.->|复盘 / 审计| POL
```

**读图要点**

- 调用方不直接连 Vega 的索引或执行环境；Polaris 是动作入口。
- Vega 负责“依据”，Klio 负责“过程”，两者分开可避免把审计数据混进业务档案。
- 虚线表示事件写入/复盘读取，不表示强同步依赖；实际投递语义按实现与规格验证。
