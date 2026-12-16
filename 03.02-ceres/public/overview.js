/* Entry Infinity · overview.js — 总览：系统状态 + 继续阅读 + 最近文件 + 快捷入口 */
(function () {
  'use strict';
  var EI = window.EI;
  EI.pages = EI.pages || {};

  function statCard(key, label, iconName) {
    return '<div class="stat" id="stat-' + key + '">' +
      '<div class="k">' + EI.icon(iconName) + label + '</div>' +
      '<div class="v">—</div><div class="meter"><i style="width:0"></i></div><div class="foot">读取中</div></div>';
  }

  function setStat(key, value, unit, percent, foot, tone) {
    var el = document.getElementById('stat-' + key);
    if (!el) return;
    el.querySelector('.v').innerHTML = EI.esc(value) + (unit ? '<small>' + EI.esc(unit) + '</small>' : '');
    var bar = el.querySelector('.meter i');
    bar.style.width = Math.max(0, Math.min(100, percent || 0)) + '%';
    bar.className = tone || '';
    el.querySelector('.foot').textContent = foot || '';
  }

  function uptimeText(seconds) {
    var d = Math.floor(seconds / 86400);
    var h = Math.floor((seconds % 86400) / 3600);
    if (d > 0) return d + ' 天 ' + h + ' 小时';
    return h + ' 小时 ' + Math.floor((seconds % 3600) / 60) + ' 分';
  }

  function loadStats() {
    EI.api('/api/overview').then(function (data) {
      var cpu = data.cpu || {};
      var mem = data.memory || {};
      var disk = data.disk || {};
      var load = Array.isArray(data.loadAverage) ? data.loadAverage[0] : 0;
      setStat('cpu', Math.round(Number(cpu.percent) || 0), '%', Number(cpu.percent) || 0,
        (cpu.cores || '—') + ' 核 · 负载 ' + (Number(load) || 0).toFixed(2), Number(cpu.percent) > 85 ? 'bad' : Number(cpu.percent) > 60 ? 'warn' : '');
      setStat('mem', EI.fmt.bytes(mem.usedBytes), '', Number(mem.percent) || 0,
        '共 ' + EI.fmt.bytes(mem.totalBytes) + ' · 可用 ' + EI.fmt.bytes(mem.availableBytes),
        Number(mem.percent) > 88 ? 'bad' : Number(mem.percent) > 70 ? 'warn' : '');
      setStat('disk', EI.fmt.bytes(disk.usedBytes), '', Number(disk.percent) || 0,
        '共 ' + EI.fmt.bytes(disk.totalBytes) + ' · 剩余 ' + EI.fmt.bytes(disk.availableBytes),
        Number(disk.percent) > 90 ? 'bad' : Number(disk.percent) > 75 ? 'warn' : '');
      setStat('up', uptimeText(Number(data.uptimeSeconds) || 0), '', 100,
        (data.host ? data.host.hostname + ' · ' + (data.host.node || '') : ''), '');
      renderBackup(data.backup);
    }).catch(function () {
      ['cpu', 'mem', 'disk', 'up'].forEach(function (key) {
        var el = document.getElementById('stat-' + key);
        if (el) el.querySelector('.foot').textContent = '数据暂不可读';
      });
    });
  }

  function renderReading(books, docs) {
    var box = document.getElementById('readingCards');
    var items = [];
    (docs || []).forEach(function (doc) {
      items.push({
        kind: 'doc', id: doc.id, title: doc.name, by: (doc.projectName || doc.folder || '资料库') + ' · ' + (doc.ext || '').replace('.', '').toUpperCase(),
        percent: Math.round(Number(doc.percent) || 0), updated: doc.updatedAt,
        open: function () { EI.reader.open(doc.id); }
      });
    });
    (books || []).forEach(function (book) {
      items.push({
        kind: 'book', title: book.title, by: book.author || '书库', percent: book.readStatus === 2 ? 100 : book.readStatus === 1 ? 50 : 0,
        updated: book.statusUpdatedAt, open: function () { EI.reader.openBook(book.url, book.title, book.author); }
      });
    });
    items.sort(function (a, b) { return (Date.parse(b.updated) || 0) - (Date.parse(a.updated) || 0); });
    EI.renderReadingCards(box, items, {
      limit: 6,
      emptyTitle: '还没有阅读记录',
      emptyText: '上传 PDF、Word 或 Markdown 后打开阅读，位置会自动记住。',
      onOpen: function (item) { item.open(); }
    });
  }

  function renderBackup(backup) {
    var box = document.getElementById('backupCard');
    if (box) EI.renderBackupHealth(box, backup);
  }

  function loadReading() {
    var booksReq = EI.api('/api/reading/recent?limit=6').catch(function () { return { items: [] }; });
    var docsReq = EI.api('/api/library/reading/recent?limit=6').catch(function () { return { items: [] }; });
    Promise.all([booksReq, docsReq]).then(function (out) {
      renderReading(out[0].items || [], out[1].items || []);
    });
  }

  function renderRecentFiles(files) {
    var box = document.getElementById('recentFiles');
    var list = (files || []).slice(0, 6);
    if (!list.length) {
      box.innerHTML = '<div class="item"><span class="icon">' + EI.icon('upload') + '</span><span class="meta"><b>还没有文件</b><span>上传 PDF、Word、Markdown 或 Excel 开始使用</span></span><a class="btn btn-sm" href="#/library">去上传</a></div>';
      return;
    }
    box.innerHTML = list.map(function (file) {
      return '<div class="item">' +
        '<span class="icon">' + EI.icon(iconFor(file.ext)) + '</span>' +
        '<span class="meta"><a class="name" href="#" data-open="' + file.id + '">' + EI.esc(file.name) + '</a>' +
        '<span>' + EI.esc(file.project ? '项目文件' : (file.folder || '根目录')) + ' · ' + EI.fmt.bytes(file.size) + ' · ' + EI.esc(EI.fmt.when(file.created)) + '</span></span>' +
        '<span class="tail"><button class="btn btn-sm" data-read="' + file.id + '">阅读</button></span></div>';
    }).join('');
  }

  function iconFor(ext) {
    var map = { '.pdf': 'file', '.docx': 'file', '.md': 'memo', '.txt': 'memo', '.xlsx': 'file', '.epub': 'book', '.pptx': 'file' };
    return map[ext] || 'file';
  }
  EI.iconFor = iconFor;

  function loadFiles() {
    var data = EI.state && EI.state.library;
    if (data && data.files) { renderRecentFiles(data.files); return; }
    // 侧栏配额已经拉过一次 /api/library/files（app.js loadQuota），这里别再发一遍。
    // 先等它的 ei:library 事件，600ms 内没等到（例如接口失败）才自己兜底请求。
    var settled = false;
    var onLibrary = function (event) {
      if (settled) return;
      settled = true;
      document.removeEventListener('ei:library', onLibrary);
      renderRecentFiles((event.detail && event.detail.files) || []);
    };
    document.addEventListener('ei:library', onLibrary);
    setTimeout(function () {
      if (settled) return;
      settled = true;
      document.removeEventListener('ei:library', onLibrary);
      EI.api('/api/library/files').then(function (value) {
        renderRecentFiles(value.files || []);
      }).catch(function () {
        document.getElementById('recentFiles').innerHTML = '<div class="empty">资料库暂不可读</div>';
      });
    }, 600);
  }

  function renderHero() {
    var node = document.getElementById('overviewGreeting');
    if (!node) return;
    var hour = new Date().getHours();
    var greet = hour < 6 ? '夜深了' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
    var name = EI.state && EI.state.user && EI.state.user.username ? EI.state.user.username : '';
    node.textContent = name ? greet + '，' + name : '你的私人工作台';
  }

  function renderQuick() {
    var role = EI.state.user ? EI.state.user.role : 'user';
    var cards = [
      { href: '#/pdlm', icon: 'memo', title: '文档库', desc: '档案 · 记忆 · 会话统一检索', tone: 'book' },
      { href: '#/library', icon: 'library', title: '资料库', desc: '文件、项目与全文搜索', tone: 'library' },
      { href: '#/share', icon: 'spark', title: '分享', desc: 'GitHub 与 Agent Skill 长期索引', tone: 'book' }
    ];
    EI.visibleServices(role).forEach(function (item) {
      if (item.key === 'chat-infinity') return;
      cards.push({
        href: item.href, icon: item.icon || 'external',
        title: item.key === 'calibre' ? 'Calibre 书库' : item.label,
        desc: item.desc || '',
        tone: item.key === 'dsh' ? 'work' : 'book'
      });
    });
    if (role === 'owner' || role === 'admin' || role === 'viewer') {
      cards.push({ href: '#/ops', icon: 'ops', title: '运维控制台', desc: '服务、监控、备份与告警', tone: 'ops' });
    }
    document.getElementById('quickLinks').innerHTML = cards.map(function (item) {
      var external = item.href.indexOf('#') !== 0 && item.href.indexOf('/chat/') !== 0 && item.href.indexOf('/dsh') !== 0;
      return '<a class="quick-card tone-' + item.tone + '" href="' + item.href + '"' + (external ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' +
        '<span class="quick-icon">' + EI.icon(item.icon) + '</span>' +
        '<span class="quick-copy"><b>' + EI.esc(item.title) + '</b><span>' + EI.esc(item.desc) + '</span></span>' +
        '<span class="quick-arrow">' + (external ? '↗' : '→') + '</span></a>';
    }).join('');
  }

  var state = { timer: 0, files: [] };

  EI.pages.overview = {
    mount: function () {
      renderHero();
      document.getElementById('statGrid').innerHTML =
        statCard('cpu', 'CPU', 'ops') + statCard('mem', '内存', 'overview') +
        statCard('disk', '磁盘', 'library') + statCard('up', '运行', 'spark');
      loadStats();
      loadReading();
      loadFiles();
      renderQuick();
      document.getElementById('recentFiles').addEventListener('click', function (event) {
        var read = event.target.closest('[data-read]');
        var open = event.target.closest('[data-open]');
        if (read) { event.preventDefault(); EI.reader.open(read.dataset.read); }
        else if (open) { event.preventDefault(); EI.reader.open(open.dataset.open); }
      });
      document.addEventListener('ei:library', function (event) {
        if (event.detail && event.detail.files) renderRecentFiles(event.detail.files);
      });
      state.timer = setInterval(function () { loadStats(); }, 15000);
    },
    refresh: function () { loadStats(); loadReading(); loadFiles(); }
  };
})();
