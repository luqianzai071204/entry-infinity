# 02.02-mercury · EI Chat 服务端与 CLI 桥

> 分类号 **02.02** · Mercury 水星 · 服务　｜　规范见 [../04.01-vesta/CLASSIFICATION.md](../04.01-vesta/CLASSIFICATION.md)

EI Chat 服务端与 CLI 桥接（ei-chat.mjs、ei-cli-bridge.mjs）。

## 这是什么

EI Chat 的**服务端与 CLI 桥接**两个文件：`ei-chat.mjs` 负责对话接口，`ei-cli-bridge.mjs` 把本地 CLI（含 DSH）包成可被对话侧调用的通道。是"人和命令行之间的那层壳"。

## 结构

- `ei-chat.mjs` — 对话接口：收消息、调 provider、回流。
- `ei-cli-bridge.mjs` — CLI 桥接：子进程管理、输入输出转接、超时与退出处理。
- 无依赖包、无构建步骤，纯 ESM 单文件，直接 `node` 跑。

体量：3 个文件 / 76K。

## 怎么跑

```bash
node ei-chat.mjs          # 对话接口
node ei-cli-bridge.mjs    # CLI 桥接
```

端口与令牌走环境变量，不在源码里写死。

## 数据与凭据

- 无内置密钥；provider 密钥与 CLI 路径由运行环境注入。
- 会话落盘在服务侧数据目录，不入库；本仓只有两个源码文件。

## 实测

2026-12-16，Node 22：

- `node --check` 两个文件：**均通过**。
- 服务侧以系统级 systemd 单元常驻运行，未在仓内复跑对话链路（需要 provider 凭据与运行态数据）。

## 相关

- `02.01-jupiter` — 同源网关，v2 侧的会话/附件注册表在这里。
- `01.02-vega` — PDLM 作为对话侧可调的检索工具。
