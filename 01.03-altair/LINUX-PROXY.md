# Linux 侧代理链：谁在换节点，谁只是开关

Windows 那套 `*.ps1`（clash-guard / sysproxy-restore / route-menu / sub-update）管的是 Windows 的
系统代理与 TUN 分流，**在 Linux 机器上一行都不跑**。Linux 这边是另一条链，分工如下：

```
机场订阅 ──(ei-sub, 每天 04:12)──> base.yaml(只有 proxies/proxy-groups)
                                        │
               override.yaml(手写 dns / 组 / rules) ──(merge.py)──> config.merged.yaml
                                        │                              │
                                        └──────── mihomo.service ──────┘  (读 merged，监听 127.0.0.1:7890)
```

## 谁负责"自动换代理"

| 层 | 组件 | 会不会自动换 |
| --- | --- | --- |
| 节点选择 | `type: url-test` 组（`自动选择`，interval 300s） | **会**，按 204 测速挑最快的 |
| 节点故障 | `type: fallback` 组（`稳` = 自动选择 + 台湾锁） | **会**，当前节点连续失败就切下一个 |
| 规则指向 | rules 里的组名 | 只要 rules 指向 fallback/url-test 组，换节点就是透明的 |
| 手动选组 | `type: select` 组（`飞鸟云` / `临时`） | **不会**，选过哪个就一直钉在哪个，节点死了也不动 |
| shell 开关 | `proxyon` / `proxyoff` | 不换，只给当前 shell 导 `http_proxy`，systemd 服务不继承 |

结论：**rules 必须指向 `稳`（fallback）而不是 `飞鸟云`（select）**。曾经 381 条规则全指向
`飞鸟云`，而这个 select 组被手动选到某个「临时」节点上，节点挂了之后：
Google 仍通（走的是别的组），GitHub 全 000，订阅更新验证直接判死并回滚 —— 表现就是
"订阅明明更新了，却像没生效"。

## 订阅更新为什么会"失败得没头没尾"

`ei-sub update` 的旧实现有两个坑，2026-12-19 已修：

1. **直连优先**：先直连 40 秒再试代理。机场域名都在 Cloudflare 上且被墙，直连必死；更糟的是
   这些域名是双栈，本机没有全局 IPv6 路由，Python/curl 先试 AAAA 会白等到超时。
   现在：`curl -4` 走本机 7890 优先，连试 3 次（节点失败后 mihomo 才会换节点，一次定生死没意义），
   再退直连 v4，最后才 urllib。
2. **失败只有一句话**：原来只写「订阅下载失败」。现在每次尝试都记 `第N次 通道 -> 状态码 字节数`，
   一眼能看出是 TLS 被断（`SSL_ERROR_SYSCALL`）、超时，还是返回了非订阅内容。

另外补了 `ei-sub apply <url>`：跳过面板发现与登录，直接用给定订阅地址走「重建 base.yaml →
校验 → mihomo 热重载 → 验证 google/github → 失败回滚」的完整流程，便于手工救急。

## 心跳要盯的三件事

以前心跳只看索引和磁盘，`ei-sub` 从 04:16 起连续失败，心跳依然报「干净」。现在补上：

- 代理**实测**（不是只看 unit 是否 active）：`curl -x 127.0.0.1:7890 http://www.gstatic.com/generate_204`
- `ei-sub` 上次 `Result` / 退出码
- 失败的 user 单元清单

## 排障顺序

```sh
systemctl --user is-active mihomo                    # 内核活着不等于能出网
curl -x 127.0.0.1:7890 -o /dev/null -w '%{http_code}\n' http://www.gstatic.com/generate_204
curl -s 127.0.0.1:9090/proxies/稳 | jq -r .now       # 当前实际出口
journalctl --user -u ei-sub -n 30 --no-pager         # 每次尝试的状态码
tail -3 ~/network-router/state/history.jsonl         # 真正应用过的订阅指纹
```
