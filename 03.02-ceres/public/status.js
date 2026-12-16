(function () {
  'use strict';
  var stateText = { running: '运行', dormant: '休眠', down: '异常', off: '离线' };
  var stateClass = { running: 'ok', dormant: 'idle', down: 'bad', off: 'off' };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function fmtMb(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes)) return null;
    return Math.round(bytes / 1024 / 1024) + ' MB';
  }

  function card(svc) {
    var box = el('article', 'card ' + (stateClass[svc.state] || 'off'));
    var head = el('div', 'card-head');
    head.append(el('h2', null, svc.label), el('span', 'badge', stateText[svc.state] || svc.state));
    box.append(head);
    box.append(el('p', 'unit', svc.unit || '—'));
    if (svc.port) box.append(el('p', 'meta', '端口 127.0.0.1:' + svc.port + (svc.portOpen ? ' · 已监听' : ' · 未监听')));
    if (svc.note) box.append(el('p', 'note', svc.note));

    if (svc.prefix && svc.activation !== 'off') {
      var row = el('div', 'actions');
      var a = el('a', 'open', svc.state === 'dormant' ? '唤醒并打开' : '打开');
      a.href = svc.prefix;
      row.append(a);
      box.append(row);
    }
    return box;
  }

  function render(data) {
    var cards = document.getElementById('cards');
    cards.replaceChildren();
    (data.services || []).forEach(function (svc) { cards.append(card(svc)); });

    var sys = data.system || {};
    var bits = [];
    if (typeof sys.memory_available_mb === 'number') bits.push('可用内存 ' + sys.memory_available_mb + ' MB');
    if (typeof sys.disk_used_percent === 'number') bits.push('磁盘 ' + sys.disk_used_percent + '%');
    if (typeof sys.backup_age_hours === 'number') bits.push('最近备份 ' + sys.backup_age_hours.toFixed(1) + ' 小时前');
    if (typeof sys.dsh_memory_current_mb === 'number' && typeof sys.dsh_memory_max_mb === 'number') {
      bits.push('DSH 内存 ' + sys.dsh_memory_current_mb + '/' + sys.dsh_memory_max_mb + ' MB');
    }
    if (typeof sys.dsh_restarts === 'number') bits.push('DSH 重启 ' + sys.dsh_restarts + ' 次');
    bits.push('空闲回收阈值 ' + Math.round(data.idleSeconds / 60) + ' 分钟');
    document.getElementById('summary').textContent = bits.join(' · ');

    var banner = document.getElementById('maintenance');
    if (data.maintenance) banner.removeAttribute('hidden');
    else banner.setAttribute('hidden', '');
  }

  async function load() {
    try {
      var r = await fetch('/api/services', { credentials: 'same-origin', cache: 'no-store' });
      if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); return; }
      var data = await r.json();
      if (!data.ok) throw new Error(data.error || '状态不可读');
      render(data);
    } catch (error) {
      document.getElementById('summary').textContent = '状态读取失败：' + error.message;
    }
  }

  async function start() {
    try {
      var r = await fetch('/api/session', { credentials: 'same-origin', cache: 'no-store' });
      var s = await r.json();
      if (!s.authenticated) { location.href = '/login?next=' + encodeURIComponent(location.pathname); return; }
      document.getElementById('identity').textContent = s.user.username;
    } catch (e) { /* 状态页仍可显示公开部分 */ }
    await load();
    setInterval(load, 30000);
  }

  start();
})();
