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
      '<div class="stats" id="opsStats">' +
        statCard('services', '服务', 'ops') + statCard('disk', '磁盘', 'library') +
        statCard('mem', '内存', 'overview') + statCard('alerts', '告警', 'alert') +
      '</div>' +
      '<div class="section-head"><h2>关键服务</h2><span class="more small muted" id="opsServicesMeta"></span></div>' +
      '<div class="list" id="opsServices"></div>' +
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
      '<div class="section-head"><h2>本地端口</h2><span class="more small muted">只读探测</span></div>' +
      '<div class="list" id="opsPorts"></div>' +
      '<p class="small muted" style="margin-top:14px">数据来自服务器本地巡检快照与只读探测，每 30 秒刷新；此页不写入任何状态。' +
        '完整历史曲线在「监控面板」中。</p>';
    document.getElementById('opsRefresh').addEventListener('click', load);
  }

  function renderServices(services) {
    var list = document.getElementById('opsServices');
    var meta = document.getElementById('opsServicesMeta');
    if (!list) return;
    if (!Array.isArray(services) || !services.length) {
      list.innerHTML = '<div class="item"><span class="meta"><b>没有服务数据</b><span>巡检快照暂不可读</span></span></div>';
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
      box.innerHTML = kv([['状态', '尚无备份记录', 'warn']]);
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

  function renderStats(data, overview) {
    var services = Array.isArray(data.services) ? data.services : [];
    var resident = services.filter(function (item) { return item.unit !== ONDEMAND; });
    var active = resident.filter(function (item) { return (item.state || {}).ActiveState === 'active'; }).length;
    setStat('services', active + '/' + resident.length, '', resident.length ? active / resident.length * 100 : 0,
      resident.length ? '常驻服务运行中' : '无服务数据', active < resident.length ? 'warn' : '');
    var disk = (data.host && data.host.disk) || (overview && overview.disk) || null;
    if (disk) {
      var diskPercent = Number(disk.percent) || 0;
      setStat('disk', diskPercent, '%', diskPercent,
        '剩余 ' + EI.fmt.bytes(disk.free), diskPercent >= 90 ? 'bad' : diskPercent >= 75 ? 'warn' : '');
    } else setStat('disk', '—', '', 0, '不可读');
    var mem = overview && overview.memory;
    if (mem) {
      var memPercent = Number(mem.percent) || 0;
      setStat('mem', memPercent, '%', memPercent,
        EI.fmt.bytes(mem.usedBytes) + ' / ' + EI.fmt.bytes(mem.totalBytes), memPercent >= 88 ? 'bad' : memPercent >= 70 ? 'warn' : '');
    } else setStat('mem', '—', '', 0, '不可读');
    var counts = data.monitorState && data.monitorState.counts;
    var alertTotal = counts ? Object.keys(counts).reduce(function (sum, key) { return sum + (Number(counts[key]) > 0 ? Number(counts[key]) : 0); }, 0) : 0;
    setStat('alerts', alertTotal, '项', alertTotal ? 100 : 0, alertTotal ? '需要查看巡检告警' : '当前无告警', alertTotal ? 'bad' : '');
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
      renderStats(data, overview);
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
