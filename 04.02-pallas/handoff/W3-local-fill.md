# W3 · 本机补齐（等 tailscale 通了再做）

> **开窗第一句**：读 `${HOME}/projects/entry-infinity/04.02-pallas/handoff/W3-local-fill.md`。本任务**全都要 sudo**，当前 agent 会话执行不了（`NoNewPrivileges` 阻断 `sudo -n`），等本人从 tailscale 接入后逐条执行。

## 为什么压着

本人现在不在机器旁，也连不到本机。这四条都是「锦上添花」级别，不做不影响任何业务，做了只是少几处隐患。**不要为了这四条去动别的东西。**

## 四条 sudo 命令（按顺序，逐条验证）

```bash
# 1. 温度传感器（现在完全读不到温度，这是唯一真缺口）
sudo apt install -y lm-sensors && sudo sensors-detect --auto
sensors | head -20          # 验证：能看到 Core 0..3 温度

# 2. 00_ATLAS/sessions 里 14 个 root 属主文件（agent 无法改，会阻塞日志追加）
sudo chown -R lu:lu ${HOME}/05.01-canopus/00_ATLAS/sessions
find ${HOME}/05.01-canopus/00_ATLAS/sessions ! -user lu | wc -l    # 验证：0

# 3. journald 上限（当前 144M 且会无限长）
sudo sed -i 's/^#\?SystemMaxUse=.*/SystemMaxUse=500M/' /etc/systemd/journald.conf
grep -q '^SystemMaxUse=' /etc/systemd/journald.conf || echo 'SystemMaxUse=500M' | sudo tee -a /etc/systemd/journald.conf
sudo systemctl restart systemd-journald && journalctl --disk-usage    # 验证：<500M

# 4. 唯一失败的用户单元（固件更新通知器，本机用不上）
systemctl --user disable --now snap.firmware-updater.firmware-notifier.service
systemctl --user --failed            # 验证：空
```

**注意**：第 2 条路径是改名后的 `${HOME}/05.01-canopus/...`。如果 W1 还没做，用 `${HOME}/00-canopus/...`。

## 不需要 sudo、现在就能做的三件（本任务里顺手做掉）

### A. 归因 `dsh` 的 44% 单核空转

现象：`dsh` 的 node 进程持续吃 44% 单核（整机约 9%），近 10 分钟 0 个 jsonl 写入，说明热路径已修，剩下是纯空转。有 `CPUQuota=60%` 兜着，不致命，但白烧电。

```bash
ps -eo pid,pcpu,rss,etime,args --sort=-pcpu | head -5
pid=$(pgrep -f 'dsh' | head -1)
cat /proc/$pid/status | grep -E 'Threads|VmRSS'
ls -l /proc/$pid/fd 2>/dev/null | wc -l          # fd 泄漏会表现为空转
```

如果 `Threads` 在几十以上且不收敛，基本是轮询定时器。**这一项只诊断、不改代码**——改 `dsh` 属于另一个项目，别在这里顺手改。

### B. 备份还原演练（这是最该做、却一直没做的）

现在只验证过「备份文件存在」，没验证过「能还原」。

```bash
ls -lh /media/lu/EI-BACKUP/ | head
# 挑最新一份，解到 /tmp 校验，不动备份本身
mkdir -p /tmp/restore-drill && cd /tmp/restore-drill
latest=$(ls -t /media/lu/EI-BACKUP/**/*.tar.zst 2>/dev/null | head -1); echo "样本: $latest"
tar --zstd -tf "$latest" | wc -l                  # 能列目录 = 包完好
tar --zstd -tf "$latest" | head -5
du -sh /tmp/restore-drill && rm -rf /tmp/restore-drill
```

把「包完好 + 文件数 + 样本路径」写进 `STATUS.md`。**这是唯一能证明备份有用的动作。**

### C. 16G 内存升级的可行性核实（只查不买）

```bash
sudo dmidecode -t memory | grep -E 'Maximum Capacity|Number Of Devices|Size|Speed|Type:'
```

i5-4460S + H81M-K 平台是 DDR3，2 槽。确认「Maximum Capacity」和「当前每条容量、频率」，再决定是否值得买两条 8G。**不查清楚不要下单**，DDR3 现在二手价不便宜且容易买到服务器条（REG ECC 点不亮）。

## 验收

- `sensors` 出四个核温度。
- `find .../sessions ! -user lu` 为 0。
- `journalctl --disk-usage` < 500M。
- `systemctl --user --failed` 为空。
- 还原演练有结论（能列包 / 文件数）。
- `STATUS.md` 一行。

## 禁止

- 不在没做还原演练的情况下宣称「备份可用」。
- 不改 `dsh` 源码。
- 不装任何新的常驻服务（lm-sensors 是一次性读取，不算常驻）。
