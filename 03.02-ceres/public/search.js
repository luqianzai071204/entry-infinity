/* Entry Infinity · search.js — 统一检索页（文档 / 档案 / 书库 / 记忆 / 会话） */
(function () {
  'use strict';
  var EI = window.EI;
  var TYPE = {
    document: { icon: 'file', label: '文档' },
    archive: { icon: 'folder', label: '档案' },
    book: { icon: 'book', label: '书库' },
    memory: { icon: 'memo', label: '记忆' },
    summary: { icon: 'memo', label: '摘要' },
    event: { icon: 'chat', label: '片段' },
    chat: { icon: 'chat', label: '会话' }
  };
  var ORDER = ['library', 'archive', 'book', 'memory', 'summary', 'event', 'chat'];
  var SCOPES = ['library', 'shelf', 'memory', 'event', 'chat'];
  var SCOPE_LABEL = { library: '文档', shelf: '档案/书库', memory: '记忆', event: '会话片段', chat: '会话' };
  var state = { q: '', seq: 0, timer: 0, groups: {}, partial: [], pending: 0 };

  function esc(value) { return EI.esc(String(value == null ? '' : value)); }

  function compose() {
    var groups = [];
    var total = 0;
    ORDER.forEach(function (key) {
      var group = state.groups[key];
      if (group && group.items && group.items.length) { groups.push(group); total += group.items.length; }
    });
    return { total: total, groups: groups, partial: state.partial.slice(), pending: state.pending };
  }

  function metaText(data) {
    if (!data) return '';
    if (data.pending) {
      return '检索中…' + (data.total ? ' 已找到 ' + data.total + ' 条，等其余分组返回' : '');
    }
    if (!data.total) return '没有命中';
    return '共 ' + data.total + ' 条 · ' + data.groups.map(function (group) { return group.label + ' ' + group.total; }).join(' · ');
  }

  function itemHtml(row) {
    var type = TYPE[row.type] || TYPE.document;
    return '<div class="item" data-kind="' + esc(row.type) + '" data-id="' + esc(row.id) + '" data-url="' + esc(row.url) + '">' +
      '<span class="item-icon">' + EI.icon(type.icon) + '</span>' +
      '<div class="meta"><b>' + esc(row.title || '未命名') + '</b><span>' + esc(row.excerpt || '') + '</span></div>' +
      '<div class="tail"><span class="chip">' + type.label + '</span></div></div>';
  }

  function render(data) {
    var box = document.getElementById('uniResults');
    var meta = document.getElementById('uniMeta');
    if (!box || !meta) return;
    meta.hidden = false;
    meta.textContent = metaText(data);
    if (!data || !data.total) {
      box.innerHTML = data && data.pending
        ? '<div class="empty"><b>检索中…</b><span>会话片段等较慢的分组还在返回。</span></div>'
        : '<div class="empty"><b>没有匹配的内容</b><span>换个更短的关键词试试；两个字以内只做包含匹配。</span></div>';
      return;
    }
    box.innerHTML = data.groups.map(function (group) {
      return '<div class="section-head"><h2>' + esc(group.label) + '</h2><span class="small muted">' + group.total + ' 条</span></div>' +
        '<div class="list">' + group.items.map(itemHtml).join('') + '</div>';
    }).join('') + (data.partial && data.partial.length
      ? '<p class="small muted" style="margin-top:12px">未完成：' + data.partial.map(esc).join(' / ') + '</p>' : '');
  }

  function run(value) {
    var q = String(value || '').trim();
    state.q = q;
    var input = document.getElementById('uniSearch');
    var meta = document.getElementById('uniMeta');
    var box = document.getElementById('uniResults');
    if (input && input.value !== q) input.value = q;
    if (!q) {
      if (box) box.innerHTML = '';
      if (meta) meta.hidden = true;
      return;
    }
    var seq = ++state.seq;
    state.groups = {};
    state.partial = [];
    state.pending = SCOPES.length;
    if (meta) { meta.hidden = false; meta.textContent = '检索中…'; }
    if (box) box.innerHTML = '<div class="empty"><b>检索中…</b><span>文档与记忆先返回，会话片段稍慢。</span></div>';

    SCOPES.forEach(function (scope) {
      EI.api('/api/search/unified?q=' + encodeURIComponent(q) + '&limit=8&scope=' + scope)
        .then(function (data) {
          if (seq !== state.seq) return;
          (data.groups || []).forEach(function (group) { state.groups[group.key] = group; });
          (data.partial || []).forEach(function (label) {
            if (state.partial.indexOf(label) < 0) state.partial.push(label);
          });
        })
        .catch(function () {
          if (seq !== state.seq) return;
          var label = SCOPE_LABEL[scope] || scope;
          if (state.partial.indexOf(label) < 0) state.partial.push(label);
        })
        .then(function () {
          if (seq !== state.seq) return;
          state.pending = Math.max(0, state.pending - 1);
          render(compose());
        });
    });
  }
  EI.search = { run: run };

  EI.pages = EI.pages || {};
  EI.pages.search = {
    mount: function () {
      var input = document.getElementById('uniSearch');
      var box = document.getElementById('uniResults');
      if (!input || !box) return;
      input.addEventListener('input', function () {
        clearTimeout(state.timer);
        state.timer = setTimeout(function () { run(input.value); }, 320);
      });
      box.addEventListener('click', function (event) {
        var item = event.target.closest ? event.target.closest('.item') : null;
        if (!item) return;
        if (item.dataset.kind === 'document' && EI.reader) { EI.reader.open(item.dataset.id); return; }
        if (item.dataset.url) location.href = item.dataset.url;
      });
      if (state.q) input.value = state.q;
    }
  };
})();
