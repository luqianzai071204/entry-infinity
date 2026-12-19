# W2 · 云端流量可观测（可与 W1 并行）

> **开窗第一句**：读 `${HOME}/projects/entry-infinity/04.02-pallas/handoff/W2-cloud-traffic.md`，按「任务」执行。目标是阿里云 `${EI_CLOUD_HOST}`，本机 `~/.ssh/id_ed25519` 可 root 直连，不需要密码。

## 任务

12-15 凌晨 03:20–03:50 这台机器**单向外发了 9.32 GB**（出 6 MB/s、入 0.1 MB/s、同期磁盘读 4–7 MB/s）。已经排除了 nginx、两个本地备份单元、rclone 离站，但**日志留不住，查不到是哪个进程干的**。

这次不是去追那 9 GB，是**把下次的"查不到"堵上**：让每个单元自己记流量，让异常自己上报。

## 已知事实（别重复验证）

- 12-15 `eth0` 出向 11.66 GB / 入向 2.95 GB；平常日 1.5–2 GB。
- 逐小时：`03 时` 出 9.32 G，其余每小时 ≤ 0.76 G。
- 12-10 全天出向也有 10.08 G，同样没归因。
- `pub_tx` 计数器在重启后归零，直接做减法会出现负数（12-09 算出 -24.66 G）——**这是计算口径问题，不是采集坏了**。
- `/var/lib/dsh-ops/traffic/YYYY-MM-DD.jsonl` 每 5 分钟一条，字段：`eth0_rx/eth0_tx/lo_rx/lo_tx/pub_tx/swap_used_bytes`。
- **sshd 已于 2026-12-16 修完并验证，别再动**。`ufw` 默认 `deny incoming`，`*:7890` 从公网不可达（实测），mihomo 那条「对外暴露」是误报。

## 步骤一：给关键单元开 systemd 原生流量记账

systemd 自带按 cgroup 统计收发字节，零额外依赖，不用装 nethogs/iftop。

```bash
ssh -o BatchMode=yes root@${EI_CLOUD_HOST} 'bash -s' <<'SH'
set -eu
# 先看清有哪些在跑（挑真正对外发数据的，别给 30 个单元全开）
systemctl list-units --type=service --state=running --no-legend | awk '{print $1}' | grep -vE '@|systemd-|dbus|getty' | head -40
SH
```

挑出这些类别（按你在上面输出里看到的真实名字填）：Web 服务、`dsh` 相关、反向代理/网关、备份、同步类、监控。
每个单元加一个 drop-in，**不改原文件**：

```bash
ssh -o BatchMode=yes root@${EI_CLOUD_HOST} 'bash -s' <<'SH'
set -eu
for u in nginx.service dsh-monitor.service entry-infinity-ops.service; do   # ← 换成真实名单
  mkdir -p "/etc/systemd/system/$u.d"
  printf '[Service]\nIPAccounting=yes\n' > "/etc/systemd/system/$u.d/10-ipacct.conf"
  echo "  已加 drop-in: $u"
done
systemctl daemon-reload
for u in nginx.service dsh-monitor.service entry-infinity-ops.service; do systemctl restart "$u"; done   # 必须重启才生效
SH
```

验收：

```bash
ssh -o BatchMode=yes root@${EI_CLOUD_HOST} \
 'for u in nginx.service dsh-monitor.service; do printf "%-28s " "$u"; systemctl show -p IPEgressBytes --value "$u"; done'
```

出数字（哪怕是 0）就说明在记了。

## 步骤二：每 5 分钟把「按单元」的流量并进账本

**不改** `entry-traffic-sample`，另起一个采集器，写独立文件。这样原来的账本零风险。

```bash
ssh -o BatchMode=yes root@${EI_CLOUD_HOST} 'bash -s' <<'SH'
cat > /usr/local/sbin/entry-units-traffic <<'EOS'
#!/bin/bash
set -eu
day=$(date +%F); ts=$(date -Is)
out="/var/lib/dsh-ops/traffic/units-$day.jsonl"
mkdir -p /var/lib/dsh-ops/traffic
units=$(systemctl list-units --type=service --state=running --no-legend | awk '{print $1}' | grep -vE '^(systemd-|dbus|getty|user@)' || true)
printf '{"ts":"%s","units":{' "$ts" > "$out.tmp"
first=1
for u in $units; do
  e=$(systemctl show -p IPEgressBytes --value "$u" 2>/dev/null || echo 0)
  i=$(systemctl show -p IPIngressBytes --value "$u" 2>/dev/null || echo 0)
  [ "$e" = "[not set]" ] && e=0
  [ "$i" = "[not set]" ] && i=0
  [ $first -eq 1 ] || printf ',' >> "$out.tmp"; first=0
  printf '"%s":{"out":%s,"in":%s}' "$u" "$e" "$i" >> "$out.tmp"
done
printf '}}\n' >> "$out.tmp"
mv "$out.tmp" "$out"
find /var/lib/dsh-ops/traffic -name 'units-*.jsonl' -mtime +30 -delete
EOS
chmod 755 /usr/local/sbin/entry-units-traffic
/usr/local/sbin/entry-units-traffic && tail -1 "/var/lib/dsh-ops/traffic/units-$(date +%F).jsonl" | cut -c1-300
SH
```

挂到已有的 timer 上（复用 `entry-traffic.service` 的排程，别新建 timer）：

```bash
ssh -o BatchMode=yes root@${EI_CLOUD_HOST} 'bash -s' <<'SH'
cat > /usr/local/sbin/entry-traffic-sample-wrapper <<'EOS'
#!/bin/bash
/usr/local/sbin/entry-traffic-sample || true
/usr/local/sbin/entry-units-traffic || true
EOS
chmod 755 /usr/local/sbin/entry-traffic-sample-wrapper
# 用 drop-in 覆盖 ExecStart，原脚本保持不动
mkdir -p /etc/systemd/system/entry-traffic.service.d
printf '[Service]\nExecStart=\nExecStart=/usr/local/sbin/entry-traffic-sample-wrapper\n' \
  > /etc/systemd/system/entry-traffic.service.d/10-add-units.conf
systemctl daemon-reload && systemctl restart entry-traffic.service
systemctl show -p ExecStart --value entry-traffic.service
SH
```

**注意**：如果 `entry-traffic.service` 不是 oneshot 而是常驻进程，这条要改成另建 timer（`entry-units-traffic.timer`，5 分钟）。先跑 `systemctl cat entry-traffic.service` 看一眼 Type=，按实际类型选，别硬套。

## 步骤三：单小时出向超阈值就告警

```bash
ssh -o BatchMode=yes root@${EI_CLOUD_HOST} 'bash -s' <<'SH'
cat > /usr/local/sbin/entry-traffic-watch <<'EOS'
#!/bin/bash
set -eu
THRESH=${1:-2147483648}          # 2 GiB
STATE=/var/lib/entry-infinity-ops/traffic-watch.state
ALERTS=/var/lib/entry-infinity-ops/alerts.jsonl
mkdir -p "$(dirname "$STATE")"
eval "$(ip -s -j link show eth0 | python3 -c 'import json,sys;d=json.load(sys.stdin)[0]["stats64"]["tx"];print(f"TX={d[\"bytes\"]}")')"
prev=0; prevts=0
[ -f "$STATE" ] && { read -r prev prevts < "$STATE"; }
now=$(date +%s)
echo "$TX $now" > "$STATE"
[ "$prev" -eq 0 ] && exit 0
delta=$(( TX - prev ))
# 重启归零：计数器变小就跳过这一轮，别记负数
[ "$delta" -lt 0 ] && exit 0
secs=$(( now - prevts )); [ "$secs" -le 0 ] && exit 0
rate=$(( delta / secs ))
if [ "$delta" -gt "$THRESH" ]; then
  msg="{\"ts\":\"$(date -Is)\",\"kind\":\"egress_burst\",\"bytes\":$delta,\"seconds\":$secs,\"MBps\":$(( rate / 1048576 ))}"
  echo "$msg" >> "$ALERTS"
  logger -t traffic-watch "egress burst: $(( delta / 1048576 )) MiB in ${secs}s"
  command -v galert >/dev/null && galert "出向突增 $(( delta / 1048576 )) MiB / ${secs}s" || true
fi
EOS
chmod 755 /usr/local/sbin/entry-traffic-watch

cat > /etc/systemd/system/entry-traffic-watch.service <<'EOS'
[Unit]
Description=Egress burst watcher (2GiB per run)
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/entry-traffic-watch
EOS
cat > /etc/systemd/system/entry-traffic-watch.timer <<'EOS'
[Unit]
Description=Run egress burst watcher every 30 min
[Timer]
OnCalendar=*:0/30
Persistent=true
[Install]
WantedBy=timers.target
EOS
systemctl daemon-reload && systemctl enable --now entry-traffic-watch.timer
systemctl list-timers entry-traffic-watch.timer --no-legend
SH
```

**测试告警真的会响**（不花真流量，把阈值降到 20 MiB 跑两次）：

```bash
ssh -o BatchMode=yes root@${EI_CLOUD_HOST} \
 '/usr/local/sbin/entry-traffic-watch 20000000; sleep 2; /usr/local/sbin/entry-traffic-watch 20000000; tail -1 /var/lib/entry-infinity-ops/alerts.jsonl'
```

出不来记录就是没接对，**别在没测过的情况下宣称完成**。测完把阈值还原成默认（脚本不带参数即 2 GiB）。

## 步骤四：日账本改成「重启感知」的算法

现状：账本存累计计数器，直接减法遇重启出负数。写一个生成日报的脚本来兜。

```bash
ssh -o BatchMode=yes root@${EI_CLOUD_HOST} 'bash -s' <<'SH'
cat > /usr/local/sbin/entry-traffic-daily <<'EOS'
#!/bin/bash
# 用法: entry-traffic-daily [YYYY-MM-DD]
set -eu
d=${1:-$(date +%F)}
f="/var/lib/dsh-ops/traffic/$d.jsonl"
[ -f "$f" ] || { echo "无账本: $f"; exit 1; }
python3 - "$f" <<'PY'
import json,sys
rows=[]
for line in open(sys.argv[1],encoding='utf-8',errors='ignore'):
    try: rows.append(json.loads(line))
    except Exception: pass
if len(rows)<2: print("样本不足"); raise SystemExit
def drift(key):
    tot=0; resets=0
    for a,b in zip(rows,rows[1:]):
        d=b.get(key,0)-a.get(key,0)
        if d<0: resets+=1; continue      # 计数器归零，跳过
        tot+=d
    return tot,resets
for k in ("eth0_tx","eth0_rx","pub_tx"):
    t,r=drift(k)
    print(f"  {k:9s} {t/1073741824:7.2f} GiB   重启清零 {r} 次")
print(f"  采样点 {len(rows)}  区间 {rows[0]['ts'][11:19]} → {rows[-1]['ts'][11:19]}")
PY
EOS
chmod 755 /usr/local/sbin/entry-traffic-daily
/usr/local/sbin/entry-traffic-daily 2026-12-15
SH
```

跑 12-15 和 12-10 两天作为对照，把结果贴进 `STATUS.md`。

## 步骤五：把 mihomo 那条误报降级

`ei-edge-publish` 现在报 `{"item":"代理","msg":"7890 监听在 *:7890，对外暴露","level":"error"}`。实测公网连不进来（ufw 默认 `deny incoming`，22 例外），这是**误报**。

改法：判断条件从「监听地址是 `*`」改成「监听地址是 `*` **且** 防火墙未拒绝该端口」。

```bash
ssh -o BatchMode=yes root@${EI_CLOUD_HOST} \
 'grep -rn "7890\|对外暴露" /usr/local/sbin/ /usr/local/libexec/ 2>/dev/null | head -10'
```

找到那条判断，改成先查 `ufw status | grep 7890` 或 `iptables -S INPUT | grep 7890`，只有真的放行才报 error，否则降成 `info` 并且文案改成「监听全部网卡，被防火墙挡在外网之外」。改完手动触发一次，确认输出是 info。

## 验收

1. `systemctl show -p IPEgressBytes` 对至少 3 个单元出数字。
2. `/var/lib/dsh-ops/traffic/units-$(date +%F).jsonl` 每 5 分钟新增行，含 `units` 映射。
3. 阈值测试触发过一次告警，`alerts.jsonl` 有记录，测试后阈值已还原。
4. `entry-traffic-daily 2026-12-15` 输出无负数。
5. `ei-edge-publish` 的 7890 项不再报 error。
6. `STATUS.md` 一行，写清「12-15 那 9.32G 仍然查不到，但从今往后可归因」。

## 禁止

- 不改 `entry-traffic-sample` 本体（只用 wrapper 包一层）。
- 不改 sshd / ufw / fail2ban。今天刚修完，稳定性还没观测够。
- 不 `disable` 任何现有 timer。
- 不为测试真拉 2 GB 流量。用降阈值的方式测。

## 交付物

- `IPAccounting` drop-in（可列清单）。
- `/usr/local/sbin/entry-units-traffic` + `/usr/local/sbin/entry-traffic-watch` + `/usr/local/sbin/entry-traffic-daily` 三个脚本。
- `entry-traffic-watch.timer`（已 enable）。
- 一条 30 天后可用的能力：**任何一天出向异常，都能按单元指名道姓**。
