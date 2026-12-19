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

## 节点"半死"：能测速通、真请求全 000（2026-12-19 晚）

现象：`mihomo` 是 `active`，组里节点的 `history` 显示 `delay: 108`（测速通过），
但 `curl -x 127.0.0.1:7890 https://github.com` 一律 `000`。原因是**测速探针本身不可信**：

- 组测速用的是 `http://www.gstatic.com/generate_204`（明文 HTTP）。mihomo 自己在日志里就警告：
  "It is recommended to use HTTPS for provider.health-check.url and group.url … 部分机场会劫持
  测速地址、且不兼容重复 HEAD 请求，用 HTTP 会得到假阴性/假阳性"。
- 于是「HTTP 探针通、HTTPS 实连不通」的节点会被 url-test 一直留在出口位置，fallback 也不会换，
  因为它们的判据都是那个失真的 HTTP 探针。

已改（`~/mihomo/override.yaml`，`proxy-groups` 段 3 处）：

```yaml
url: 'https://www.gstatic.com/generate_204'   # 原为 http://
interval: 120                                  # 原为 300
```

实测：重启后第 1 次 `gstatic=502 / github=000`（内核刚起、组还在探测），第 2、3 次稳定 `204 / 200`。
把间隔从 300 秒压到 120 秒，是为了让「节点在两次探测之间死掉」的窗口不超过 2 分钟。

## 兜底链（四道，缺一层就会"看起来没事"）

| 层 | 机制 | 触发条件 | 记录位置 |
|---|---|---|---|
| 组内 | `自动选择`=url-test / `稳`=fallback | 探针失败 | `curl -s 127.0.0.1:9090/proxies/稳` |
| 守护 | `ops/ei-link-guard.sh` → `restart-mihomo` | `7890` 实发请求非 200/204 | `ops/link-guard.log` 的 `proxy=` 字段 |
| 订阅 | `ei-sub.timer` 04:12 主跑 + 04:52 重试 | 同日第二次机会 | `journalctl --user -u ei-sub` |
| 通知 | 心跳 `net_block()` + `ei-alert` | 代理实测/订阅退出码/失败单元 | `service/state/status.json` |

要点：

- **`link-guard` 也会管代理了**：以前它只看 tunnel / dsh / pdlm / 公网入口；节点半死时这些可能
  全绿（尤其公网入口走 ECS）。现在先实测一次 `7890`，不通就 `systemctl --user restart mihomo`，
  并且这条优先级排在其它动作之前——代理断了，其它告警多半是它的下游症状。共享 600 秒冷却，
  不会和 tunnel 重启抢。
- **订阅定时器有了同夜第二次机会**：机场域名会轮换、TLS 会随机被断，04:12 失败一次就要等一整天，
  代价太大。现在 `OnCalendar` 两条（04:12、04:52），`RandomizedDelaySec` 从 20 分钟收到 6 分钟，
  避免重试被抖到五点半以后。
- **`getSubscribe` 不再一次定生死**：原来每个通道只试一次，实测同一域名下「登录刚成功、
  getSubscribe 直连一次 `TimeoutError`、代理一次 `RemoteDisconnected`」就退出码 4。
  现在 3 轮 × (代理, 直连)、每轮间隔 2 秒、每次记录异常名；多轮仍失败则退化为**沿用上次订阅地址**
  （token 很少变），把"面板接口抖动"和"真挂"分开。
- **心跳检查冷归档是否可达**：`~/cold-archive/20261219-summary-models` 指向备份盘，盘没挂载时软链会断。

## 一次完整实测（可复现）

```sh
~/.local/bin/ei-sub update
# 活面板: dgavac.462345.xyz → 登录成功 → 订阅地址 …/sub?token=…
# 第1次 代理/curl -> 200 40.2 KB → 86 个节点
# 订阅内容与上次一致（0bbb08f2449c…），跳过应用
echo $?          # 0
```

补充：`state/panel.txt` 钉住的面板如果连探测都打不通，`find_panel()` 会清空该记录，
下次直接从防失联网页重新发现，并打印「首选面板 X 已失效，改用 Y 并写回」。

## 人工查"机场是不是换域名了"

```sh
ei-sub domains
#   域名                          直连      代理
#   dgavac.462345.xyz            面板      面板       ← 首选
#   asfgasv.462345.xyz           面板      面板
#   vfdvcav.459236.xyz           ×         ×
```

两列都给是因为**两个方向会分别坏**：Cloudflare 双栈下直连可能卡在无 IPv6 路由，
代理方向可能被机场限流。只有一列等于只测了一半。

## "多久没成功"看时间戳，不看 systemd 的 Result

`state/last-ok.txt`（`2026-12-19T22:10:11 a3dd2c8ae754`）在每次链路真正跑通时刷新——
**包括"内容与上次一致、跳过应用"**，因为那也证明"面板→订阅→拉取"整条链是活的。
心跳 >36 小时未刷新就 WARN。`Result` 会被 `reset-failed` 洗掉，时间戳不会。
