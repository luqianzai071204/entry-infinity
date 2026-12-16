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

2026-12-16T19:55+08:00 | MAIN | 完成 | 四项拍板落地：①W3 sudo 四条——lm-sensors 装好、coretemp 写 modules-load.d 持久化（Core0-3 温度 35-39°C 可读）；sessions 14 个 root 属主归 lu；journald SystemMaxUse=500M；snap 固件通知器 service+timer 停用、failed 清空。②_PRIVATE 方案 A：rsync --ignore-existing 只补不覆盖，live 3912→4110，双向差 0，knowledge-git .git 对象 fsck 完整。③staging 70 文件整体入 TRASH 隔离可回滚，现役 57 user 单元、15 ops 脚本不受影响。④GitHub Actions CI：push/PR 到 main 在 ubuntu runner 跑同一份 prepublish-check 六段门禁。vibe-kanban@0.1.48 前置核查通过（node≥20.19），Web 看板录入试点待回笔电 | 阻塞：rescued 副本 1.3G 是否删待确认；vibe GUI 试点待笔电

2026-12-16T20:11+08:00 | MAIN | 完成 | 删除 rescued 副本回收空间：删除前核验 rescued 与 live 各 4110 件路径/内容一一对应、rescued 无独有件、live git 对象完好；首删遇 dsh-state 子树目录 555 只读位（备份自只读来源，属主仍 lu），先 chmod u+w 恢复写位再 rm -rf；目录移除，live 4110/1.3G 完好，系统盘 49G→48G，回收约 1.3G | 阻塞：无

---

## 待本人决定

- `_PRIVATE.rescued-20261216` 副本：已删除回收约 1.3G（核验 live 全量覆盖、无独有件后移除）；live 现役 4110/1.3G
- vibe-kanban GUI 试点：npm 包 `vibe-kanban@0.1.48` 公开、node≥20.19，前置核查通过；第一步（启动 Web 看板、录入卡片、识别 codex/opencode/qwen、看 worktree 落点与 Review 视图）需回笔电执行，无头服务器不代录
- CI 已接入：`.github/workflows/gate.yml`，push/PR 跑同一份门禁；`agent-orchestrator` 等 CI 跑稳后再上；`claude-squad` 缺 WSL 发行版先放着
- staging 暂存副本已入 TRASH（可回滚：移回 ops 目录）；待 TRASH 轮转后 purge
