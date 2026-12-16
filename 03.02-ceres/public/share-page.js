/* Entry Infinity · share-page.js — 分享（页内视图）
   数据来自 /share/api/items（登录态校验 + 只读展示字段），与 /share/ 站点同一份 SQLite 索引。 */
(function () {
  'use strict';
  var EI = window.EI;
  EI.pages = EI.pages || {};

  var STATUS = { interested: '感兴趣', trying: '试用中', used: '用过', keep: '必存', archived: '归档' };
  var CAT = { github: 'GitHub', skill: 'Skill', local: '自建工程' };
  var state = { items: [], cat: '', status: '', q: '', loaded: false, mounted: false };

  var ICON_SEARCH = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>';

  function day(v) { return v ? String(v).slice(0, 10) : ''; }

  function build(host) {
    host.innerHTML = [
      '<div class="sc-wrap" id="shShowcase"></div>',
      '<div class="row wrap mg-top">',
        '<div class="search">' + ICON_SEARCH +
          '<input class="input" id="shQ" type="search" placeholder="搜索项目、Skill、标签" autocomplete="off" aria-label="搜索分享索引">',
        '</div>',
        '<div class="tabs" id="shCat" role="tablist" aria-label="分类">',
          '<button type="button" role="tab" data-cat="" aria-selected="true">全部</button>',
          '<button type="button" role="tab" data-cat="github" aria-selected="false">GitHub</button>',
          '<button type="button" role="tab" data-cat="skill" aria-selected="false">Skill</button>',
          '<button type="button" role="tab" data-cat="local" aria-selected="false">自建工程</button>',
        '</div>',
      '</div>',
      '<div class="grid cols-2 mg-hub" id="shHub"></div>',
      '<div class="row wrap mg-filter">',
        '<div class="tabs" id="shStatus" role="tablist" aria-label="状态">',
          '<button type="button" role="tab" data-status="" aria-selected="true">所有状态</button>',
          Object.keys(STATUS).map(function (key) {
            return '<button type="button" role="tab" data-status="' + key + '" aria-selected="false">' + STATUS[key] + '</button>';
          }).join(''),
        '</div>',
        '<span class="spacer"></span>',
        '<span class="small muted" id="shMeta">读取索引…</span>',
      '</div>',
      '<div class="list" id="shList"><div class="empty">' + EI.icon('spark') + '<b>正在读取分享索引</b>只读展示，条目全部指向原始地址。</div></div>',
      '<p class="small muted mg-source">限期文件分享仍然走 <code>/share/&lt;token&gt;</code>，此页只放长期索引。</p>'
    ].join('');
  }

  /* 对外仓库面：仓库一句定位 + 四个事实 + 舱段排架。
     数据来自 /share/api/showcase（云端读本地推上来的 showcase.json），页面不自己去调 GitHub。
     读法沿用分类体系：数字管排架，天体名管称呼。 */
  function kb(v) { return v >= 1024 ? (v / 1024).toFixed(1) + ' MB' : Math.round(v) + ' KB'; }

  function renderShowcase() {
    var box = document.getElementById('shShowcase');
    if (!box) return;
    EI.api('/share/api/showcase').then(function (data) {
      var repo = (data && data.repo) || {};
      var units = (data && data.units) || [];
      if (!repo.name || !units.length) { box.innerHTML = ''; return; }
      var files = units.reduce(function (n, u) { return n + (u.files || 0); }, 0);
      var size = units.reduce(function (n, u) { return n + (u.kb || 0); }, 0);
      var acts = [
        '<a class="sc-btn primary" href="' + EI.esc(repo.url) + '" target="_blank" rel="noopener noreferrer">查看仓库<span class="sc-arrow">↗</span></a>',
        repo.site ? '<a class="sc-btn" href="' + EI.esc(repo.site) + '" target="_blank" rel="noopener noreferrer">在线站点<span class="sc-arrow">↗</span></a>' : '',
        repo.release && repo.release.url ? '<a class="sc-btn" href="' + EI.esc(repo.release.url) + '" target="_blank" rel="noopener noreferrer">Release ' + EI.esc(repo.release.tag) + '<span class="sc-arrow">↗</span></a>' : ''
      ].join('');
      box.innerHTML =
        '<div class="sc-card">' +
          '<div class="sc-head">' +
            '<div>' +
              '<span class="sc-kicker">Open Source · 对外仓库面</span>' +
              '<h2 class="sc-title">' + EI.esc(repo.title || repo.name) + '</h2>' +
              '<p class="sc-sub">' + EI.esc(repo.desc || '') + '</p>' +
              '<div class="sc-chips">' + (repo.topics || []).map(function (t) { return '<span class="sc-chip">' + EI.esc(t) + '</span>'; }).join('') + '</div>' +
            '</div>' +
            '<div class="sc-acts">' + acts + '</div>' +
          '</div>' +
          '<div class="sc-facts">' +
            '<div class="sc-fact"><span>语言</span><b>' + EI.esc(repo.language || '—') + '</b></div>' +
            '<div class="sc-fact"><span>舱段</span><b>' + units.length + '</b></div>' +
            '<div class="sc-fact"><span>体量</span><b>' + files + ' 文件 · ' + kb(size) + '</b></div>' +
            '<div class="sc-fact"><span>最后推送</span><b>' + EI.esc(day(repo.pushed) || '—') + '</b></div>' +
          '</div>' +
          '<div class="sc-units-head"><span>分类号</span><span>工程</span><span>职责</span><span>体量</span></div>' +
          '<div class="sc-units">' + units.map(function (u) {
            return '<a class="sc-unit" href="' + EI.esc(u.url) + '" target="_blank" rel="noopener noreferrer">' +
              '<span class="sc-code">' + EI.esc(u.code) + '</span>' +
              '<span class="sc-name">' + EI.esc(u.name) + (u.klass ? '<i>' + EI.esc(u.klass) + '</i>' : '') + '</span>' +
              '<span class="sc-line">' + EI.esc(u.line || '') + '</span>' +
              '<span class="sc-kb">' + (u.files || 0) + ' 文件 · ' + kb(u.kb || 0) + '</span>' +
            '</a>';
          }).join('') + '</div>' +
          '<div class="sc-foot"><span>' + EI.esc(repo.owner || '') + ' / ' + EI.esc(repo.name) + '</span><span class="spacer"></span><span>主干 ' + EI.esc((data.commit || '').slice(0, 7)) + ' · 索引于 ' + EI.esc(day(data.generated)) + '</span></div>' +
        '</div>';
    }).catch(function () { box.innerHTML = ''; });
  }

  function hubCard(cat, title, desc) {
    var rows = state.items.filter(function (item) { return item.category === cat; });
    var counts = Object.keys(STATUS).map(function (key) {
      var n = rows.filter(function (item) { return item.status === key; }).length;
      return n ? '<span class="mg-hub-chip"><i>' + n + '</i>' + STATUS[key] + '</span>' : '';
    }).join('');
    return '<button type="button" class="card mg-hub-card" data-goto="' + cat + '">' +
      '<div class="row"><span class="mg-hub-kicker">' + CAT[cat] + ' INDEX</span><span class="spacer"></span><span class="mg-kicker">' + state.items.length + ' 条</span></div>' +
      '<div class="mg-hub-num">' + rows.length + '</div>' +
      '<h2>' + EI.esc(title) + '</h2>' +
      '<p>' + EI.esc(desc) + '</p>' +
      '<div class="row wrap mg-hub-chips">' + (counts || '<span class="mg-hub-chip"><i>0</i>暂无条目</span>') + '</div>' +
      '</button>';
  }

  /* 左「外部项目」右「自建工程」：只渲染真有条目的分类，
     空分类不占位——原来 Skill 恒为 0 时页面会挂一张空卡。 */
  var HUB = {
    github: { title: '外部项目', desc: '服务器上真正用到或借鉴过的开源项目。已克隆到本机的标「已克隆」，只在会话里检索过的标「仅检索」。' },
    local: { title: '自建工程', desc: '自己维护的工程与作品。状态取自 Polaris 项目台账：living / frozen / pending。' },
    skill: { title: 'Agent Skill', desc: '从 GitHub 收集的 Agent Skill：SKILL.md、安装方式、适用平台和使用状态。' }
  };

  function renderHub() {
    var box = document.getElementById('shHub');
    if (!box) return;
    var order = ['github', 'local', 'skill'];
    var cards = order.filter(function (cat) {
      return state.items.some(function (item) { return item.category === cat; });
    }).map(function (cat) {
      return hubCard(cat, HUB[cat].title, HUB[cat].desc);
    }).join('');
    box.innerHTML = cards || '<div class="empty">' + EI.icon('spark') + '<b>索引还是空的</b>到「分享」里导入条目后，这里按分类自动分区。</div>';
    Array.prototype.forEach.call(box.querySelectorAll('[data-goto]'), function (node) {
      node.addEventListener('click', function () {
        state.cat = node.dataset.goto;
        syncTabs();
        renderList();
      });
    });
  }

  function syncTabs() {
    var cat = document.getElementById('shCat');
    if (cat) {
      Array.prototype.forEach.call(cat.querySelectorAll('button[data-cat]'), function (b) {
        b.setAttribute('aria-selected', b.dataset.cat === state.cat ? 'true' : 'false');
      });
    }
    var st = document.getElementById('shStatus');
    if (st) {
      Array.prototype.forEach.call(st.querySelectorAll('button[data-status]'), function (b) {
        b.setAttribute('aria-selected', b.dataset.status === state.status ? 'true' : 'false');
      });
    }
  }

  function matches(item) {
    if (state.cat && item.category !== state.cat) return false;
    if (state.status && item.status !== state.status) return false;
    if (!state.q) return true;
    var q = state.q.toLowerCase();
    var hay = [item.title, item.description, (item.tags || []).join(' '), JSON.stringify(item.meta || {})].join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  }

  function renderList() {
    var box = document.getElementById('shList');
    var meta = document.getElementById('shMeta');
    var rows = state.items.filter(matches);
    if (meta) {
      meta.textContent = '共 ' + rows.length + ' 条' + (state.cat ? ' · ' + CAT[state.cat] : '') + (state.status ? ' · ' + STATUS[state.status] : '');
    }
    if (!box) return;
    if (!rows.length) {
      box.innerHTML = '<div class="empty">' + EI.icon('spark') + '<b>没有匹配的条目</b>换一个关键词，或把分类与状态切回「全部」。</div>';
      return;
    }
    box.innerHTML = rows.map(function (item) {
      var allTags = (item.tags || []).map(function (tag) { return String(tag); }).filter(Boolean);
      var shown = allTags.slice(0, 2).map(function (tag) {
        return '<span class="tag">' + EI.esc(tag) + '</span>';
      }).join('');
      var rest = allTags.length - Math.min(allTags.length, 2);
      return '<a class="item mg-srow" href="' + EI.esc(item.url || '#') + '" target="_blank" rel="noopener noreferrer">' +
        '<div class="item-icon">' + EI.icon(item.category === 'skill' ? 'spark' : 'memo') + '</div>' +
        '<div class="meta">' +
          '<div class="mg-hit-head"><b class="mg-hit-title">' + EI.esc(item.title || '未命名') + '</b>' +
            '<span class="tag' + (item.status === 'keep' ? ' ok' : '') + '">' + EI.esc(STATUS[item.status] || item.status || '') + '</span>' +
            '<span class="tag">' + EI.esc(CAT[item.category] || item.category || '') + '</span>' +
          '</div>' +
          (item.description ? '<p class="mg-hit-line">' + EI.esc(String(item.description).replace(/\s+/g, ' ')) + '</p>' : '') +
          '<div class="mg-hit-foot">' +
            '<span class="row wrap">' + shown + (rest > 0 ? '<span class="mg-plus">+' + rest + '</span>' : '') + '</span>' +
            '<span>' + EI.esc(day(item.updated)) + '</span>' +
          '</div>' +
        '</div>' +
        '<span class="mg-ext">' + EI.icon('external') + '</span>' +
      '</a>';
    }).join('');
  }

  function load() {
    EI.api('/share/api/items').then(function (data) {
      state.items = (data.items || []).slice().sort(function (a, b) {
        if ((b.pinned || 0) !== (a.pinned || 0)) return (b.pinned || 0) - (a.pinned || 0);
        return String(b.updated || '').localeCompare(String(a.updated || ''));
      });
      state.loaded = true;
      renderHub();
      renderList();
    }).catch(function (error) {
      var box = document.getElementById('shList');
      if (box) box.innerHTML = '<div class="empty">' + EI.icon('alert') + '<b>索引读取失败</b>' + EI.esc(error.message || '请稍后再试') + '</div>';
    });
  }

  function mount() {
    var host = document.getElementById('page-share');
    if (!host || state.mounted) return;
    state.mounted = true;
    build(host);
    renderShowcase();

    var q = document.getElementById('shQ');
    var cat = document.getElementById('shCat');
    var st = document.getElementById('shStatus');

    q.addEventListener('input', function () {
      state.q = q.value.trim();
      renderList();
    });
    cat.addEventListener('click', function (event) {
      var btn = event.target.closest('button[data-cat]');
      if (!btn) return;
      state.cat = btn.dataset.cat;
      syncTabs();
      renderList();
      if (state.q) renderHub();
    });
    st.addEventListener('click', function (event) {
      var btn = event.target.closest('button[data-status]');
      if (!btn) return;
      state.status = btn.dataset.status;
      syncTabs();
      renderList();
    });

    load();
  }

  EI.pages.share = { mount: mount };
})();
