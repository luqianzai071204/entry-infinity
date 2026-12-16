/* Entry Infinity · app.js — 启动、路由、外壳 */
(function () {
  'use strict';
  var EI = window.EI;
  var state = { user: null, page: '', mounted: {}, library: null };

  // Android WebView (app shell) already draws a title bar and nav buttons.
  // Mark the document so the shell can drop its duplicate title without losing controls.
  function markShell() {
    var ua = navigator.userAgent || '';
    var forced = false;
    try { forced = new URLSearchParams(location.search).get('in_app') === '1'; } catch (e) { /* noop */ }
    var app = forced || /;\s*wv\b/i.test(ua) || /EntryInfinity(?:Android|App)\//i.test(ua) || /WebInfinity\/1\.0/i.test(ua);
    if (app) {
      document.documentElement.classList.add('in-app');
      var appTheme = ua.match(/EntryTheme\/(dark|light)/i);
      if (appTheme) document.documentElement.dataset.appTheme = appTheme[1].toLowerCase();
      if (EI.applyPrefs) EI.applyPrefs();
    }
  }
  markShell();

  function pageMeta(route) {
    var map = {
      overview: ['总览', '系统状态与继续阅读'],
      search: ['检索', '文档、档案、书库、记忆与会话'],
      library: ['资料库', '文件、项目与全文搜索'],
      pdlm: ['文档库', '档案、记忆与会话统一检索'],
      share: ['分享', 'GitHub 与 Agent Skill 长期索引'],
      settings: ['设置', '外观、账户、账户管理与系统'],
      ops: ['运维', '服务、监控、备份与告警']
    };
    return map[route] || ['', ''];
  }

  function setActive(route) {
    document.querySelectorAll('#sideNav a, #mobileNav a, #sideServices a').forEach(function (a) {
      if (a.dataset.route === route) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  // 手机底栏只有 5 格：先保证核心页的顺序，再按导航顺序补位，任何角色都不会留空。
  function mobileNavItems(items) {
    var prefer = ['overview', 'library', 'pdlm', 'share', 'ops'];
    var picked = [];
    prefer.forEach(function (key) {
      items.forEach(function (item) { if (item.key === key && picked.indexOf(item) < 0) picked.push(item); });
    });
    items.forEach(function (item) {
      if (picked.length < 5 && picked.indexOf(item) < 0) picked.push(item);
    });
    return picked.slice(0, 5);
  }

  function renderNav() {
    var role = state.user ? state.user.role : 'user';
    var items = EI.visibleNav(role);
    var side = document.getElementById('sideNav');
    var mobile = document.getElementById('mobileNav');
    side.innerHTML = '<div class="nav-label">工作台</div>' + items.map(function (item) {
      var href = item.route ? '#/' + item.route : item.href;
      return '<a href="' + href + '" data-route="' + (item.route || '') + '" data-key="' + item.key + '">' + EI.icon(item.icon) + '<span>' + item.label + '</span></a>';
    }).join('');
    mobile.innerHTML = mobileNavItems(items).map(function (item) {
      var href = item.route ? '#/' + item.route : item.href;
      return '<a href="' + href + '" data-route="' + (item.route || '') + '">' + EI.icon(item.icon) + '<span>' + item.short + '</span></a>';
    }).join('');

    var services = EI.visibleServices(role);
    var box = document.getElementById('sideServices');
    if (services.length) {
      box.hidden = false;
      box.innerHTML = '<div class="nav-label">服务</div>' + services.map(function (item) {
        var href = item.route ? '#/' + item.route : item.href;
        var attrs = item.route ? ' data-route="' + item.route + '"' : ' target="_blank" rel="noopener noreferrer"';
        return '<a href="' + href + '"' + attrs + ' class="entry-service-link">' + EI.icon(item.icon || 'external') + '<span>' + item.label + '</span></a>';
      }).join('');
    }
  }

  function renderUser() {
    var user = state.user || { username: '未知', role: 'user' };
    var roles = { owner: '所有者', admin: '管理员', viewer: '只读成员', user: '使用者' };
    document.getElementById('sideUser').innerHTML =
      '<span class="avatar">' + EI.esc((user.username || '?').slice(0, 1).toUpperCase()) + '</span>' +
      '<span class="who"><b>' + EI.esc(user.username) + '</b><span>' + EI.esc(roles[user.role] || user.role) + '</span></span>';
    var qu = document.getElementById('sideQuota');
    qu.hidden = false;
    loadQuota();
  }

  function loadQuota() {
    EI.api('/api/library/files').then(function (data) {
      state.library = data;
      var used = Number(data.used) || 0;
      var quota = Number(data.quota) || 0;
      var percent = quota ? Math.min(100, Math.round(used / quota * 100)) : 0;
      document.getElementById('quotaText').textContent = EI.fmt.bytes(used) + ' / ' + EI.fmt.bytes(quota);
      document.getElementById('quotaBar').style.width = percent + '%';
      document.dispatchEvent(new CustomEvent('ei:library', { detail: data }));
    }).catch(function () {
      document.getElementById('sideQuota').hidden = true;
    });
  }
  EI.reloadQuota = loadQuota;
  EI.state = state;

  function show(route) {
    if (!state.mounted[route]) {
      var page = EI.pages && EI.pages[route];
      if (page && page.mount) {
        try { page.mount(); } catch (e) { console.error(e); }
      }
      state.mounted[route] = true;
    }
    document.querySelectorAll('.page').forEach(function (el) { el.classList.remove('active', 'mg-in'); });
    var target = document.getElementById('page-' + route);
    if (target) {
      target.classList.add('active');
      // 统一的一次切页动效：只跑 180ms，弱动效偏好在 CSS 层直接关掉
      void target.offsetWidth;
      target.classList.add('mg-in');
    }
    var meta = pageMeta(route);
    document.getElementById('pageTitle').textContent = meta[0];
    document.getElementById('pageSub').textContent = meta[1];
    var phoneMeta = document.getElementById('mobilePageMeta');
    if (phoneMeta) phoneMeta.textContent = meta[0] + ' · PERSONAL DOCUMENTS';
    document.title = meta[0] + ' · Entry Infinity';
    state.page = route;
    setActive(route);
    document.body.classList.remove('nav-open');
    // 切页必须回到顶部：window 与 documentElement 都归零，避免 WebView 里只滚内层的情况
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    window.scrollTo(0, 0);
  }
  EI.show = show;

  function parseHash() {
    var raw = (location.hash || '').replace(/^#\/?/, '');
    var route = raw.split('/')[0] || 'overview';
    if (route === 'admin') route = 'settings';
    if (['overview', 'search', 'library', 'pdlm', 'share', 'settings', 'ops'].indexOf(route) < 0) route = 'overview';
    if (route === 'ops' && (!state.user || ['owner', 'admin', 'viewer'].indexOf(state.user.role) < 0)) route = 'overview';
    return route;
  }

  function onRoute() {
    var route = parseHash();
    if (route !== state.page) show(route);
    else setActive(route);
  }

  function themeIcon() {
    var dark = document.documentElement.dataset.theme === 'dark';
    document.getElementById('themeBtn').innerHTML = EI.icon(dark ? 'sun' : 'moon');
    // 浏览器/WebView 的状态栏跟着纸面色走，别再留 app.css 的蓝白底
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0A1119' : '#F4F1E8');
  }
  EI.refreshThemeIcon = themeIcon;

  // 顶栏搜索是「总入口」：直接进统一检索页，不再先弹一层输入框。
  // 想要只按文件名过滤，检索页里点结果或去资料库都行。
  function goSearch() {
    location.hash = '#/search';
    setTimeout(function () {
      var input = document.getElementById('uniSearch');
      if (input) { input.focus(); if (input.value) EI.search.run(input.value); }
    }, 70);
  }

  function boot() {
    EI.applyPrefs();
    themeIcon();
    document.getElementById('menuBtn').addEventListener('click', function () {
      document.body.classList.toggle('nav-open');
    });
    document.getElementById('sidebar').addEventListener('click', function (event) {
      if (event.target.closest('a')) document.body.classList.remove('nav-open');
    });
    document.getElementById('themeBtn').addEventListener('click', function () {
      var next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      EI.prefs.set({ theme: next });
      themeIcon();
    });
    var systemTheme = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (systemTheme) {
      var onSystemTheme = function () {
        if (EI.prefs.get('theme') === 'system') { EI.applyPrefs(); themeIcon(); }
      };
      if (systemTheme.addEventListener) systemTheme.addEventListener('change', onSystemTheme);
      else if (systemTheme.addListener) systemTheme.addListener(onSystemTheme);
    }
    document.getElementById('searchBtn').addEventListener('click', goSearch);
    window.addEventListener('hashchange', onRoute);
    var topbar = document.getElementById('topbar');
    window.addEventListener('scroll', function () {
      topbar.classList.toggle('scrolled', window.scrollY > 4);
    }, { passive: true });

    EI.pages = EI.pages || {};
    EI.api('/api/session').then(function (data) {
      state.user = data.user;
      if (!state.user) { location.href = '/login'; return; }
      renderNav();
      renderUser();
      if (!location.hash) location.hash = '#/overview';
      onRoute();
    }).catch(function (error) {
      console.error(error);
      EI.toast('会话读取失败，请刷新', 'bad');
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
