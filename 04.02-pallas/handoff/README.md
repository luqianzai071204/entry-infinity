# 多窗口交接清单 · 2026-12-16

这份目录是**给多个并行窗口用的任务书**。每个窗口拿一个 `W*.md`，从「开窗第一句」那段开始读，不要读别人的。
`README.md` 只给你（主机主窗口）看总账。

## 一、为什么拆窗口

单窗口顺序做会出现两类浪费：一是长任务把上下文吃光，二是需要独占的操作（目录改名）被别的窗口踩进来。
所以拆成「一个独占窗口 + 若干只读/远端窗口」，靠文件锁和台账解耦，不靠自觉。

## 二、五个窗口

| 窗口 | 任务书 | 能否并行 | 谁来执行 | 预计 |
|---|---|---|---|---|
| W1 | `W1-dir-rename.md` | **独占，不许并行** | 任意窗口，但必须整段跑完 | 60–90 分钟 |
| W2 | `W2-cloud-traffic.md` | 可与 W1 并行（改的是云端，不碰本机文件） | 任意窗口，需云端 root | 40 分钟 |
| W3 | `W3-local-fill.md` | 等 tailscale 通再做 | 需本机 sudo | 20 分钟 |
| W4 | `W4-orchestration.md` | 完全独立，纯调研 | 任意窗口 | 30 分钟 |
| W5 | `W5-docs-wrapup.md` | **必须在 W1 之后** | 任意窗口 | 30 分钟 |

依赖只有两条，别搞复杂：

```
W1 ──→ W5        （W5 改的文件，W1 会改路径）
W3 ←── tailscale 通了才开
W2、W4 随时可开
```

## 三、并发纪律（三条，违反了就会互相毁）

**1. 写锁。** 任何要改 `${HOME}` 下文件的窗口，开工前先抢锁：

```bash
LOCK=${HOME}/projects/entry-infinity/04.02-pallas/handoff/.LOCK
if mkdir "$LOCK" 2>/dev/null; then echo "拿到锁：$(basename $PWD)"; else echo "锁被占用：$(cat $LOCK/owner 2>/dev/null)，停手"; fi
echo "W1 / $(date -Is)" > "$LOCK/owner"      # 抢到锁才写这行
rmdir "$LOCK"                                 # 收工必删，哪怕中途失败
```

抢不到就等着，或者只做只读任务。**改名窗口跑的时候，其他窗口一律不许改 `${HOME}` 下任何文件**，包括文档。

**2. 台账。** 每个窗口收工时往 `STATUS.md` 追加一行，格式固定：

```
2026-12-16T17:00+08:00 | W1 | 完成 | 8/8 单元 active，软链桥就位 | 阻塞：无
```

不许写「基本完成」「大致好了」。要么 `完成`，要么 `未完成` + 卡在哪一步。

**3. 提交身份。** 这台机器的 git 全局身份没配，任何 commit 用：

```bash
git -c user.name=lu -c user.email=luqianzai071204@users.noreply.github.com commit -m "..."
```

推之前必须过门禁：`bash ../../04.02-pallas/tools/prepublish-check.sh`（从仓库根跑，exit 0 才许推）。

## 四、所有窗口共享的硬边界

- **不删任何东西**。要删先出花名册写进 `STATUS.md`，等本人过目。
- **不动 TRASH 里的历史路径**（`00-canopus/TRASH/`）。那是考古现场，改名窗口跳过它。
- **不改云端 sshd / 防火墙**：2026-12-16 已修完并验证，别再动。
- **不装新的常驻服务**（除非任务书明写）。这台机器 8G 内存，`dsh` 已经常驻吃 44% 单核。
- **`_PRIVATE` 相关不碰**：`${HOME}/private-vault/_PRIVATE.rescued-20261216` 等人拍板，见 W5。

## 五、当前状态（本人填）

| 窗口 | 状态 | 时间 | 备注 |
|---|---|---|---|
| W1 | 未开始 | | |
| W2 | 未开始 | | |
| W3 | 等待 tailscale | | |
| W4 | 未开始 | | |
| W5 | 未开始 | | |

## 六、背景事实（只列会用到、不列已过时的）

- 本机 `lu-All-Series`，Ubuntu 24.04，i5-4460S / 8G / 两块 SSD：`sda2` 116G（已用 57G，52%）、`sdb1` 110G 挂 `/media/lu/EI-BACKUP`（31G）。
- 仓库 `${HOME}/projects/entry-infinity`（git，main，远端已通），运行仓 `${HOME}/entry-infinity`（非 git）。
- 云端 `${EI_CLOUD_HOST}`，本机 `~/.ssh/id_ed25519` 可 root 直连（`ssh -o BatchMode=yes root@${EI_CLOUD_HOST}` 通）。
- 分类规范权威文件：`04.01-vesta/CLASSIFICATION.md`（v2.0）。**改号、改名一律以它为准**，不要另立说法。
- 20 个用户 timer 目前全 success；系统级失败单元 0；用户级唯一失败是 `snap.firmware-updater.firmware-notifier.service`（W3 处理）。
- **两台机器分工**：笔电（ASUS TUF F15，i7-11800H 8C/16T / 23.7G / Win11，已装 codex、opencode、qwen）负责编排、编码、文档；`lu-All-Series`（8G/4C4T）只承载运行态与被操作；云端只被 SSH 操作。**编排不要跑在服务器上**，详见 `W4-orchestration.md`。
