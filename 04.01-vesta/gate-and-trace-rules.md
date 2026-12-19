# 门禁与留痕规则（Polaris × Klio）

> 生效 2026-12-16。**这是两个库唯一的分档口径**，写在别处的说法与此冲突时以本文件为准。
> 相关：`05.02-klio/README.md`（过程库）、`01.01-polaris/README.md`（门禁）、`04.01-vesta/CLASSIFICATION.md`（命名与分类号）。

## 一句话

**Polaris 管"能不能写、写到哪"，Klio 管"谁、何时、为什么"。同一件事只写一处，靠 `trace_id` 单线相连。**

不需要"所有读写都过他们两个"——那会让门禁变成噪音源。要的是**在正确的粒度上设门，其余交给自动回捞**。

## 一、分档：按"动作"分，不按"字节"分

判据只有一条：**这个动作能不能用一条命令回滚，且只影响自己。**

| 档 | 判定 | 机制 | 典型动作 |
| --- | --- | --- | --- |
| **A 硬门禁** | 不可回滚，或影响公网 / 他人 / 生产存续 | `asset propose → apply`；`delete/move/chmod` 永远 OWNER 人点头；Klio 侧由命令壳自动记 | 删或移内容根文件、改 `gate/rules.json`、改 systemd 单元、切 release 或回滚、开公网端口或改 nginx 对公网的行为、换证书 / DNS / OAuth、发或轮换凭据、跑备份与还原测试 |
| **B 留痕不阻断** | 可回滚，但会改变线上或仓库现状 | 一条 Klio trace：`klio new` 开工 → 关键 `klio step` → `klio seal` 收口；过程另由 `klio-ingest` 自动兜 | 站点页面 / CSS / 字体、服务端代码、部署静态文件、nginx 站点配置内部的 header 与路由、文档与规则本身 |
| **C 不记** | 只读、临时、可再生 | 无 | 读文件、grep、curl 探测、ssh 看状态、`/tmp`、缓存、`node_modules` |

**读操作不进流水。** 读没有副作用，记了只会把 trace 灌成流水账，`klio grep` 的反查价值归零。

## 二、分工：谁登记什么

- **内容根内**（`${HOME}/00-canopus` → `05.01-canopus`，权威以 `gate/rules.json` 的 `root` 为准）：只走 Polaris。Klio 那边由 `asset` 命令壳自动记，**不要手写 `klio step`**，否则同一件事两处记。
- **内容根外**（仓库代码 `~/projects/entry-infinity`、云端服务器、systemd、站点主题目录 `/opt/entryinfinity-theme` 等）：只走 Klio，Polaris **不登记**。
- Polaris 审计报"未记账改动"时，先按"是否在内容根内"判断误报；内容根外的写入不算漏账。
- `trace_id` 只有 Polaris 能发（`asset trace --new`）。Klio 不否决、不放行、不参与门禁判断。

## 三、降级与补账（门禁不许把人锁死）

1. `asset doctor` 报 BAD 或调度器停：**A 档暂停，B 档照做**。暂停期间做的 A 档动作记 `debt`，恢复后 24 小时内 `asset log --type changes` 核对补录。
2. Klio 不可用（库满、python 异常）：先在 `05.02-klio/data/traces/_pending-<YYYYMMDD>.md` 手记三行——做了什么 / 结果 / 为什么——恢复后 `klio step --kind note` 补进对应 trace。
3. 任何一次降级，都要写进那条 trace 的 `note.md`：**何时降级、为什么、补了没有**。

## 四、明确不做

- 不做文件系统级 hook（fanotify / auditd / inotify 拦截）：门的粒度是动作，不是字节。
- 不要求同一件事两边同时记账。
- 不因为"忘了记"就回滚已完成的工作。标 `unsealed` 并写清缺口，比假装记过强。

## 五、现在靠什么落实（含未完成，诚实写在这里）

**已自动**：`asset` 命令壳；`klio-ingest.timer`（每 15 分钟回捞 trajectory 与 dsh 会话）；`asset-heartbeat.timer`（每日）；`asset audit`（未记账探针）；`klio-gc.timer` / `asset-gc.timer`。

**未自动**：绕开 CLI 的裸 `ssh root@… 'python3 patch.py'`、直接 `rsync` 覆盖线上文件。2026-12-16「站点字体与网站体检」就是这么干的，trace 是事后补的（`20261216-2317-站点字体与网站体检收口`）。

待办，按收益排序：

1. **`ei-apply`**：云端写操作的唯一入口——内部自动 `klio step` + 执行 + 记录退出码 + 跑一条验证。
2. **pre-push 校验**：推送前检查是否存在覆盖本次改动的一致 trace，没有就提示（不硬拦）。
3. **`asset audit` 增加内容根外白名单**，让"代码仓改动"不再被报成未记账。

## 六、别名

规范名只有 **`klio`** 和 **`polaris`**。`clio` / `Cleo` / `12-clio` 一律指 klio；`as` / `assetsystem` / `AssetSystem` / `assetsys` 一律指 polaris。旧拼写不新建目录、不新建文档，只在对照表里留一行。
