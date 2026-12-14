/* Entry Infinity · pdlm-page.js — 文档库（页内视图）
   与 /pdlm/ 页面共用 /api/pdlm/* 只读接口；只读取档案、记忆卡片与会话归档，不写入任何文件。 */
(function () {
  'use strict';
  var EI = window.EI;
  EI.pages = EI.pages || {};

  var KIND = { archive: '档案', memory: '记忆', chat: '会话' };
  var KICON = { archive: 'memo', memory: 'library', chat: 'chat' };
  var CHIPS = [
    ['转专业', '转专业政策'],
    ['服务器 规划', '服务器规划'],
    ['C032', 'C032 / 单条档案'],
    ['记忆 系统', '记忆系统']
  ];
  var state = { mode: 'all', busy: false, items: [], query: '', mounted: false };

  var ICON_SEARCH = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>';

  function api(path) { return EI.api('/api/pdlm' + path); }
  function num(v) { return (v === null || v === undefined || v === '') ? '—' : Number(v).toLocaleString('zh-CN'); }
  function day(v) { return v ? String(v).slice(0, 10) : ''; }

  function statHtml(key, label, icon) {
    return '<div class="stat"><div class="k">' + EI.icon(icon) + label + '</div>' +
      '<div class="v" id="pd-' + key + '">—</div>' +
      '<div class="foot" id="pd-' + key + '-f">读取中</div></div>';
  }

  function build(host) {
    host.innerHTML = [
      '<div class="row wrap mg-top">',
        '<div class="search">' + ICON_SEARCH +
          '<input class="input" id="pdQ" type="search" placeholder="搜索档案、记忆、会话…  例如：转专业、C032" autocomplete="off" spellcheck="false" aria-label="检索文档库">',
        '</div>',
        '<button class="btn btn-primary" id="pdGo" type="button">检索</button>',
      '</div>',
      '<div class="row wrap mg-filter">',
        '<div class="tabs" id="pdModes" role="tablist" aria-label="检索范围">',
          ['all', 'archive', 'memory', 'chat'].map(function (k) {
            return '<button type="button" role="tab" data-mode="' + k + '" aria-selected="' + (k === 'all' ? 'true' : 'false') + '">' +
              (k === 'all' ? '全部' : KIND[k]) + '</button>';
          }).join(''),
        '</div>',
        '<span class="spacer"></span>',
        '<span class="small muted" id="pdState">只读 · 档案 / 记忆 / 会话统一检索</span>',
      '</div>',
      '<div class="stats mg-stats">',
        statHtml('items', '正式条目', 'memo'),
        statHtml('chunks', '全文片段', 'file'),
        statHtml('memory', '记忆卡片', 'library'),
        statHtml('chat', '会话补遗', 'chat'),
      '</div>',
      '<div class="row wrap mg-chips" aria-label="快捷检索">',
        CHIPS.map(function (pair) {
          return '<button class="chip" type="button" data-q="' + EI.esc(pair[0]) + '">' + EI.esc(pair[1]) + '</button>';
        }).join(''),
      '</div>',
      '<div class="section-head"><h2>检索结果</h2><span class="more" id="pdCount">输入关键词开始检索</span></div>',
      '<div class="list" id="pdResults">' +
        '<div class="empty">' + EI.icon('folder') + '<b>还没有检索</b>试试上面的快捷检索，或输入一个条目 ID。</div>' +
      '</div>'
    ].join('');
  }

  function setStat(key, value, foot) {
    var v = document.getElementById('pd-' + key);
    var f = document.getElementById('pd-' + key + '-f');
    if (v) v.textContent = value;
    if (f && foot) f.textContent = foot;
  }

  function syncModes() {
    var box = document.getElementById('pdModes');
    if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll('button[data-mode]'), function (b) {
      var on = b.dataset.mode === state.mode;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  function skeletonRow() {
    return '<div class="mg-skel-row"><span class="sq"></span><span class="grow">' +
      '<span class="mg-sk w28"></span><span class="mg-sk w88"></span><span class="mg-sk w44"></span>' +
      '</span></div>';
  }

  function loading() {
    var box = document.getElementById('pdResults');
    var meta = document.getElementById('pdCount');
    if (meta) meta.textContent = '检索中';
    if (!box) return;
    box.innerHTML = '<div class="mg-wait"><b>正在检索</b><span id="pdWait">已等待 0.0s</span></div>' +
      '<div class="mg-skel" aria-hidden="true">' + skeletonRow() + skeletonRow() + skeletonRow() + skeletonRow() + '</div>';
  }

  var waitTimer = null;
  var waitAt = 0;
  function startWait() {
    stopWait();
    waitAt = Date.now();
    waitTimer = setInterval(function () {
      var node = document.getElementById('pdWait');
      if (node) node.textContent = '已等待 ' + ((Date.now() - waitAt) / 1000).toFixed(1) + 's';
    }, 120);
  }
  function stopWait() {
    if (waitTimer) { clearInterval(waitTimer); waitTimer = null; }
  }

  function fail(message) {
    var box = document.getElementById('pdResults');
    var meta = document.getElementById('pdCount');
    if (meta) meta.textContent = '检索不可用';
    if (box) box.innerHTML = '<div class="empty">' + EI.icon('alert') + '<b>检索暂时不可用</b>' + EI.esc(message) + '</div>';
  }

  function renderResults(data) {
    var list = data.results || [];
    var totals = data.totals || {};
    var meta = document.getElementById('pdCount');
    var box = document.getElementById('pdResults');
    state.items = list;
    var all = (totals.archive || 0) + (totals.memory || 0) + (totals.chat || 0);
    if (meta) {
      var sealedNote = data.sealed && data.sealed.chunks
        ? ' · 另有 ' + num(data.sealed.chunks) + ' 片封存内容未解（L2/L3，需端侧密钥）'
        : '';
      meta.textContent = (all
        ? '命中 ' + num(all) + ' 段 · 档案 ' + num(totals.archive || 0) + ' · 会话 ' + num(totals.chat || 0) + ' · 记忆 ' + num(totals.memory || 0) + (data.elapsed_ms != null ? ' · ' + data.elapsed_ms + ' ms' : '')
        : '共 ' + num(data.count != null ? data.count : list.length) + ' 条结果' + (data.elapsed_ms != null ? ' · ' + data.elapsed_ms + ' ms' : '')) + sealedNote;
    }
    if (!box) return;
    if (!list.length) {
      // weak：多段问句里最相关的一条也只覆盖不到 6 成语义段。不是「库里没有」，
      // 而是「没有敢担保的命中」——所以提示语要跟真·空结果区分开。
      box.innerHTML = data.weak
        ? '<div class="empty">' + EI.icon('alert') + '<b>没找到确信的记录</b>这句里的词在库里各自存在，但没有一条同时覆盖；换更短的关键词或直接点名（人名、条目 ID）更可靠。</div>'
        : '<div class="empty">' + EI.icon('folder') + '<b>没有找到对应资料</b>换一个更短的关键词、条目 ID，或切到「全部」范围再试一次。</div>';
      return;
    }
    var weakBanner = data.weak
      ? '<div class="empty" style="margin-bottom:10px">' + EI.icon('alert') + '<b>低置信结果</b>下面这些只是「沾到了部分关键词」，没有一条覆盖整句，请自行核对。</div>'
      : '';
    box.innerHTML = weakBanner + list.map(function (item, index) {
      var second = item.meta ? String(item.meta) : (item.hits && Number(item.hits) > 1 ? '命中 ' + num(item.hits) + ' 段' : '');
      var tags = '<span class="tag">' + EI.esc(KIND[item.kind] || item.kind || '记录') + '</span>' +
        (second ? '<span class="tag">' + EI.esc(second) + '</span>' : '') +
        (item.cover != null && Number(item.cover) >= 0.99 ? '<span class="tag">全覆盖</span>' : '');
      return '<div class="item mg-hit" data-i="' + index + '" role="button" tabindex="0">' +
        '<div class="item-icon">' + EI.icon(KICON[item.kind] || 'file') + '</div>' +
        '<div class="meta">' +
          '<div class="mg-hit-head">' + tags + '<b class="mg-hit-title">' + EI.esc(item.title || '未命名') + '</b></div>' +
          '<p class="mg-hit-line">' + EI.esc(String(item.excerpt || '').replace(/\s+/g, ' ')) + '</p>' +
          '<div class="mg-hit-foot">' +
            (item.date ? '<span>' + EI.esc(day(item.date)) + '</span>' : '') +
            '<span>' + EI.esc(item.path || item.id || '') + '</span>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('.mg-hit'), function (node) {
      node.addEventListener('click', function () { openItem(state.items[Number(node.dataset.i)]); });
      node.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openItem(state.items[Number(node.dataset.i)]); }
      });
    });
  }

  function sheetBody(inner) {
    EI.sheet({ title: '文档详情', body: inner, actions: [{ label: '关闭', primary: true }] });
  }

  function openItem(item) {
    if (!item) return;
    var kicker = (KIND[item.kind] || 'DOCUMENT') + ' · ' + (item.id || '');
    sheetBody('<div class="mg-detail"><div class="row wrap mg-detail-tags">' +
      '<span class="tag">' + EI.esc(kicker) + '</span>' +
      '<span class="tag">只读</span></div>' +
      '<div class="mg-detail-body"><b>正在读取…</b></div></div>');
    var box = document.querySelector('.sheet-body .mg-detail-body');

    if (item.kind === 'archive' && item.id) {
      Promise.all([
        api('/item/' + encodeURIComponent(item.id)),
        api('/read/' + encodeURIComponent(item.id) + '?level=l1&max_chars=6000')
      ]).then(function (out) {
        var it = (out[0] && out[0].item) || {};
        var body = String((out[1] && out[1].content) || '').trim();
        if (box) {
          box.innerHTML =
            '<div class="row wrap mg-detail-tags">' +
              '<span class="tag ok">正式档案</span>' +
              (it.item_type ? '<span class="tag">' + EI.esc(it.item_type) + '</span>' : '') +
              (it.created ? '<span class="tag">' + EI.esc(day(it.created)) + '</span>' : '') +
            '</div>' +
            '<p class="small muted mg-field">Canonical path</p>' +
            '<div class="mg-path">' + EI.esc(it.text_path || item.path || '—') + '</div>' +
            '<p class="small muted mg-field">Reading view</p>' +
            '<pre class="mg-pre">' + EI.esc(body || '该条目暂无可读正文；索引元数据仍可检索。') + '</pre>';
        }
      }).catch(function (error) {
        if (box) box.innerHTML = '<div class="mg-err">读取失败：' + EI.esc(error.message || '未知错误') + '</div>';
      });
      return;
    }

    if (box) {
      box.innerHTML =
        '<div class="row wrap mg-detail-tags">' +
          '<span class="tag">' + EI.esc(KIND[item.kind] || '记录') + '</span>' +
          (item.meta ? '<span class="tag">' + EI.esc(item.meta) + '</span>' : '') +
          (item.date ? '<span class="tag">' + EI.esc(day(item.date)) + '</span>' : '') +
        '</div>' +
        (item.id ? '<p class="small muted mg-field">Record ID</p><div class="mg-path">' + EI.esc(item.id) + '</div>' : '') +
        '<p class="small muted mg-field">Excerpt</p>' +
        '<pre class="mg-pre">' + EI.esc(item.excerpt || '该记录没有可展示的摘要片段。') + '</pre>' +
        '<p class="small muted mg-note">' + (item.kind === 'memory'
          ? '记忆卡片来自 agent 记忆归档，属于派生资料，正式结论仍以档案条目为准。'
          : '会话补遗来自历史会话归档，仅作检索线索，不替代正式档案。') + '</p>';
    }
  }

  function search(text) {
    var q = String(text || '').trim();
    if (q.length < 2) {
      var input = document.getElementById('pdQ');
      if (input) input.focus();
      EI.toast('至少输入 2 个字符', 'bad');
      return;
    }
    if (state.busy) return;
    state.busy = true;
    state.query = q;
    var btn = document.getElementById('pdGo');
    if (btn) btn.disabled = true;
    loading();
    startWait();
    api('/unified/search?q=' + encodeURIComponent(q) + '&mode=' + encodeURIComponent(state.mode) + '&limit=40')
      .then(renderResults)
      .catch(function (error) { fail(error.message || '请求失败'); })
      .then(function () {
        stopWait();
        state.busy = false;
        if (btn) btn.disabled = false;
      });
  }

  function loadStats() {
    var st = document.getElementById('pdState');
    if (st) st.textContent = '同步索引统计…';
    api('/unified/stats').then(function (data) {
      var a = data.archive || {};
      setStat('items', num(a.items));
      setStat('chunks', num(a.chunks));
      setStat('memory', num(data.memory));
      setStat('chat', num(data.chat));
      if (st) st.textContent = '只读 · ' + (a.version ? String(a.version).replace('pdlm-index/', 'v') : '索引在线');
    }).catch(function () {
      if (st) st.textContent = '统计不可用 · 点击重试';
      ['items', 'chunks', 'memory', 'chat'].forEach(function (k) { setStat(k, '—'); });
    });
  }

  function mount() {
    var host = document.getElementById('page-pdlm');
    if (!host || state.mounted) return;
    state.mounted = true;
    build(host);

    var form = document.getElementById('pdQ');
    var go = document.getElementById('pdGo');
    var modes = document.getElementById('pdModes');
    var chips = host.querySelectorAll('.chip');

    go.addEventListener('click', function () { search(form.value); });
    form.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); search(form.value); }
    });
    modes.addEventListener('click', function (event) {
      var btn = event.target.closest('button[data-mode]');
      if (!btn) return;
      state.mode = btn.dataset.mode;
      syncModes();
      if (form.value.trim()) search(form.value);
    });
    Array.prototype.forEach.call(chips, function (chip) {
      chip.addEventListener('click', function () {
        form.value = chip.dataset.q || '';
        search(form.value);
      });
    });
    var retry = document.getElementById('pdState');
    retry.addEventListener('click', loadStats);
    retry.style.cursor = 'pointer';

    loadStats();
  }

  EI.pages.pdlm = { mount: mount };
})();
