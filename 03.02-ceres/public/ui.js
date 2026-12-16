/* Entry Infinity · ui.js — 唯一 UI 基础层：图标、请求、格式化、弹窗、toast、markdown、偏好 */
(function () {
  'use strict';
  var EI = (window.EI = window.EI || {});

  /* ---------- 图标（24 栅格，currentColor 描边） ---------- */
  var PATHS = {
    overview: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
    library: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    memo: '<path d="M5 3h9l5 5v13H5z"/><path d="M14 3v5h5"/><path d="M8 13h8M8 17h5"/>',
    chat: '<path d="M21 12a8 8 0 0 1-8 8H8l-4 3v-6a8 8 0 1 1 17-5z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9"/><path d="M16 3.1a4 4 0 0 1 0 7.8"/>',
    ops: '<path d="M3 12h4l2.5-7 4 14L16 12h5"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
    upload: '<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
    download: '<path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M4 19h16"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/>',
    restore: '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    file: '<path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h6v18H6a2 2 0 0 1-2-2z"/><path d="M20 5a2 2 0 0 0-2-2h-6v18h6a2 2 0 0 0 2-2z"/>',
    'arrow-left': '<path d="M19 12H5"/><path d="m11 6-6 6 6 6"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="m4 12 5 5L20 6"/>',
    alert: '<path d="M12 4 3 20h18z"/><path d="M12 10v4M12 17.5v.5"/>',
    logout: '<path d="M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/><path d="M15 17l5-5-5-5"/><path d="M20 12H9"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M18 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 13a8.5 8.5 0 1 1-9.9-8.4 7 7 0 0 0 9.9 8.4z"/>',
    'chevron-right': '<path d="m9 6 6 6-6 6"/>',
    play: '<path d="M7 4l12 8-12 8z"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>',
    terminal: '<path d="m5 7 5 5-5 5"/><path d="M13 17h6"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><path d="m6.3 6.3 2.8 2.8M14.9 14.9l2.8 2.8M17.7 6.3l-2.8 2.8M9.1 14.9l-2.8 2.8"/>'
  };
  function icon(name, cls) {
    var body = PATHS[name] || PATHS.file;
    return '<svg class="ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }
  EI.icon = icon;

  /* ---------- 基础工具 ---------- */
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  EI.esc = esc;

  function bytes(n) {
    n = Number(n);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n < 1024) return n + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
    return (n < 10 ? n.toFixed(1) : Math.round(n)) + ' ' + units[i];
  }
  function pct(n) {
    n = Number(n);
    return Number.isFinite(n) ? Math.round(n) + '%' : '—';
  }
  function when(iso) {
    var t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    var diff = (Date.now() - t) / 1000;
    if (diff < 60) return '刚刚';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    if (diff < 86400 * 30) return Math.floor(diff / 86400) + ' 天前';
    var d = new Date(t);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function date(iso) {
    var t = Date.parse(iso);
    if (!Number.isFinite(t)) return '—';
    var d = new Date(t);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  EI.fmt = { bytes: bytes, pct: pct, when: when, date: date };

  /* ---------- 请求 ---------- */
  EI.api = function (path, options) {
    options = options || {};
    var init = { credentials: 'same-origin', cache: 'no-store', headers: {} };
    if (options.method) init.method = options.method;
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    if (options.headers) Object.assign(init.headers, options.headers);
    return fetch(path, init).then(function (res) {
      if (res.status === 401 && location.pathname !== '/login') {
        location.href = '/login';
        throw new Error('需要登录');
      }
      var type = res.headers.get('Content-Type') || '';
      var done = type.indexOf('application/json') >= 0 ? res.json() : res.text().then(function (t) { return { ok: res.ok, text: t }; });
      return done.then(function (data) {
        if (!res.ok || (data && data.ok === false)) {
          var msg = (data && data.error) || (res.status === 403 ? '没有权限' : '请求失败');
          var err = new Error(msg);
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  };

  /* ---------- toast ---------- */
  var toastTimer = 0;
  EI.toast = function (message, kind) {
    var box = document.getElementById('toast');
    if (!box) return;
    box.innerHTML = '<div class="body ' + (kind || '') + '">' + icon(kind === 'bad' ? 'alert' : 'check') + '<span>' + esc(message) + '</span></div>';
    box.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.classList.remove('show'); }, 2600);
  };

  /* ---------- 弹窗 ---------- */
  function sheetEl() { return document.getElementById('sheet'); }
  EI.closeSheet = function () {
    var el = sheetEl();
    if (el) { el.classList.remove('open'); el.innerHTML = ''; }
  };
  EI.sheet = function (opts) {
    var el = sheetEl();
    if (!el) return;
    var close = function () { EI.closeSheet(); if (opts.onClose) opts.onClose(); };

    var fields = (opts.fields || []).map(function (f) {
      var id = 'f-' + f.name;
      var rows = f.rows || (String(f.value || '').length > 240 ? 8 : 3);
      var control = f.type === 'textarea'
        ? '<textarea class="input" id="' + id + '" rows="' + rows + '" placeholder="' + esc(f.placeholder || '') + '">' + esc(f.value || '') + '</textarea>'
        : '<input class="input" id="' + id + '" type="' + (f.type || 'text') + '" value="' + esc(f.value || '') + '" placeholder="' + esc(f.placeholder || '') + '"' + (f.required ? ' required' : '') + '>';
      return '<div><label for="' + id + '">' + esc(f.label) + '</label>' + control + '</div>';
    }).join('');

    var body = opts.body ? '<div class="sheet-body">' + opts.body + '</div>' : '';

    var buttons = (opts.actions && opts.actions.length)
      ? opts.actions.map(function (action, index) {
        var cls = 'btn ' + (action.primary ? 'btn-primary' : 'btn-ghost') + (action.danger ? ' btn-danger' : '');
        return '<button class="' + cls + '" data-action="' + index + '">' + esc(action.label || '确定') + '</button>';
      }).join('')
      : '<button class="btn btn-ghost" data-cancel>' + esc(opts.cancelText || '取消') + '</button>' +
        '<button class="btn btn-primary" data-ok>' + esc(opts.okText || '确定') + '</button>';

    el.innerHTML = '<div class="panel" role="dialog" aria-modal="true">' +
      '<h3>' + esc(opts.title || '') + '</h3>' +
      (opts.desc ? '<p class="desc">' + esc(opts.desc) + '</p>' : '') +
      body +
      (fields ? '<div class="fields">' + fields + '</div>' : '') +
      '<div class="actions">' + buttons + '</div></div>';
    el.classList.add('open');

    if (opts.actions && opts.actions.length) {
      el.querySelectorAll('[data-action]').forEach(function (node) {
        var action = opts.actions[Number(node.dataset.action)];
        node.addEventListener('click', function () {
          if (!action.onClick) { close(); return; }
          try {
            var keep = action.onClick(el);
            if (keep !== false && !action.keep) close();
          } catch (err) { EI.toast(err.message || '操作失败', 'bad'); }
        });
      });
    } else {
      el.querySelector('[data-cancel]').addEventListener('click', close);
      el.querySelector('[data-ok]').addEventListener('click', function () {
        var values = {};
        (opts.fields || []).forEach(function (f) {
          var node = document.getElementById('f-' + f.name);
          values[f.name] = node ? node.value.trim() : '';
        });
        Promise.resolve(opts.onOk ? opts.onOk(values) : null).then(function (keepOpen) {
          if (keepOpen !== true) close();
        }).catch(function (err) { EI.toast(err.message || '操作失败', 'bad'); });
      });
    }

    el.addEventListener('click', function (event) { if (event.target === el) close(); });
    if (opts.onMount) opts.onMount(el);
    var first = el.querySelector('input,textarea');
    if (first) first.focus();
  };

  EI.confirm = function (spec) {
    var opts = typeof spec === 'string' ? { title: spec } : (spec || {});
    return new Promise(function (resolve) {
      EI.sheet({
        title: opts.title || '确认',
        desc: opts.text || opts.desc || '',
        okText: opts.ok || '确定',
        cancelText: opts.cancel || '取消',
        onOk: function () { resolve(true); },
        onClose: function () { resolve(false); }
      });
    });
  };

  /* ---------- markdown（受控子集） ---------- */
  function inline(text) {
    return esc(text)
      .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, '<img alt="$1" src="$2" loading="lazy">')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }
  EI.md = function (source) {
    var lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
    var out = [], i = 0, list = null, para = [], table = null;
    function flushPara() { if (para.length) { out.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; } }
    function flushList() { if (list) { out.push('</' + list + '>'); list = null; } }
    function flushTable() { if (table) { out.push('</tbody></table>'); table = null; } }
    while (i < lines.length) {
      var line = lines[i];
      if (/^\s*$/.test(line)) { flushPara(); flushList(); flushTable(); i++; continue; }
      var fence = line.match(/^\s*(?:`{3,}|~{3,})\s*([\w+-]*)\s*$/);
      if (fence) {
        flushPara(); flushList(); flushTable();
        var code = [];
        i++;
        while (i < lines.length && !/^\s*(?:`{3,}|~{3,})\s*$/.test(lines[i])) { code.push(lines[i]); i++; }
        i++;
        out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>');
        continue;
      }
      var head = line.match(/^(#{1,4})\s+(.*)$/);
      if (head) { flushPara(); flushList(); flushTable(); var level = head[1].length; out.push('<h' + level + '>' + inline(head[2]) + '</h' + level + '>'); i++; continue; }
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { flushPara(); flushList(); flushTable(); out.push('<hr>'); i++; continue; }
      var quote = line.match(/^\s*>\s?(.*)$/);
      if (quote) { flushPara(); flushList(); flushTable(); out.push('<blockquote>' + inline(quote[1]) + '</blockquote>'); i++; continue; }
      if (/^\s*\|.*\|\s*$/.test(line)) {
        flushPara(); flushList();
        var cells = line.trim().replace(/^\||\|$/g, '').split('|').map(function (c) { return c.trim(); });
        if (!table) {
          var sep = (lines[i + 1] || '');
          if (/^\s*\|[\s:-|]+\|\s*$/.test(sep)) {
            table = true;
            out.push('<table><thead><tr>' + cells.map(function (c) { return '<th>' + inline(c) + '</th>'; }).join('') + '</tr></thead><tbody>');
            i += 2;
            continue;
          }
        }
        if (table) { out.push('<tr>' + cells.map(function (c) { return '<td>' + inline(c) + '</td>'; }).join('') + '</tr>'); i++; continue; }
      } else { flushTable(); }
      var ul = line.match(/^\s*[-*+]\s+(.*)$/);
      var ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        flushPara();
        var want = ul ? 'ul' : 'ol';
        if (list && list !== want) flushList();
        if (!list) { list = want; out.push('<' + list + '>'); }
        out.push('<li>' + inline((ul || ol)[1]) + '</li>');
        i++;
        continue;
      }
      flushList();
      para.push(line.trim());
      i++;
    }
    flushPara(); flushList(); flushTable();
    return out.join('\n');
  };

  /* ---------- 阅读卡：书与文档共用同一种卡片（总览与资料库共用） ---------- */
  EI.renderReadingCards = function (container, items, options) {
    if (!container) return;
    var opts = options || {};
    var list = (items || []).slice();
    if (opts.limit) list = list.slice(0, opts.limit);
    if (!list.length) {
      container.innerHTML = '<div class="card empty"><b>' + EI.esc(opts.emptyTitle || '还没有阅读记录') + '</b><span class="small">' + EI.esc(opts.emptyText || '打开任意文档或图书后，这里会按最近阅读排列。') + '</span></div>';
      return;
    }
    container.innerHTML = list.map(function (item, index) {
      var percent = Math.max(0, Math.min(100, Math.round(Number(item.percent) || 0)));
      return '<a class="rcard" href="#" data-rcard="' + index + '">' +
        '<div class="top"><span class="kind ' + (item.kind === 'doc' ? 'doc' : 'book') + '">' + (item.kind === 'doc' ? '文档' : '图书') + '</span>' +
        '<span class="spacer"></span><span class="small muted">' + EI.esc(EI.fmt.when(item.updated)) + '</span></div>' +
        '<b>' + EI.esc(item.title || '未命名') + '</b>' +
        '<span class="by">' + EI.esc(item.by || '') + '</span>' +
        '<span class="progress"><span class="bar"><i style="width:' + (percent > 0 ? Math.max(2, percent) : 0) + '%"></i></span><span>' + percent + '%</span></span>' +
        '</a>';
    }).join('');
    container.querySelectorAll('[data-rcard]').forEach(function (node) {
      node.addEventListener('click', function (event) {
        event.preventDefault();
        var item = list[Number(node.dataset.rcard)];
        if (item && typeof opts.onOpen === 'function') opts.onOpen(item);
      });
    });
  };

  /* ---------- 备份健康（BK-04）：只展示已发布的健康文件，不从作业退出码推断 ---------- */
  var BACKUP_TONE = { fresh: 'ok', passed: 'ok', stale: 'warn', failed: 'bad', missing: 'bad', unknown: '', retired: '' };
  var BACKUP_LABEL = { fresh: '新鲜', passed: '通过', stale: '过期', failed: '失败', missing: '缺失', unknown: '未知', retired: '已迁走' };
  var BACKUP_NAME = { library: '资料库', dsh: 'DSH', memos: '笔记', calibre: '书库', offsite: '离站', restore: '恢复演练' };
  EI.renderBackupHealth = function (container, backup) {
    if (!container) return;
    if (!backup || backup.available !== true) {
      container.hidden = false;
      container.innerHTML = '<div class="card flat"><div class="row wrap" style="gap:8px;align-items:center">' +
        '<span class="small muted">备份健康</span><span class="tag">未就绪</span>' +
        '<span class="spacer"></span><span class="small muted">' + EI.esc(backup && backup.code ? backup.code : 'NO_DATA') + '</span></div>' +
        '<p class="small muted" style="margin:8px 0 0">尚未读取到备份健康文件；这表示状态未知，不等于备份成功。</p></div>';
      return;
    }
    var tone = backup.health === 'healthy' ? 'ok' : (backup.health === 'degraded' || backup.health === 'stale') ? 'warn' : 'bad';
    var label = backup.health === 'healthy' ? '正常' : backup.health === 'degraded' ? '降级' : backup.health === 'stale' ? '数据过期' : '异常';
    var staleNote = backup.stale
      ? '<p class="small muted" style="margin:10px 0 0">健康文件已 ' + (backup.ageHours === null ? '长时间' : Math.round(Number(backup.ageHours)) + ' 小时') + ' 未更新，下面的状态不能当作当前结论。</p>'
      : '';
    var sources = (backup.sources || []).map(function (source) {
      var status = String(source.status || 'unknown');
      return '<span class="chip" title="' + EI.esc(source.error || '') + '">' + EI.esc(BACKUP_NAME[source.key] || source.key) +
        ' <b class="tag ' + (BACKUP_TONE[status] || '') + '">' + EI.esc(BACKUP_LABEL[status] || status) + '</b></span>';
    }).join('');
    var reasons = (backup.reasons || []).length
      ? '<p class="small muted" style="margin:10px 0 0">' + backup.reasons.map(function (reason) { return EI.esc(reason); }).join('；') + '</p>'
      : '';
    container.hidden = false;
    container.innerHTML = '<div class="card flat" style="cursor:pointer" data-backup-detail role="button" tabindex="0"><div class="row wrap" style="gap:8px;align-items:center">' +
      '<span class="small muted">备份健康</span><span class="tag ' + tone + '">' + label + '</span>' +
      '<span class="small muted">最近一致性快照 ' + EI.esc(backup.backupSetId ? String(backup.backupSetId).replace('T', ' ').slice(0, 16) : '未知') + '</span>' +
      '<span class="spacer"></span><span class="small muted">' + EI.esc(EI.fmt.when(backup.computedAt)) + ' 更新 · 查看详情</span></div>' +
      '<div class="row wrap" style="gap:6px;margin-top:10px">' + sources + '</div>' + reasons + staleNote + '</div>';
    container.onclick = function () { openBackupDetail(backup); };
    container.onkeydown = function (event) { if (event.key === 'Enter' || event.key === ' ') openBackupDetail(backup); };
  };

  /* ---- 云端/本地 双栏状态表（总览页与运维页共用） -------------------------
     cell: {main, unit, pct, foot, tone}；pct 为 null 时不画进度条。
     offline：本地心跳断开时给的提示（不隐藏数字，只压暗并说明"以下为最后已知值"）。 */
  EI.dualCell = function (main, unit, pct, foot, tone) {
    return '<div class="dr-v"><b>' + EI.esc(main) + (unit ? '<small>' + EI.esc(unit) + '</small>' : '') + '</b>' +
      (pct === null || pct === undefined ? '' :
        '<i class="dual-bar"><em class="' + (tone || '') + '" style="width:' + Math.max(0, Math.min(100, Number(pct) || 0)) + '%"></em></i>') +
      '<small class="dr-f">' + EI.esc(foot || '') + '</small></div>';
  };

  EI.dualGhost = function (text) {
    return '<div class="dr-v off"><b>—</b><small class="dr-f">' + EI.esc(text) + '</small></div>';
  };

  EI.dualTone = function (pct, warn, bad) {
    var v = Number(pct) || 0;
    return v >= bad ? 'bad' : v >= warn ? 'warn' : '';
  };

  EI.dualTable = function (el, opts) {
    if (!el) return;
    var rows = (opts && opts.rows) || [];
    var online = !(opts && opts.localOnline === false);
    el.classList.toggle('is-off', !online);
    var html = '<div class="dual-head"><span class="dr-k"></span>' +
      '<span class="dr-h"><i class="dot"></i>' + EI.esc((opts && opts.cloudLabel) || '云端') + '</span>' +
      '<span class="dr-h' + (online ? '' : ' off') + '"><i class="dot"></i>' + EI.esc((opts && opts.localLabel) || '本地') + '</span></div>';
    rows.forEach(function (row) {
      html += '<div class="dr"><span class="dr-k">' + EI.esc(row.label) + '</span>' + row.cloud + row.local + '</div>';
    });
    el.innerHTML = html;
    var note = opts && opts.noteEl;
    if (note) {
      if (online) {
        note.hidden = true;
      } else {
        note.hidden = false;
        note.innerHTML = '<b>本地离线</b><span>' + EI.esc((opts && opts.offlineText) || '心跳已断') + '</span>' +
          '<small>' + EI.esc((opts && opts.lastKnown) || '') + '</small>';
      }
    }
  };

  function backupWhen(value) { return value ? EI.fmt.when(value) : '—'; }

  /* 首页/运维页共用的六源明细：点卡片展开，避免「只有一个降级标签」无法定位是哪一源。 */
  function openBackupDetail(backup) {
    var rows = (backup.sources || []).map(function (source) {
      var status = String(source.status || 'unknown');
      var tone = BACKUP_TONE[status] || '';
      var label = BACKUP_LABEL[status] || status;
      var lines = [
        '<div class="row wrap" style="gap:6px;align-items:center">' +
          '<b>' + EI.esc(BACKUP_NAME[source.key] || source.key) + '</b>' +
          '<span class="tag ' + tone + '">' + EI.esc(label) + '</span>' +
          '<span class="small muted">' + EI.esc(source.job || '') + '</span></div>',
        '<div class="small muted" style="margin-top:4px">快照 ' + EI.esc(backupWhen(source.snapshotAt)) +
          ' · 上次成功 ' + EI.esc(backupWhen(source.lastSuccessAt)) +
          ' · 恢复验证 ' + EI.esc(backupWhen(source.restorePassedAt)) + '</div>'
      ];
      if (source.error) lines.push('<div class="small" style="margin-top:4px;color:var(--bad)">' + EI.esc(source.error) + '</div>');
      return '<div style="padding:10px 0;border-bottom:1px solid var(--line)">' + lines.join('') + '</div>';
    }).join('');
    var reasons = (backup.reasons || []).length
      ? '<div class="small muted" style="margin-top:10px">' + backup.reasons.map(function (reason) { return EI.esc(reason); }).join('；') + '</div>'
      : '';
    EI.sheet({
      title: '备份健康 · ' + (BACKUP_LABEL[backup.health] || backup.health),
      desc: '只有全部必需源都新鲜、且恢复验证在有效期内，整体才会是「正常」。',
      body: (rows || '<p class="small muted">没有可用的源明细。</p>') + reasons,
      actions: [{ label: '关闭' }]
    });
  }

  /* ---------- 偏好（localStorage） ---------- */
  var PREF_KEY = 'entry-infinity-prefs-v2';
  var DEFAULTS = { theme: 'system', accent: 'violet', density: 'comfortable', reduceMotion: false, pageSize: 40 };
  EI.prefs = {
    all: function () {
      try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); }
      catch (e) { return Object.assign({}, DEFAULTS); }
    },
    get: function (key) { return this.all()[key]; },
    set: function (patch) {
      var next = Object.assign(this.all(), patch);
      try { localStorage.setItem(PREF_KEY, JSON.stringify(next)); } catch (e) { /* 隐私模式下不持久 */ }
      apply(next);
      return next;
    }
  };
  var ACCENTS = {
    violet: { label: '深蓝', color: '#1D4E6F', soft: '#E7E3D3', line: '#C9C3AE' },
    ocean: { label: '海蓝', color: '#2563EB', soft: '#E7EFFE', line: '#C7DBFE' },
    green: { label: '松绿', color: '#059669', soft: '#E4F7F0', line: '#BFEBDD' },
    amber: { label: '琥珀', color: '#B45309', soft: '#FFF4E5', line: '#F5DEB8' }
  };
  EI.ACCENTS = ACCENTS;
  function mix(hex, base, weight) {
    function parse(value) {
      var s = String(value).replace('#', '');
      if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
      return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
    }
    var a = parse(hex);
    var b = parse(base);
    var out = a.map(function (value, index) { return Math.round(value * weight + b[index] * (1 - weight)); });
    return '#' + out.map(function (value) { return ('0' + Math.max(0, Math.min(255, value)).toString(16)).slice(-2); }).join('');
  }

  function apply(prefs) {
    var root = document.documentElement;
    var systemDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var appTheme = root.dataset.appTheme;
    var dark = prefs.theme === 'dark' ||
      (prefs.theme === 'system' && (appTheme ? appTheme === 'dark' : systemDark));
    root.dataset.theme = dark ? 'dark' : 'light';
    root.dataset.themeChoice = prefs.theme === 'system' ? 'system' : prefs.theme;
    root.dataset.density = prefs.density === 'compact' ? 'compact' : 'comfortable';
    root.dataset.reduceMotion = prefs.reduceMotion ? '1' : '0';
    var skin = root.dataset.entryUi === 'workbench';
    if (skin) {
      /* workbench 皮肤：强调色由 wi-skin.css 定义，这里不能再写内联，否则会盖掉日间黄 / 夜间蓝 */
      root.style.removeProperty('--accent');
      root.style.removeProperty('--accent-soft');
      root.style.removeProperty('--accent-line');
    } else {
      var accent = ACCENTS[prefs.accent] || ACCENTS.violet;
      /* 深色下同一强调色要提亮文字、压暗底纹；violet 使用与 App 完全一致的 token */
      if (prefs.accent === 'violet') {
        root.style.setProperty('--accent', dark ? '#3E9BD6' : '#1D4E6F');
        root.style.setProperty('--accent-soft', dark ? '#0F2233' : '#E7E3D3');
        root.style.setProperty('--accent-line', dark ? '#1C4A6B' : '#C9C3AE');
      } else {
        root.style.setProperty('--accent', dark ? mix(accent.color, '#ffffff', 0.52) : accent.color);
        root.style.setProperty('--accent-soft', dark ? mix(accent.color, '#141824', 0.78) : accent.soft);
        root.style.setProperty('--accent-line', dark ? mix(accent.color, '#141824', 0.6) : accent.line);
      }
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0A1119' : '#F4F1E8');
  }
  EI.applyPrefs = function () { apply(EI.prefs.all()); };
  try { apply(EI.prefs.all()); } catch (e) { /* noop */ }
})();
