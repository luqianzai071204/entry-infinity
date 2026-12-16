/* Entry Infinity · overview.js — 总览：系统状态 + 继续阅读 + 最近文件 + 快捷入口 */
(function () {
  'use strict';
  var EI = window.EI;
  EI.pages = EI.pages || {};

  /* ---- 系统状态：云端 / 本地 左右并排 -------------------------------------
     左列永远是"跑这个页面的机器"（云端 ECS），右列是本机（家庭服务器）推上来的事实。
     本地靠心跳判定在线：连丢 3 个 30 秒心跳即判离线，此时保留最后已知值并整列压暗，
     不隐藏、不留空白——离线本身就是要看见的信息。 */
  function gb(bytes) { return EI.fmt.bytes(bytes); }

  function uptimeText(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '—';
    var total = Math.round(seconds);
    var day = Math.floor(total / 86400);
    var hour = Math.floor((total % 86400) / 3600);
    if (day) return day + ' 天 ' + hour + ' 小时';
    var minute = Math.floor((total % 3600) / 60);
    return hour ? hour + ' 小时 ' + minute + ' 分' : minute + ' 分';
  }

  function localDisk(facts, mount) {
    var list = (facts && facts.disks) || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].mount === mount) return list[i];
    }
    return null;
  }

  function backupCell(title, foot, tone) {
    return '<div class="dr-v"><b class="dr-tag ' + (tone || '') + '">' + EI.esc(title) + '</b>' +
      '<small class="dr-f">' + EI.esc(foot || '') + '</small></div>';
  }

  function renderDual(data) {
    var grid = document.getElementById('statGrid');
    if (!grid) return;
    var cpu = data.cpu || {}, mem = data.memory || {}, disk = data.disk || {};
    var local = data.local || {};
    var lf = local.facts || null;
    var online = local.online === true;
    var lcpu = (lf && lf.cpu) || {};
    var lmem = lf && lf.memory;
    var ld = localDisk(lf, '/');
    var cb = data.backup || {};
    var lb = lf && lf.backup;
    var cloudLabel = cb.health === 'healthy' ? '正常' : cb.health === 'degraded' ? '降级'
      : cb.health === 'stale' ? '数据过期' : cb.health ? '异常' : '未就绪';

    EI.dualTable(grid, {
      localOnline: online,
      noteEl: document.getElementById('dualNote'),
      offlineText: local.heartbeatAgeSeconds === null ? '从未收到心跳'
        : (local.heartbeatAgeSeconds < 60 ? '刚刚失联' : '已 ' + Math.round(local.heartbeatAgeSeconds / 60) + ' 分钟'),
      lastKnown: local.factsAgeSeconds === null ? '' : '最后值 ' + Math.round(local.factsAgeSeconds / 60) + ' 分钟前',
      rows: [
        { label: 'CPU',
          cloud: EI.dualCell(Math.round(Number(cpu.percent) || 0), '%', Number(cpu.percent) || 0,
            (cpu.cores || '—') + ' 核 · 负载 ' + (Number((data.loadAverage || [0])[0]) || 0).toFixed(2),
            EI.dualTone(cpu.percent, 60, 85)),
          local: lf ? EI.dualCell(Math.round(Number(lcpu.pct) || 0), '%', Number(lcpu.pct) || 0,
            (lcpu.cores || '—') + ' 核 · 负载 ' + (Number((lf.load || [0])[0]) || 0).toFixed(2),
            EI.dualTone(lcpu.pct, 60, 85)) : EI.dualGhost('等待首次上报') },
        { label: '内存',
          cloud: EI.dualCell(gb(mem.usedBytes), '', Number(mem.percent) || 0,
            '共 ' + gb(mem.totalBytes) + ' · ' + Math.round(Number(mem.percent) || 0) + '%',
            EI.dualTone(mem.percent, 70, 88)),
          local: lmem ? EI.dualCell(Math.round(lmem.used_mb / 102.4) / 10 + '', 'G', lmem.pct,
            '共 ' + (Math.round(lmem.total_mb / 102.4) / 10) + 'G · ' + lmem.pct + '%',
            EI.dualTone(lmem.pct, 70, 88)) : EI.dualGhost('等待首次上报') },
        { label: '磁盘',
          cloud: EI.dualCell(gb(disk.usedBytes), '', Number(disk.percent) || 0,
            '共 ' + gb(disk.totalBytes) + ' · ' + Math.round(Number(disk.percent) || 0) + '%',
            EI.dualTone(disk.percent, 75, 90)),
          local: ld ? EI.dualCell(Math.round(ld.used_gb) + '', 'G', ld.pct,
            '共 ' + Math.round(ld.total_gb) + 'G · ' + ld.pct + '%',
            EI.dualTone(ld.pct, 75, 90)) : EI.dualGhost('等待首次上报') },
        { label: '运行',
          cloud: EI.dualCell(uptimeText(Number(data.uptimeSeconds) || 0), '', null,
            data.host ? data.host.hostname : '', ''),
          local: lf ? EI.dualCell(uptimeText(Number(lf.uptime_s) || 0), '', null, lf.host || '', '')
            : EI.dualGhost('等待首次上报') },
        { label: '备份',
          cloud: backupCell(cloudLabel,
            cb.backupSetId ? String(cb.backupSetId).replace('T', ' ').slice(0, 16) : (cb.code || '无快照'),
            cb.health === 'healthy' ? 'ok' : cb.health ? 'warn' : ''),
          local: lb ? backupCell(lb.ok ? '成功' : '失败',
            (lb.snapshot_size || '—') + (lb.finished_at ? ' · ' + String(lb.finished_at).slice(5, 16).replace('T', ' ') : ''),
            lb.ok ? 'ok' : 'bad') : EI.dualGhost('还没有状态文件') }
      ]
    });

    var lampCloud = document.getElementById('liveCloud');
    var lampLocal = document.getElementById('liveLocal');
    if (lampCloud) lampCloud.classList.toggle('off', false);
    if (lampLocal) lampLocal.classList.toggle('off', !online);

    var stamp = document.getElementById('statsStamp');
    if (stamp) stamp.textContent = online ? '云端 15 秒 · 本地 30 秒' : '本地离线 · 云端 15 秒';
  }

  function loadStats() {
    EI.api('/api/overview').then(function (data) {
      renderDual(data);
      renderBackup(data.backup);
    }).catch(function () {
      var stamp = document.getElementById('statsStamp');
      if (stamp) stamp.textContent = '数据暂不可读';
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
      document.getElementById('statGrid').innerHTML = '';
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
