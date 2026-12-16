/* Entry Infinity · settings.js — 外观、账户与系统 */
(function () {
  'use strict';
  var EI = window.EI;
  EI.pages = EI.pages || {};

  function paintAppearance() {
    var prefs = EI.prefs.all();
    document.querySelectorAll('#themeTabs button').forEach(function (node) { node.classList.toggle('active', node.dataset.theme === prefs.theme); });
    document.querySelectorAll('#densityTabs button').forEach(function (node) { node.classList.toggle('active', node.dataset.density === prefs.density); });
    document.querySelectorAll('#motionTabs button').forEach(function (node) { node.classList.toggle('active', node.dataset.motion === (prefs.reduceMotion ? 'on' : 'off')); });
    var row = document.getElementById('accentRow');
    row.innerHTML = Object.keys(EI.ACCENTS).map(function (key) {
      return '<button class="swatch' + (prefs.accent === key ? ' active' : '') + '" data-accent="' + key + '" title="' + EI.ACCENTS[key].label + '" style="--sw:' + EI.ACCENTS[key].color + '"><span></span>' + EI.ACCENTS[key].label + '</button>';
    }).join('');
    row.querySelectorAll('[data-accent]').forEach(function (node) {
      node.addEventListener('click', function () {
        EI.prefs.set({ accent: node.dataset.accent });
        paintAppearance();
      });
    });
  }

  function renderAccount() {
    var user = EI.state.user || {};
    var roles = { owner: '所有者', admin: '管理员', viewer: '只读成员', user: '使用者' };
    document.getElementById('accountCard').innerHTML =
      '<div class="row"><span class="avatar lg">' + EI.esc((user.username || '?').slice(0, 1).toUpperCase()) + '</span>' +
      '<div class="grow"><b>' + EI.esc(user.username || '未知') + '</b><span class="small muted">' + EI.esc(roles[user.role] || user.role) + ' · 账户 ID ' + EI.esc(String(user.uid || '').slice(0, 8)) + '</span></div></div>' +
      '<div class="rows"><button class="row" id="logoutBtn">退出登录</button></div>';
    document.getElementById('logoutBtn').addEventListener('click', function () {
      EI.api('/api/logout', { method: 'POST' }).finally(function () { location.href = '/login'; });
    });
  }

  /* 账户管理内嵌在设置页；后台入口不再出现在侧栏。 */
  function renderAdminSection() {
    var user = EI.state.user || {};
    var allowed = user.role === 'owner' || user.role === 'admin';
    var head = document.getElementById('settingsAdminHead');
    var box = document.getElementById('settingsAdmin');
    if (head) head.hidden = !allowed;
    if (box) {
      box.hidden = !allowed;
      if (allowed && EI.admin && EI.admin.mount) EI.admin.mount();
    }
  }

  function renderSystem() {
    var box = document.getElementById('systemCard');
    EI.api('/api/overview').then(function (data) {
      var host = data.host || {};
      var rows = [
        ['主机', host.hostname || '—'],
        ['系统', (host.platform || '') + ' ' + (host.release || '')],
        ['架构', host.arch || '—'],
        ['Node', host.node || '—'],
        ['开机时间', EI.fmt.date(host.bootedAt)],
        ['磁盘', EI.fmt.bytes((data.disk || {}).usedBytes) + ' / ' + EI.fmt.bytes((data.disk || {}).totalBytes)],
        ['内存', EI.fmt.bytes((data.memory || {}).usedBytes) + ' / ' + EI.fmt.bytes((data.memory || {}).totalBytes)]
      ];
      box.innerHTML = '<div class="table">' + rows.map(function (pair) {
        return '<div class="tr"><span class="th">' + EI.esc(pair[0]) + '</span><span class="td">' + EI.esc(pair[1]) + '</span></div>';
      }).join('') + '</div>';
    }).catch(function () { box.innerHTML = '<div class="empty small">系统信息暂不可读</div>'; });
  }

  EI.pages.settings = {
    mount: function () {
      document.getElementById('themeTabs').addEventListener('click', function (event) {
        var node = event.target.closest('[data-theme]');
        if (node) { EI.prefs.set({ theme: node.dataset.theme }); paintAppearance(); if (EI.refreshThemeIcon) EI.refreshThemeIcon(); }
      });
      document.getElementById('densityTabs').addEventListener('click', function (event) {
        var node = event.target.closest('[data-density]');
        if (node) { EI.prefs.set({ density: node.dataset.density }); paintAppearance(); }
      });
      document.getElementById('motionTabs').addEventListener('click', function (event) {
        var node = event.target.closest('[data-motion]');
        if (node) { EI.prefs.set({ reduceMotion: node.dataset.motion === 'on' }); paintAppearance(); }
      });
      paintAppearance();
      renderAccount();
      renderAdminSection();
      renderSystem();
    },
    refresh: function () { paintAppearance(); renderAccount(); renderAdminSection(); renderSystem(); }
  };
})();
