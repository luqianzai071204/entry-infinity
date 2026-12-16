# 窗口台账

只追加，不改历史。每行格式：

```
时间 | 窗口 | 完成|未完成 | 一句话结果 | 阻塞
```

---

2026-12-16T16:40+08:00 | MAIN | 完成 | 交接清单 W1–W5 就绪；本机清理已完成（磁盘 72G→57G，TRASH 25G→823M）；云端 sshd 已统一为密钥登录 | 无

2026-12-16T17:10+08:00 | MAIN | 完成 | 更正 W4：编排层改判到笔电（i7-11800H 8C/16T / 23.7G，已装 codex+opencode+qwen）；服务器只承载运行态 | 无

2026-12-16T16:58+08:00 | W1 | 完成 | Phase A：三仓先落账；00-canopus→05.01-canopus、02-polaris→01.01-polaris、12-clio→05.02-klio；2 常驻单元 active，6 oneshot 退出码 0，failed 仅原有 snap 通知器；软链桥 3 条未删，待 Phase B 清债 | 阻塞：无

2026-12-16T17:15+08:00 | W2 | 完成 | 云端流量可观测：9 个业务单元开 IPAccounting；units 账本每 5 分钟追加一行；突增告警 timer 30min 已测通（默认阈值 2GiB，测试记录留档）；日报重启感知、无负数（12-15 eth0_tx 11.67GiB/pub_tx 9.42GiB；12-10 eth0_tx 10.08GiB）；7890 误报由 error 降 info。12-15 那 9.32G 仍查不到具体进程，但从今往后可按单元归因 | 阻塞：无

2026-12-16T17:18+08:00 | W3 | 未完成 | 非 sudo 部分已做：A dsh 空转诊断（12 线程/35 fd 无泄漏，事件循环 ep_poll 轮询疑似，不改 dsh 码）；B 备份演练：五云端包全 OK（home 46344/var 33709/srv 6138/root 1367/dsh-migrate 22000 条目），ei-local 快照 canopus 123820、clio 420 文件抽样可读；C 内存核实：DDR3 2 槽现 8GB、上限 16GB，可上两条 8GB DDR3(L)1600 SO-DIMM，勿买 REG ECC 服务器条。sudo 四条待 tailscale 接入：lm-sensors、14 个 root 属主 sessions 归 lu、journald 限 500M、disable snap 通知器 | 阻塞：tailscale 未通

2026-12-16T17:23+08:00 | W5 | 完成 | 文档与仓库收尾：CLASSIFICATION 三处状态改「已迁移」并换实测值（8 用户单元、385 文件），对照表补三行；五云端包验包全 OK 后 rsync 搬备份盘（home 3.75G / var 2.73G / dsh-migrate 1.29G / root 227M / srv 262M），源 raw 已空，系统盘 57G→49G、备份盘 31G→39G；staging 暂存副本 diff 已盘：28 个单元不同，全部为旧分类号路径 + ${HOME} 写法滞后，无功能实质差异；仅现役多 backup-20261215、default/timers.target.wants、两个 xdg-desktop-portal 系统服务；删除待拍板；commit 61a0110，pre-push 门禁 C 段初拦 handoff 真实路径/IP，已换 ${HOME}/${EI_CLOUD_HOST} 占位符，门禁六段全绿 | 阻塞：_PRIVATE 方案待选；staging 删除待批；W3 sudo 四条待 tailscale

---

## 待本人决定

- `_PRIVATE` 合并方案：A 只补 .git（推荐）/ B 全量覆盖 / C 保留两份 → 见 `W5-文档与仓库收尾.md` 第 3 条
- 是否试 `npx vibe-kanban`（零安装）→ 见 `W4-AI编排选型.md`
- 是否给仓库接 GitHub CI（`agent-orchestrator` 的前置）→ 见 `W4-AI编排选型.md`
- `publish-staging-20261216/` 暂存副本整体删除（diff 已盘：28 单元全为旧路径/写法滞后，无功能差异）→ 现役 `~/.config/systemd/user/` 为唯一真相
