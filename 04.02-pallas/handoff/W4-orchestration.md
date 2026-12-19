# W4 · 多 AI 并发编排：编排层跑在笔电上

> **开窗第一句**：读 `${HOME}/projects/entry-infinity/04.02-pallas/handoff/W4-orchestration.md`。先别装东西，看「结论」和「试点」两节。

## 更正（2026-12-16 修订）

本文第一版把编排层放在了服务器 `lu-All-Series`（i5-4460S / 8G）上，据此得出「并行上限 3 个」的结论。**这个前提是错的**：多端协作项目跑在笔电上。下面全部按笔电实测重写。

## 笔电实测（2026-12-16，PowerShell 采集）

```
机型    ASUS TUF Gaming F15 (FX506HM)
CPU     i7-11800H   8C/16T
内存    23.7 GB（当前空闲 15 GB）
系统    Windows 11 专业版 22631
磁盘    C: 477G（剩 157G）   E: 954G（剩 107G）
Node    v24.20.0（C:\Program Files\nodejs，系统级安装）
Git     C:\Program Files\Git\cmd\git.exe
SSH     C:\Windows\System32\OpenSSH\ssh.exe
WSL     已装，但**没有任何发行版**
已装 CLI agent   codex-cli 0.163.0 / opencode / qwen / dsh
未装    claude、tailscale、docker
```

这一条最关键：**笔电上已经有三个命令行 agent（codex / opencode / qwen）**。所以第一版说的那个最大卡点——「这些框架假设会话是命令行 agent」——在你这里**不成立**。框架可以直接调度它们。

## 结论：三层分工，别混

```
笔电（编排 + 编码 + 文档）
  ├─ 看板/调度：vibe-kanban 或 agent-orchestrator
  ├─ 每个任务一个 git worktree（本地 clone 仓库）
  └─ 推 GitHub ──→ 服务器 pull（运行态另有一份非 git 仓）
服务器 lu-All-Series（只当"运行态"和"被操作对象"）
  ├─ SSH 过去做运维（systemd、备份、证书）
  └─ 不再跑编排（8G，dsh 已常驻吃 44% 单核）
云端 ${EI_CLOUD_HOST}（只当被操作对象，SSH 过去）
```

**为什么不让服务器跑编排**：8G 内存 + 4 核 4 线程，`dsh` 已经占住 44% 单核，再挂两三个 agent 会话就进 swap（现在 swap 用量是 0，别让它动起来）。笔电 8C/16T + 24G，开 4–6 个会话毫无压力，157G 空余装得下十几个 worktree。

**为什么代码/文档要落到笔电**：仓库只有 633 个跟踪文件、4MB，clone 一份是秒级。改文档、改脚本、审查 diff 这些都在笔电做，push 到 GitHub，服务器 `git pull` 取运行态。服务器上唯一需要独占的活是**运维类**（目录改名、sudo、systemd），那些本来就该串行。

## 三个项目的适配重评

| 项目 | 笔电能不能跑 | 判据 | 结论 |
|---|---|---|---|
| [vibe-kanban](https://github.com/BloopAI/vibe-kanban) | **能，原生 Windows** | `npx vibe-kanban`，自带 Web 看板；官方支持 Codex / OpenCode / Qwen Code | **首选** |
| [agent-orchestrator](https://github.com/ComposioHQ/agent-orchestrator) | 能（ConPTY 运行时） | 插件化，runtime 槽支持 tmux / ConPTY / Docker | 次选，等 CI 有了再上 |
| [claude-squad](https://github.com/smtg-ai/claude-squad) | **现在不能** | 依赖 tmux；WSL 已装但**没装发行版**，tmux 无从谈起 | 先放着（AGPL 也要留意） |

`claude-squad` 想用只有两条路：给 WSL 装一个 Ubuntu（`wsl --install -d Ubuntu`，约 3–5G 磁盘），或者放弃它直接用 vibe-kanban。**不建议为了一个 TUI 去装 WSL**——它的能力和 vibe-kanban 高度重叠，而后者不需要子系统。

`agent-orchestrator` 的价值在「CI 失败自动回灌给对应会话让它自己修」。你现在的仓库没有 CI，这套回路是断的，所以它是 T2 而不是 T1。

## 试点：两步，别一次到位

### 第一步（30 分钟，只看不派活）

在笔电普通 PowerShell 里跑（用系统级 node，不是沙箱里的那个）：

```powershell
cd E:\                       # C 盘剩 157G，E 盘剩 107G，放 E 更宽裕
npx vibe-kanban
```

浏览器打开它给的地址，把 W1–W5 录成五张卡，**只录入不派活**。看三件事：

1. 它能不能认出本机的 `codex` / `opencode` / `qwen`（设置里有 agent 列表）。
2. 每张卡的 worktree 落在哪，会不会把 E 盘塞满。
3. 「Review」视图里的 diff 是不是你想要的那个总监督视角。

看完不满意就关掉，`npx` 不落地，什么都不留。

### 第二步（半天，一个真任务）

拿一个**低风险真任务**试水，别拿改名试。建议用 W5 里的「五个备份包验包 + 搬迁」——可回滚、有明确验收、失败也不伤系统。给它单独开一个 worktree，全程不碰 `${HOME}`（那一步仍需 SSH 串行）。

## 分工边界（多窗口并行的真正规则）

| 任务类型 | 在哪做 | 能不能并行 |
|---|---|---|
| 文档、脚本、分类规范 | 笔电 worktree | 能，但要避开 `04.01-vesta/CLASSIFICATION.md`（W1/W5 会改它） |
| 代码审查、diff 审阅 | 笔电看板 | 能 |
| 仓库 push / 门禁 | 笔电 | 能（门禁在本地跑） |
| 目录改名、systemd、sudo | 服务器，独占 | **不能并行** |
| 云端流量、sshd、备份 | 云端，SSH | 与笔电并行安全 |

**唯一会撞的文件**是 `04.01-vesta/CLASSIFICATION.md`（W1 改状态行、W5 改数字），谁先动谁写进 `STATUS.md`，另一个等。

## 一个仍然成立的判断

即使工具全配齐，你真正缺的还是**验收**，不是**并发**。笔电 8C/16T 能同时跑 6 个 agent，但你审不过来 6 份 diff。所以试点只开 2 个卡，跑顺了再加——这跟服务器的内存无关，是人的带宽。

## 参考

- vibe-kanban：<https://github.com/BloopAI/vibe-kanban>（Apache-2.0，Rust + React）
- agent-orchestrator：<https://github.com/ComposioHQ/agent-orchestrator>（MIT，原 Composio 项目，现 AgentWrapper 维护）
- claude-squad：<https://github.com/smtg-ai/claude-squad>（AGPL-3.0，Go 单二进制，tmux + worktree）
- Anthropic《Claude Code Advanced Patterns: Subagents, MCP, and Scaling to Real Codebases》——Parallel / Subagents / Agent Teams 三者的适用边界
