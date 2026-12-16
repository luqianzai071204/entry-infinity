'use strict';

const $ = (sel) => document.querySelector(sel);

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function fmtBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function fmtDuration(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.round(seconds));
  const day = Math.floor(total / 86400);
  const hour = Math.floor((total % 86400) / 3600);
  const minute = Math.floor((total % 3600) / 60);
  if (day) return `${day} 天 ${hour} 小时`;
  if (hour) return `${hour} 小时 ${minute} 分`;
  return `${minute} 分 ${total % 60} 秒`;
}

function fmtTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function kv(rows) {
  const list = el('dl', 'kv');
  rows.forEach(([label, value, cls]) => {
    const row = el('div');
    row.append(el('dt', null, label), el('dd', cls, value));
    list.append(row);
  });
  return list;
}

function verdict(ok, yes = '通过', no = '未通过') {
  return ok ? yes : no;
}

const ONDEMAND_UNITS = new Set();

function renderServices(services) {
  const list = $('#services');
  list.textContent = '';
  if (!Array.isArray(services) || !services.length) {
    list.append(el('li', 'loading', '没有服务数据。'));
    $('#svc-summary').textContent = '';
    return;
  }
  const isOndemand = (service) => ONDEMAND_UNITS.has(String(service.unit || ''));
  const resident = services.filter((service) => !isOndemand(service));
  const ondemand = services.filter(isOndemand);
  let active = 0;
  resident.forEach((service) => {
    const state = service.state || {};
    const running = state.ActiveState === 'active';
    if (running) active += 1;
    const row = el('li');
    row.append(el('span', `dot ${running ? 'ok' : 'bad'}`));
    row.append(el('span', 'unit', String(service.unit || '').replace(/\.service$/, '')));
    row.append(el('span', 'tag', state.ActiveState || '未知'));
    const restarts = Number(state.NRestarts);
    if (Number.isFinite(restarts) && restarts > 0) {
      const tag = el('span', 'tag warn', `重启 ${restarts} 次（累计）`);
      tag.title = '这是服务自安装以来的累计重启次数，不代表近期不稳定';
      row.append(tag);
    }
    list.append(row);
  });
  ondemand.forEach((service) => {
    const state = service.state || {};
    const running = state.ActiveState === 'active';
    const row = el('li');
    row.append(el('span', `dot ${running ? 'ok' : 'idle'}`));
    row.append(el('span', 'unit', String(service.unit || '').replace(/\.service$/, '')));
    row.append(el('span', 'tag', running ? '运行中' : '按需启动'));
    list.append(row);
  });
  const parts = [`${active}/${resident.length} 常驻运行中`];
  if (ondemand.length) {
    const on = ondemand.filter((service) => (service.state || {}).ActiveState === 'active').length;
    parts.push(`按需 ${on}/${ondemand.length} 已启动`);
  }
  $('#svc-summary').textContent = parts.join(' · ');
}

function renderBackup(backup, restoreVerify) {
  const box = $('#backup');
  box.textContent = '';
  box.classList.remove('loading');
  if (!backup) {
    box.append(kv([['状态', '尚无备份记录', 'warn']]));
    return;
  }
  const rows = [
    ['最近备份', fmtTime(backup.time)],
    ['快照', backup.snapshot || '—'],
    ['文件数', Number.isFinite(backup.files) ? backup.files.toLocaleString('zh-CN') : '—'],
    ['归档大小', fmtBytes(backup.archive_bytes)],
    ['耗时', Number.isFinite(backup.duration_seconds) ? `${backup.duration_seconds} 秒` : '—'],
    ['文件恢复验证', verdict(backup.file_restore_verified), backup.file_restore_verified ? 'good' : 'bad'],
  ];
  if (restoreVerify) {
    rows.push(['运行时恢复验证', verdict(restoreVerify.runtime_restore_verified), restoreVerify.runtime_restore_verified ? 'good' : 'bad']);
    rows.push(['网络隔离', verdict(restoreVerify.network_isolated), restoreVerify.network_isolated ? 'good' : 'bad']);
    rows.push(['生产家目录隐藏', verdict(restoreVerify.production_home_hidden), restoreVerify.production_home_hidden ? 'good' : 'bad']);
    rows.push(['组件启动', verdict(restoreVerify.components_startup_verified), restoreVerify.components_startup_verified ? 'good' : 'bad']);
    if (Number.isFinite(restoreVerify.files_verified)) {
      rows.push(['校验文件数', restoreVerify.files_verified.toLocaleString('zh-CN')]);
    }
  }
  box.append(kv(rows));
}

function renderHost(host) {
  const box = $('#host');
  box.textContent = '';
  box.classList.remove('loading');
  if (!host) {
    box.append(kv([['状态', '主机数据不可读', 'warn']]));
    return;
  }
  const rows = [];
  if (host.disk) {
    rows.push(['磁盘占用', `${host.disk.percent}%（${fmtBytes(host.disk.used)} / ${fmtBytes(host.disk.total)}）`,
      host.disk.percent >= 90 ? 'bad' : host.disk.percent >= 75 ? 'warn' : 'good']);
    rows.push(['剩余空间', fmtBytes(host.disk.free)]);
    if (Number.isFinite(host.disk.reserved)) rows.push(['预留块（df 不计入）', fmtBytes(host.disk.reserved)]);
  } else {
    rows.push(['磁盘', '不可读', 'warn']);
  }
  if (Number.isFinite(host.uptime)) rows.push(['运行时长', fmtDuration(host.uptime)]);
  if (host.cert) {
    rows.push(['证书到期', `${host.cert.days} 天后`,
      host.cert.days < 14 ? 'bad' : host.cert.days < 30 ? 'warn' : 'good']);
  } else {
    rows.push(['证书', '不可读', 'warn']);
  }
  box.append(kv(rows));
}

function renderMail(mail) {
  const box = $('#mail');
  box.textContent = '';
  box.classList.remove('loading');
  if (!mail) {
    box.append(kv([['状态', '尚无投递记录', 'warn']]));
    return;
  }
  const failed = mail.delivery_failed === true || mail.delivery_uncertain === true;
  box.append(kv([
    ['配置', mail.configured ? '已配置' : '未配置', mail.configured ? 'good' : 'bad'],
    ['本轮发送', Number.isFinite(mail.sent) ? mail.sent : '—'],
    ['启用统计后累计发送', Number.isFinite(mail.sent_total) ? mail.sent_total : '尚未记录'],
    ['最近发送', fmtTime(mail.last_sent_at)],
    ['待发队列', Number.isFinite(mail.pending) ? mail.pending : '—', mail.pending ? 'warn' : 'good'],
    ['投递失败', failed ? '是' : '否', failed ? 'bad' : 'good'],
    ['最近发件人', mail.last_sender || '—'],
    ['发件人数量', Number.isFinite(mail.sender_count) ? mail.sender_count : '—'],
    ['最近更新', fmtTime(mail.time)],
  ]));
}

function renderMonitor(monitor) {
  const box = $('#monitor');
  box.textContent = '';
  box.classList.remove('loading');
  const counts = monitor && monitor.counts && typeof monitor.counts === 'object' ? monitor.counts : null;
  if (!counts) {
    box.append(kv([['状态', '尚无巡检记录', 'warn']]));
    return;
  }
  const active = Object.entries(counts).filter(([, value]) => Number(value) > 0);
  const total = active.reduce((sum, [, value]) => sum + Number(value), 0);
  if (!active.length) {
    box.append(kv([
      ['当前告警', '无', 'good'],
      ['巡检项目', Object.keys(counts).length],
      ['最近巡检', fmtTime(monitor.time)],
    ]));
    return;
  }
  const rows = [['当前告警', `${total} 项`, 'bad'], ['最近巡检', fmtTime(monitor.time)]];
  active.forEach(([key, value]) => rows.push([key, value, 'bad']));
  box.append(kv(rows));
}

function renderPorts(ports) {
  const list = $('#ports');
  list.textContent = '';
  if (!Array.isArray(ports) || !ports.length) {
    list.append(el('li', 'loading', '没有端口数据。'));
    return;
  }
  ports.forEach((item) => {
    const row = el('li');
    row.append(el('span', null, item.label || `端口 ${item.port}`));
    row.append(el('span', `num ${item.open ? 'good' : 'bad'}`, `${item.port} ${item.open ? '监听中' : '不可达'}`));
    list.append(row);
  });
}

function renderOffsite(offsite) {
  if (!offsite) return;
  if (offsite.enabled === false) {
    const box = $('#backup');
    if (box) box.append(el('p', 'tag warn', `异地备份未启用：${offsite.reason || '未配置目的地'}`));
  } else {
    const box = $('#backup');
    const fresh = offsite.local_verified_at && Date.now() - Date.parse(offsite.local_verified_at) < 48 * 3600 * 1000;
    if (box) box.append(el('p', offsite.transferred && fresh ? 'tag good' : 'tag warn', offsite.transferred && fresh ? `异地备份：本机已接收并通过解密校验 · ${fmtTime(offsite.local_verified_at)}` : '异地备份：等待本机接收或上次校验已超过 48 小时'));
  }
}

async function load() {
  $('#stamp').textContent = '正在读取…';
  let data;
  try {
    const response = await fetch('/api/ops/logs', { credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 401) {
      location.replace('/login');
      return;
    }
    data = await response.json();
  } catch {
    $('#stamp').textContent = '读取失败，稍后重试';
    return;
  }
  if (!data || data.ok === false) {
    $('#stamp').textContent = '巡检数据暂不可读';
    return;
  }
  renderServices(data.services);
  renderBackup(data.backup, data.restoreVerify);
  renderHost(data.host);
  renderMail(data.mailStatus);
  renderMonitor(data.monitorState);
  if (data.host) renderPorts(data.host.ports);
  renderOffsite(data.offsite);
  $('#stamp').textContent = `更新于 ${fmtTime(data.sampledAt)}${data.stale ? '（快照偏旧）' : ''}`;
}

$('#refresh').addEventListener('click', load);
load();
setInterval(load, 30000);
