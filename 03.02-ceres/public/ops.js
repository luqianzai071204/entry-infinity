/* Entry Infinity · ops.js — 运维与监控合并页（SPA，沿用主站设计系统）
   数据来自 /api/ops/logs 与 /api/overview；只读，不写入任何状态。 */
(function () {
  'use strict';
  var EI = window.EI;
  EI.pages = EI.pages || {};

  var ONDEMAND = null;
  var state = { busy: false, timer: 0 };

  function esc(value) { return EI.esc(value); }

  function fmtDuration(seconds) {
    if (!Number.isFinite(seconds)) return '—';
    var total = Math.max(0, Math.round(seconds));
    var day = Math.floor(total / 86400);
    var hour = Math.floor((total % 86400) / 3600);
    var minute = Math.floor((total % 3600) / 60);
    if (day) return day + ' 天 ' + hour + ' 小时';
    if (hour) return hour + ' 小时 ' + minute + ' 分';
    return minute + ' 分 ' + (total % 60) + ' 秒';
  }

  function fmtTime(value) {
    if (!value) return '—';
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return EI.fmt.date(value) + ' ' + date.toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' });
  }

  function tag(value, tone) {
    return '<span class="tag ' + (tone || '') + '">' + esc(value) + '</span>';
  }

  function kv(rows) {
    return '<div class="table">' + rows.map(function (row) {
      var value = row[2] ? tag(row[1], row[2]) : esc(row[1]);
      return '<div class="tr"><span class="th">' + esc(row[0]) + '</span><span class="td">' + value + '</span></div>';
    }).join('') + '</div>';
  }

  function statCard(key, label, iconName) {
    return '<div class="stat" id="ops-stat-' + key + '">' +
      '<div class="k">' + EI.icon(iconName) + label + '</div>' +
      '<div class="v">—</div><div class="meter"><i style="width:0"></i></div><div class="foot">读取中</div></div>';
  }

  function setStat(key, value, unit, percent, foot, tone) {
    var node = document.getElementById('ops-stat-' + key);
    if (!node) return;
    if (typeof value === 'number' && isFinite(value)) value = Math.round(value * 10) / 10;
    node.querySelector('.v').innerHTML = esc(value) + (unit ? '<small>' + esc(unit) + '</small>' : '');
    var bar = node.querySelector('.meter i');
    bar.style.width = Math.max(0, Math.min(100, Number(percent) || 0)) + '%';
    bar.className = tone || '';
    node.querySelector('.foot').textContent = foot || '';
  }

  function build() {
    var page = document.getElementById('page-ops');
    if (!page || page.dataset.built === '1') return;
    page.dataset.built = '1';
    page.innerHTML =
      '<div class="section-head"><h2>系统状态</h2><span class="more small muted" id="opsStamp">正在读取…</span>' +
        '<button class="btn btn-sm" id="opsRefresh" type="button">刷新</button></div>' +
      '<div class="dual-note" id="opsDualNote" hidden></div>' +
      '<div class="dual" id="opsDual"></div>' +
      '<div class="section-head"><h2>关键服务 · 云端</h2><span class="more small muted" id="opsServicesMeta"></span></div>' +
      '<div class="list" id="opsServices"></div>' +
      '<div class="section-head"><h2>关键服务 · 本地</h2><span class="more small muted" id="opsLocalMeta"></span></div>' +
      '<div class="list" id="opsLocalServices"></div>' +
      '<div class="grid cols-2" style="margin-top:14px">' +
        '<div class="card"><div class="row"><b>监控与主机</b><span class="spacer"></span>' +
          '<a class="btn btn-sm" href="/monitor/" target="_blank" rel="noopener noreferrer">监控面板 ↗</a></div>' +
          '<div id="opsHost" style="margin-top:10px"></div></div>' +
        '<div class="card"><b>巡检告警</b><div id="opsAlerts" style="margin-top:10px"></div></div>' +
      '</div>' +
      '<div class="grid cols-2" style="margin-top:14px">' +
        '<div class="card"><b>备份与恢复验证</b><div id="opsBackup" style="margin-top:10px"></div></div>' +
        '<div class="card"><b>告警邮件</b><div id="opsMail" style="margin-top:10px"></div></div>' +
      '</div>' +
      '<div class="section-head"><h2>端口 · 云端</h2><span class="more small muted">只读探测</span></div>' +
      '<div class="list" id="opsPorts"></div>' +
      '<div class="section-head"><h2>端口 · 本地</h2><span class="more small muted" id="opsLocalPortsMeta">来自本机上报</span></div>' +
      '<div class="list" id="opsLocalPorts"></div>' +
      '<p class="small muted" style="margin-top:14px">数据来自服务器本地巡检快照与只读探测，每 30 秒刷新；此页不写入任何状态。' +
        '完整历史曲线在「监控面板」中。</p>';
    document.getElementById('opsRefresh').addEventListener('click', load);
  }

  function renderServices(services) {
    var list = document.getElementById('opsServices');
    var meta = document.getElementById('opsServicesMeta');
    if (!list) return;
    if (!Array.isArray(services) || !services.length) {
      list.innerHTML = '<div class="item"><span class="meta"><b>云端快照源已迁走</b><span>dsh 迁移后云端巡检快照不再生成；本机单元见下方</span></span></div>';
      if (meta) meta.textContent = '';
      return;
    }
    var resident = services.filter(function (item) { return item.unit !== ONDEMAND; });
    var ondemand = services.filter(function (item) { return item.unit === ONDEMAND; });
    var active = resident.filter(function (item) { return (item.state || {}).ActiveState === 'active'; }).length;
    var rows = resident.map(function (item) {
      var current = item.state || {};
      var running = current.ActiveState === 'active';
      var restarts = Number(current.NRestarts);
      var tail = tag(current.ActiveState || '未知', running ? 'ok' : 'bad');
      if (Number.isFinite(restarts) && restarts > 0) tail += tag('重启 ' + restarts + ' 次', 'warn');
      return '<div class="item"><span class="icon">' + EI.icon('ops') + '</span>' +
        '<span class="meta"><b>' + esc(String(item.unit || '').replace(/\.service$/, '')) + '</b>' +
        '<span>' + esc(current.SubState || '—') + '</span></span>' +
        '<span class="tail">' + tail + '</span></div>';
    });
    ondemand.forEach(function (item) {
      var current = item.state || {};
      var running = current.ActiveState === 'active';
      rows.push('<div class="item"><span class="icon">' + EI.icon('ops') + '</span>' +
        '<span class="meta"><b>' + esc(String(item.unit || '').replace(/\.service$/, '')) + '</b><span>按需服务</span></span>' +
        '<span class="tail">' + tag(running ? '运行中' : '按需启动', running ? 'ok' : '') + '</span></div>');
    });
    list.innerHTML = rows.join('');
    if (meta) {
      var text = active + '/' + resident.length + ' 常驻运行中';
      if (ondemand.length) {
        var on = ondemand.filter(function (item) { return (item.state || {}).ActiveState === 'active'; }).length;
        text += ' · 按需 ' + on + '/' + ondemand.length + ' 已启动';
      }
      meta.textContent = text;
    }
  }

  function renderHost(host, overview) {
    var box = document.getElementById('opsHost');
    if (!box) return;
    var rows = [];
    var disk = (host && host.disk) || (overview && overview.disk) || null;
    if (disk) {
      var diskPercent = Number(disk.percent) || 0;
      var diskTone = diskPercent >= 90 ? 'bad' : diskPercent >= 75 ? 'warn' : 'ok';
      rows.push(['磁盘占用', (Math.round(diskPercent * 10) / 10) + '%（' + EI.fmt.bytes(disk.used) + ' / ' + EI.fmt.bytes(disk.total) + '）', diskTone]);
      if (Number.isFinite(disk.free)) rows.push(['剩余空间', EI.fmt.bytes(disk.free), '']);
    } else {
      rows.push(['磁盘', '不可读', 'warn']);
    }
    if (overview && overview.memory) {
      var mem = overview.memory;
      var memPercent = Number(mem.percent) || 0;
      rows.push(['内存', EI.fmt.bytes(mem.usedBytes) + ' / ' + EI.fmt.bytes(mem.totalBytes) + '（' + (Math.round(memPercent * 10) / 10) + '%）',
        memPercent >= 88 ? 'bad' : memPercent >= 70 ? 'warn' : 'ok']);
    }
    if (overview && overview.cpu) {
      var cpu = overview.cpu;
      var load = Array.isArray(overview.loadAverage) ? Number(overview.loadAverage[0]) || 0 : 0;
      rows.push(['CPU', (Math.round(Number(cpu.percent) || 0)) + '% · ' + (cpu.cores || '—') + ' 核 · 负载 ' + load.toFixed(2), '']);
    }
    if (host && Number.isFinite(host.uptime)) rows.push(['运行时长', fmtDuration(host.uptime), '']);
    if (host && host.cert) {
      var days = Number(host.cert.days);
      rows.push(['证书到期', days + ' 天后', days < 14 ? 'bad' : days < 30 ? 'warn' : 'ok']);
    } else {
      rows.push(['证书', '不可读', 'warn']);
    }
    box.innerHTML = kv(rows);
  }

  function renderAlerts(monitorState) {
    var box = document.getElementById('opsAlerts');
    if (!box) return;
    var counts = monitorState && monitorState.counts && typeof monitorState.counts === 'object' ? monitorState.counts : null;
    if (!counts) {
      box.innerHTML = kv([['状态', '尚无巡检记录', 'warn']]);
      return;
    }
    var active = Object.keys(counts).filter(function (key) { return Number(counts[key]) > 0; });
    var rows;
    if (!active.length) {
      rows = [['当前告警', '无', 'ok'], ['巡检项目', String(Object.keys(counts).length), ''], ['最近巡检', fmtTime(monitorState.time), '']];
    } else {
      var total = active.reduce(function (sum, key) { return sum + Number(counts[key]); }, 0);
      rows = [['当前告警', total + ' 项', 'bad'], ['最近巡检', fmtTime(monitorState.time), '']];
      active.forEach(function (key) { rows.push([key, String(counts[key]), 'bad']); });
    }
    box.innerHTML = kv(rows);
  }

  function renderBackup(backup, restoreVerify, offsite) {
    var box = document.getElementById('opsBackup');
    if (!box) return;
    if (!backup) {
      box.innerHTML = kv([['状态', '云端快照源已迁走', 'warn'], ['备份灯', '见上方「备份」行（云端 / 本地）', '']]);
      return;
    }
    var rows = [
      ['最近备份', fmtTime(backup.time), ''],
      ['快照', backup.snapshot || '—', ''],
      ['文件数', Number.isFinite(backup.files) ? backup.files.toLocaleString('zh-CN') : '—', ''],
      ['归档大小', EI.fmt.bytes(backup.archive_bytes), ''],
      ['耗时', Number.isFinite(backup.duration_seconds) ? backup.duration_seconds + ' 秒' : '—', ''],
      ['文件恢复验证', backup.file_restore_verified ? '通过' : '未通过', backup.file_restore_verified ? 'ok' : 'bad']
    ];
    if (restoreVerify) {
      rows.push(['运行时恢复验证', restoreVerify.runtime_restore_verified ? '通过' : '未通过', restoreVerify.runtime_restore_verified ? 'ok' : 'bad']);
      rows.push(['网络隔离', restoreVerify.network_isolated ? '通过' : '未通过', restoreVerify.network_isolated ? 'ok' : 'bad']);
      rows.push(['生产家目录隐藏', restoreVerify.production_home_hidden ? '通过' : '未通过', restoreVerify.production_home_hidden ? 'ok' : 'bad']);
      rows.push(['组件启动', restoreVerify.components_startup_verified ? '通过' : '未通过', restoreVerify.components_startup_verified ? 'ok' : 'bad']);
    }
    if (offsite) {
      if (offsite.enabled === false) rows.push(['异地备份', '未启用：' + (offsite.reason || '未配置目的地'), 'warn']);
      else {
        var fresh = offsite.local_verified_at && Date.now() - Date.parse(offsite.local_verified_at) < 48 * 3600 * 1000;
        rows.push(['异地备份', offsite.transferred && fresh ? '本机已接收并通过解密校验' : '等待接收或校验已超过 48 小时', offsite.transferred && fresh ? 'ok' : 'warn']);
      }
    }
    box.innerHTML = kv(rows);
  }

  function renderMail(mail) {
    var box = document.getElementById('opsMail');
    if (!box) return;
    if (!mail) {
      box.innerHTML = kv([['状态', '尚无投递记录', 'warn']]);
      return;
    }
    var failed = mail.delivery_failed === true || mail.delivery_uncertain === true;
    box.innerHTML = kv([
      ['配置', mail.configured ? '已配置' : '未配置', mail.configured ? 'ok' : 'bad'],
      ['本轮发送', Number.isFinite(mail.sent) ? String(mail.sent) : '—', ''],
      ['累计发送', Number.isFinite(mail.sent_total) ? String(mail.sent_total) : '尚未记录', ''],
      ['最近发送', fmtTime(mail.last_sent_at), ''],
      ['待发队列', Number.isFinite(mail.pending) ? String(mail.pending) : '—', mail.pending ? 'warn' : 'ok'],
      ['投递失败', failed ? '是' : '否', failed ? 'bad' : 'ok'],
      ['最近更新', fmtTime(mail.time), '']
    ]);
  }

  function renderPorts(ports) {
    var list = document.getElementById('opsPorts');
    if (!list) return;
    if (!Array.isArray(ports) || !ports.length) {
      list.innerHTML = '<div class="item"><span class="meta"><b>没有端口数据</b><span>只读探测暂不可读</span></span></div>';
      return;
    }
    list.innerHTML = ports.map(function (item) {
      return '<div class="item"><span class="meta"><b>' + esc(item.label || ('端口 ' + item.port)) + '</b>' +
        '<span>' + esc(String(item.port)) + '</span></span>' +
        '<span class="tail">' + tag(item.open ? '监听中' : '不可达', item.open ? 'ok' : 'bad') + '</span></div>';
    }).join('');
  }

  function localFactsOf(overview) {
    var local = (overview && overview.local) || {};
    return {
      online: local.online === true,
      heartbeatAgeSeconds: local.heartbeatAgeSeconds,
      factsAgeSeconds: local.factsAgeSeconds,
      facts: local.facts || null
    };
  }

  function renderDual(data, overview) {
    var box = document.getElementById('opsDual');
    if (!box) return;
    var services = Array.isArray(data.services) ? data.services : [];
    var resident = services.filter(function (item) { return item.unit !== ONDEMAND; });
    var active = resident.filter(function (item) { return (item.state || {}).ActiveState === 'active'; }).length;
    var disk = (data.host && data.host.disk) || (overview && overview.disk) || null;
    var mem = overview && overview.memory;
    var backup = overview && overview.backup;
    var L = localFactsOf(overview);
    var lf = L.facts;
    var lunits = (lf && lf.units) || [];
    var lactive = lunits.filter(function (u) { return u.state === 'active'; }).length;
    var ldisk = (lf && (lf.disks || []).filter(function (d) { return d.mount === '/'; })[0]) || null;
    var lb = lf && lf.backup;

    var cloudBackupLabel = backup && backup.health === 'healthy' ? '正常'
      : backup && backup.health === 'degraded' ? '降级'
      : backup && backup.health === 'stale' ? '数据过期' : backup && backup.health ? '异常' : '未就绪';

    EI.dualTable(box, {
      localOnline: L.online,
      noteEl: document.getElementById('opsDualNote'),
      offlineText: L.heartbeatAgeSeconds === null ? '从未收到心跳'
        : (L.heartbeatAgeSeconds < 60 ? '刚刚失联' : '已 ' + Math.round(L.heartbeatAgeSeconds / 60) + ' 分钟'),
      lastKnown: L.factsAgeSeconds === null ? '' : '最后值 ' + Math.round(L.factsAgeSeconds / 60) + ' 分钟前',
      rows: [
        { label: '服务',
          cloud: resident.length ? EI.dualCell(active + '/' + resident.length, '', active / resident.length * 100,
            '常驻单元运行中', active < resident.length ? 'warn' : '') : EI.dualGhost('快照源已迁走'),
          local: lf ? EI.dualCell(lactive + '/' + lunits.length, '', lunits.length ? lactive / lunits.length * 100 : 0,
            'user 单元运行中', lactive < lunits.length ? 'warn' : '') : EI.dualGhost('等待首次上报') },
        { label: '磁盘',
          cloud: disk ? EI.dualCell(Math.round(Number(disk.percent) || 0), '%', Number(disk.percent) || 0,
            '剩余 ' + EI.fmt.bytes(disk.free), EI.dualTone(disk.percent, 75, 90)) : EI.dualGhost('不可读'),
          local: ldisk ? EI.dualCell(Math.round(ldisk.used_gb) + '', 'G', ldisk.pct,
            '共 ' + Math.round(ldisk.total_gb) + 'G · 剩 ' + Math.round(ldisk.free_gb) + 'G',
            EI.dualTone(ldisk.pct, 75, 90)) : EI.dualGhost('等待首次上报') },
        { label: '内存',
          cloud: mem ? EI.dualCell(Math.round(Number(mem.percent) || 0), '%', Number(mem.percent) || 0,
            EI.fmt.bytes(mem.usedBytes) + ' / ' + EI.fmt.bytes(mem.totalBytes),
            EI.dualTone(mem.percent, 70, 88)) : EI.dualGhost('不可读'),
          local: lf && lf.memory ? EI.dualCell(lf.memory.pct, '%', lf.memory.pct,
            (Math.round(lf.memory.used_mb / 102.4) / 10) + 'G / ' + (Math.round(lf.memory.total_mb / 102.4) / 10) + 'G',
            EI.dualTone(lf.memory.pct, 70, 88)) : EI.dualGhost('等待首次上报') },
        { label: '运行',
          cloud: EI.dualCell(fmtDuration(Number(overview && overview.uptimeSeconds) || 0), '', null,
            (overview && overview.host && overview.host.hostname) || '', ''),
          local: lf ? EI.dualCell(fmtDuration(Number(lf.uptime_s) || 0), '', null, lf.host || '', '')
            : EI.dualGhost('等待首次上报') },
        { label: '备份',
          cloud: '<div class="dr-v"><b class="dr-tag ' + (backup && backup.health === 'healthy' ? 'ok' : backup && backup.health ? 'warn' : '') + '">' +
            esc(cloudBackupLabel) + '</b><small class="dr-f">' +
            esc(backup && backup.backupSetId ? String(backup.backupSetId).replace('T', ' ').slice(0, 16) : '无快照') + '</small></div>',
          local: lb ? '<div class="dr-v"><b class="dr-tag ' + (lb.ok ? 'ok' : 'bad') + '">' + esc(lb.ok ? '成功' : '失败') + '</b>' +
            '<small class="dr-f">' + esc((lb.snapshot_size || '—') + (lb.finished_at ? ' · ' + String(lb.finished_at).slice(5, 16).replace('T', ' ') : '')) + '</small></div>'
            : EI.dualGhost('还没有状态文件') }
      ]
    });
  }

  function renderLocalServices(facts, online) {
    var list = document.getElementById('opsLocalServices');
    var meta = document.getElementById('opsLocalMeta');
    if (!list) return;
    if (!facts) {
      list.innerHTML = '<div class="item"><span class="meta"><b>还没有本机上报</b><span>本地心跳到达后自动出现</span></span></div>';
      if (meta) meta.textContent = '';
      return;
    }
    var units = (facts.units || []).concat((facts.timers || []).map(function (t) {
      return { name: t.name + '.timer', state: t.state, sub: t.next ? '下次 ' + String(t.next).slice(5, 16) : '' };
    }));
    var active = units.filter(function (u) { return u.state === 'active'; }).length;
    list.innerHTML = units.map(function (u) {
      var running = u.state === 'active';
      return '<div class="item"><span class="icon">' + EI.icon('ops') + '</span>' +
        '<span class="meta"><b>' + esc(String(u.name || '').replace(/\.(service|timer)$/, '')) + '</b>' +
        '<span>' + esc(u.sub || u.state || '—') + '</span></span>' +
        '<span class="tail">' + tag(running ? '运行中' : String(u.state || '未知'), running ? 'ok' : 'bad') + '</span></div>';
    }).join('');
    if (meta) meta.textContent = active + '/' + units.length + ' 运行中 · ' + (online ? '在线' : '离线（最后已知）');
  }

  function renderLocalPorts(facts) {
    var list = document.getElementById('opsLocalPorts');
    if (!list) return;
    var ports = (facts && facts.ports) || [];
    if (!ports.length) {
      list.innerHTML = '<div class="item"><span class="meta"><b>没有本机端口数据</b><span>等待本机上报</span></span></div>';
      return;
    }
    list.innerHTML = ports.map(function (item) {
      return '<div class="item"><span class="meta"><b>端口 ' + esc(String(item.port)) + '</b>' +
        '<span>' + esc(String(item.addr || '')) + '</span></span>' +
        '<span class="tail">' + tag('监听中', 'ok') + '</span></div>';
    }).join('');
  }

  function load() {
    if (state.busy) return;
    state.busy = true;
    var stamp = document.getElementById('opsStamp');
    if (stamp) stamp.textContent = '正在读取…';
    Promise.all([
      EI.api('/api/ops/logs'),
      EI.api('/api/overview').catch(function () { return null; })
    ]).then(function (results) {
      var data = results[0] || {};
      var overview = results[1];
      renderDual(data, overview);
      var _lf = localFactsOf(overview);
      renderLocalServices(_lf.facts, _lf.online);
      renderLocalPorts(_lf.facts);
      renderServices(data.services);
      renderHost(data.host, overview);
      renderAlerts(data.monitorState);
      renderBackup(data.backup, data.restoreVerify, data.offsite);
      renderMail(data.mailStatus);
      renderPorts(data.host && data.host.ports);
      if (stamp) stamp.textContent = '更新于 ' + fmtTime(data.sampledAt) + (data.stale ? '（快照偏旧）' : '');
    }).catch(function (error) {
      if (stamp) stamp.textContent = '读取失败：' + (error.message || '未知错误');
      var list = document.getElementById('opsServices');
      if (list) list.innerHTML = '<div class="item"><span class="meta"><b>巡检数据暂不可读</b><span>请稍后刷新</span></span></div>';
    }).finally(function () {
      state.busy = false;
    });
  }

  EI.pages.ops = {
    mount: function () {
      build();
      load();
      if (state.timer) clearInterval(state.timer);
      state.timer = setInterval(function () {
        if (document.visibilityState === 'visible' && EI.state.page === 'ops') load();
      }, 30000);
    },
    refresh: function () { load(); }
  };
})();
