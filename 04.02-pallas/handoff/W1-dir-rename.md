# W1 · 本地目录改名（独占窗口）

> **（历史文档）** 本文写于 2026-12-16 早，文中 `12-clio` / `clio` 已被统一为 `05.02-klio` / `klio`，`as`/`AssetSystem` 统一为 `polaris`。原文不追改，仅作过程留痕。

> **开窗第一句**：读 `${HOME}/projects/entry-infinity/04.02-pallas/handoff/W1-dir-rename.md`，从「任务」一节开始执行。这是独占任务，先抢 `handoff/.LOCK` 锁；抢不到就停手汇报。

## 任务

把家目录下三个按旧命名规则建的活目录，改成 `04.01-vesta/CLASSIFICATION.md` 已经定义好的分类号名字。**不是造新号，是执行既定规范**（规范 79–80 行已写 `05.01 Canopus → 待执行`、`05.02 Klio → 待执行`）。

| 现名 | 新名 | 体积 | 状态 |
|---|---|---|---|
| `${HOME}/00-canopus` | `${HOME}/05.01-canopus` | 21G | 活的，`00_ATLAS/gate/changes.jsonl` 当天仍在写 |
| `${HOME}/02-polaris` | `${HOME}/01.01-polaris` | 14M | 活的，6 个用户单元依赖 |
| `${HOME}/12-clio` | `${HOME}/05.02-klio` | 13M | 活的，2 个用户单元依赖 |

三个目标名都已核实**不存在**，无冲突。三个目录都在 `sda2` 同一文件系统上，`mv` 是原子改名，21G 不会拷贝、秒级完成。

## 已核实的爆炸半径（2026-12-16 实测，别再用旧估算）

| 项 | 数量 | 说明 |
|---|---|---|
| 引用旧名的 **systemd 用户单元** | 8 个 | 见下方清单 |
| 引用旧名的 **systemd 系统单元** | 0 个 | `/etc/systemd/system` 全扫为空 |
| 引用旧名的**文件** | 385 个 | canopus 140 / polaris 142 / clio 103（含重叠；已排除 `.git`/`node_modules`/`__pycache__`/`.cache`/`TRASH`） |
| **真正会被执行的**引用 | 4 处 | 见下方清单，其余是文档 |
| 当前 running 且命中旧名的单元 | 0 个 | 名字里不含旧名，但 ExecStart 里含 |

**8 个用户单元**（在 `${HOME}/.config/systemd/user/`）：

```
02-polaris → 01.01-polaris：
  asset-gc.service  asset-panel.service  asset-heartbeat.service
  asset-trash-purge.service  asset-sched.service  polaris-audit.service
12-clio → 05.02-klio：
  clio-ingest.service  clio-gc.service
00-canopus → 05.01-canopus：
  无（0 个单元引用，纯数据层）
```

**4 处可执行引用**：

```
${HOME}/entry-infinity/ops/ei-backup.sh          ← 备份脚本，03:30 由 timer 触发
${HOME}/.local/bin/asset                          ← 命令行工具
${HOME}/.local/bin/assetcli                       ← 命令行工具
${HOME}/entry-infinity/ops/publish-staging-20261216/**  ← 发布暂存副本，改不改都行，但改完要一致
```

> 旧文档里说的「24 个单元、51 处 / 358 处」是早前粗估，以本表为准。

## 关键设计：分两段，中间用软链桥

385 处硬编码不可能一次改对。所以**先用符号链接把旧名指到新名**，让残留引用继续工作，系统立刻恢复；再慢慢清债。这是唯一能保证「改到一半出事也能马上退回去」的做法。

- **Phase A**（本次必做，60 分钟）：改名 + 软链桥 + 改 8 个单元 → 系统恢复正常。
- **Phase B**（可另开窗口，30–60 分钟）：逐目录清 385 处硬编码 → 复验 → **删软链**。

Phase A 结束时台账里必须写「软链桥未删」，否则下一个窗口会以为债已清完。

## Phase A 执行步骤

### 0. 抢锁 + 记录基线

```bash
cd ${HOME}/projects/entry-infinity/04.02-pallas/handoff
LOCK=$PWD/.LOCK
mkdir "$LOCK" 2>/dev/null && echo "W1 / $(date -Is)" > "$LOCK/owner" || { echo "锁被占用：$(cat $LOCK/owner)"; exit 1; }

systemctl --user list-units --no-legend > /tmp/w1-units-before.txt
systemctl --user list-timers --no-legend > /tmp/w1-timers-before.txt
df -h / | tail -1 > /tmp/w1-df-before.txt
cp -a ${HOME}/.config/systemd/user ${HOME}/backup/systemd-user-20261216-w1
echo "基线已存 /tmp/w1-*"
```

### 1. 先把三个仓的未提交改动提交掉

三个目录都是独立 git 仓，且现在都有脏改动（实测）：`02-polaris` 的 `README.md`+`docs/STATUS.md`、`12-clio` 的 `README.md`、`00-canopus` 的 `00_ATLAS/gate/changes.jsonl`+`stamp.json`。
**改名之前先落账**，否则改名后 diff 会混在一起，谁也说不清哪笔是改名、哪笔是内容。

```bash
for d in ${HOME}/00-canopus ${HOME}/02-polaris ${HOME}/12-clio; do
  echo "== $d =="
  git -C "$d" -c core.quotepath=false status --porcelain
done
# 逐个确认后提交，示例：
git -C ${HOME}/02-polaris add -A
git -C ${HOME}/02-polaris -c user.name=lu \
  -c user.email=luqianzai071204@users.noreply.github.com \
  commit -m "docs: 代号改分类号，落账（改名前置）"
```

三个仓都要清干净再往下走。**别把三个仓的改动混成一次提交**，它们各自是独立历史。

### 2. 停掉 8 个单元（含对应 timer）

```bash
U="asset-gc asset-panel asset-heartbeat asset-trash-purge asset-sched polaris-audit clio-ingest clio-gc"
for u in $U; do systemctl --user stop "$u.service" 2>&1 | sed "s/^/  /"; done
for u in asset-gc asset-trash-purge asset-sched polaris-audit clio-ingest clio-gc; do
  systemctl --user stop "$u.timer" 2>/dev/null
done
systemctl --user list-units --state=running --no-legend | grep -E "$(echo $U | tr ' ' '|')" || echo "  已全部停下"
```

**不要 `disable`**，只 `stop`。disable 会丢 enable 现场，回滚时更麻烦。

### 3. 改单元文件里的路径

```bash
cd ${HOME}/.config/systemd/user
sed -i 's|${HOME}/02-polaris|${HOME}/01.01-polaris|g' *.service *.timer 2>/dev/null
sed -i 's|${HOME}/12-clio|${HOME}/05.02-klio|g'       *.service *.timer 2>/dev/null
sed -i 's|${HOME}/00-canopus|${HOME}/05.01-canopus|g' *.service *.timer 2>/dev/null
grep -rn --binary-files=without-match -E '00-canopus|02-polaris|12-clio' . | sed 's/^/  残留: /'
```

上面最后一行**必须输出为空**。有输出就说明还有单元没改到，先解决再往下。

### 4. 改那 4 处可执行引用

```bash
sed -i 's|${HOME}/02-polaris|${HOME}/01.01-polaris|g; s|${HOME}/00-canopus|${HOME}/05.01-canopus|g; s|${HOME}/12-clio|${HOME}/05.02-klio|g' \
  ${HOME}/entry-infinity/ops/ei-backup.sh ${HOME}/.local/bin/asset ${HOME}/.local/bin/assetcli
bash -n ${HOME}/entry-infinity/ops/ei-backup.sh && echo "  ei-backup.sh 语法 OK"
```

（`publish-staging-20261216/` 是历史发布副本，可以不改；如果要改，单独一批，别和这次混。）

### 5. 改名 + 建软链桥

```bash
mv ${HOME}/00-canopus ${HOME}/05.01-canopus
mv ${HOME}/02-polaris ${HOME}/01.01-polaris
mv ${HOME}/12-clio    ${HOME}/05.02-klio

ln -s ${HOME}/05.01-canopus ${HOME}/00-canopus
ln -s ${HOME}/01.01-polaris ${HOME}/02-polaris
ln -s ${HOME}/05.02-klio    ${HOME}/12-clio

ls -ld ${HOME}/0*-* ${HOME}/1*-* 2>/dev/null
```

三个软链必须建立。**它们是有意留的桥，不是遗留错误**，台账写清楚。

### 6. 重载 + 拉起

```bash
systemctl --user daemon-reload
for u in asset-gc asset-panel asset-heartbeat asset-trash-purge asset-sched polaris-audit clio-ingest clio-gc; do
  systemctl --user start "$u.service"; printf "  %-24s %s\n" "$u" "$(systemctl --user is-active $u.service)"
done
for u in asset-gc asset-trash-purge asset-sched polaris-audit clio-ingest clio-gc; do
  systemctl --user start "$u.timer" 2>/dev/null
done
```

## Phase A 验收（缺一条就不算完成）

```bash
echo "1) 8 个单元 active："
systemctl --user is-active asset-gc asset-panel asset-heartbeat asset-trash-purge \
  asset-sched polaris-audit clio-ingest clio-gc | sort | uniq -c
echo "2) 失败单元（应为空）："
systemctl --user --failed --no-legend
echo "3) timer 无 failed（拿改前 /tmp/w1-timers-before.txt 对比条数）："
systemctl --user list-timers --all --no-legend | wc -l
echo "4) 服务真在写（等 60 秒后再看）："
find ${HOME}/05.01-canopus/00_ATLAS -newermt '-3 minutes' -type f | head -3
echo "5) 磁盘没变（对比 /tmp/w1-df-before.txt）："
df -h / | tail -1
echo "6) 单元目录零残留："
grep -rn --binary-files=without-match -E '00-canopus|02-polaris|12-clio' ${HOME}/.config/systemd/user | wc -l
echo "7) 软链就位："
readlink -f ${HOME}/00-canopus ${HOME}/02-polaris ${HOME}/12-clio
```

7 条全过 → 往 `STATUS.md` 记一行，并明确写「**软链桥 3 条未删，待 Phase B**」。然后 `rmdir "$LOCK"` 放锁。

## 回滚（任何一步出事，2 分钟内退回去）

```bash
for u in asset-gc asset-panel asset-heartbeat asset-trash-purge asset-sched polaris-audit clio-ingest clio-gc; do
  systemctl --user stop "$u.service" 2>/dev/null; done
rm -f ${HOME}/00-canopus ${HOME}/02-polaris ${HOME}/12-clio     # 只删软链
mv ${HOME}/05.01-canopus ${HOME}/00-canopus
mv ${HOME}/01.01-polaris ${HOME}/02-polaris
mv ${HOME}/05.02-klio    ${HOME}/12-clio
cp -a ${HOME}/backup/systemd-user-20261216-w1/. ${HOME}/.config/systemd/user/
systemctl --user daemon-reload
for u in asset-gc asset-panel asset-heartbeat asset-trash-purge asset-sched polaris-audit clio-ingest clio-gc; do
  systemctl --user start "$u.service"; done
git -C ${HOME}/00-canopus log -1 --oneline   # 仓还在 = 回滚成功
```

`ei-backup.sh` 和 `.local/bin` 那两个脚本用 `cp` 备份出的原版还原（第 0 步没备份的话，反向 `sed` 回去也行）。

## Phase B（清债，可另开窗口）

一次一个目录，**按影响面从小到大**：`12-clio`(103) → `02-polaris`(142) → `00-canopus`(140)。

```bash
# 每个目录一轮，改完先跑门禁再处理下一个
grep -rl --binary-files=without-match '12-clio' ${HOME} --exclude-dir=.git \
  --exclude-dir=node_modules --exclude-dir=__pycache__ --exclude-dir=.cache \
  --exclude-dir=TRASH --exclude-dir=05.01-canopus \
  | xargs -r sed -i 's|12-clio|05.02-klio|g'
bash ${HOME}/projects/entry-infinity/04.02-pallas/tools/prepublish-check.sh
```

三条硬规矩：

1. **跳过 `05.01-canopus/TRASH/`**。历史路径要保留考古价值，改了就说不清当年是什么状态。
2. **跳过 `05.01-canopus/**/.git/objects`**（`--exclude-dir=.git` 已覆盖）。
3. **每轮结束立刻跑 `prepublish-check.sh`**，F 段升阻断用 `EI_GATE_STRICT=1`。它会抓出旧路径泄漏——上一个 `02-asset-system → 02-polaris` 改名就漏过 4 处。

清完复验：`grep -rn` 计数为 0 → 删掉三条软链 → 再跑一次验收 7 条 → 台账写「债已清，桥已拆」。

## 禁止事项

- 不许在 **03:25–03:35** 之间改名（`ei-backup` timer 在这个窗口跑，会读到半改状态）。
- 不许一次改两个目录（出问题分不清是谁的锅）。
- 不许改 `TRASH/` 里的路径。
- 不许 `disable` 单元，只 `stop`。
- 不许删软链桥，除非 Phase B 已清零并在台账写明。
- 不许碰 `_PRIVATE`、`personal-vault`、云端任何东西。

## 交付物

1. 三个目录改名完成，软链桥就位。
2. 8 个单元 active，`--failed` 为空。
3. `STATUS.md` 一行记录，注明「软链桥未拆」。
4. 若中途回滚，同样写一行，写清卡在第几步、报错原文。
