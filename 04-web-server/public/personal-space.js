/* Personal space preview. UI-only; demo activity stays labeled and drafts stay in this browser. */
(() => {
  'use strict';

  if (typeof labels === 'undefined' || typeof go !== 'function') {
    console.error('Personal space preview could not find the existing page router.');
    return;
  }

  Object.assign(labels, {
    personal: '我的空间',
    chat: '会话',
    websettings: '工作区设置',
    reading: '阅读室',
    writing: '写作室',
  });

  const content = document.querySelector('.content');
  const overview = document.querySelector('#page-overview');
  if (!content || !overview) return;

  const pages = document.createElement('div');
  pages.innerHTML = `
    <section class="page" id="page-personal">
      <div class="personal-topline"><span class="personal-eyebrow">ENTRY INFINITY · PERSONAL SPACE</span><span class="personal-demo">本地界面预览 · 示例数据</span></div>
      <div class="personal-heading"><div><h1>我的空间</h1><p>阅读、创作，以及正在进行的事情。</p></div></div>
      <div class="personal-hero-grid">
        <article class="card personal-feature personal-reading-feature">
          <div class="personal-feature-top"><span class="personal-feature-icon">▤</span><span class="personal-demo-tag">阅读示例</span></div>
          <div class="personal-feature-content"><p role="status">正在读取阅读记录…</p></div>
        </article>
        <article class="card personal-feature personal-writing-feature">
          <div class="personal-feature-top"><span class="personal-feature-icon">✎</span><span class="personal-demo-tag">草稿入口</span></div>
          <div class="personal-writing-content"><div class="personal-kicker">继续创作</div><h2>把想法接着写下去</h2><p>复用现有 Memos 与 Markdown 文档入口。这里的本地草稿不会上传。</p><div class="personal-writing-actions"><button class="btn btn-primary" data-page="writing">打开写作室</button><button class="btn btn-light" data-external="memos">进入 Memos ↗</button></div></div>
          <div class="personal-writing-decoration" aria-hidden="true"><span>#</span><i></i><i></i><i></i></div>
        </article>
      </div>
      <div class="personal-lower-grid">
        <article class="card personal-panel">
          <div class="personal-panel-heading"><div><h2>最近活动</h2><p>浏览记录、草稿和资料的入口</p></div><span class="personal-demo-tag">示意</span></div>
          <div class="personal-activity-list">
            <div class="personal-activity-row"><span class="personal-activity-icon">▤</span><div><b>阅读 · 绿山墙的安妮</b><small>今天 · 示例记录</small></div></div>
            <div class="personal-activity-row"><span class="personal-activity-icon file-icon">▧</span><div><b>查看 · 文件与知识库</b><small>最近 · 示例记录</small></div></div>
          </div>
        </article>
        <article class="card personal-system-panel"><div class="personal-system-symbol">⌂</div><div><span class="personal-kicker">工作站状态</span><h2>实时状态仍在原总览</h2><p>服务器、进程、流量和 AI 额度不在这里模拟。</p></div><button class="btn btn-light" data-page="overview">进入工作站总览 →</button></article>
      </div>
      <div class="personal-quick-row"><button data-page="files">文件与知识库 <span>→</span></button><button data-page="projects">项目与作品 <span>→</span></button><button data-external="dsh">AI 工作台 · DSH <span>↗</span></button><button data-external="calibre">Calibre 书库 <span>↗</span></button></div>
    </section>

    <section class="page" id="page-reading">
      <div class="personal-page-heading"><div><div class="personal-eyebrow">READING ROOM</div><h1>阅读室</h1><p>从现有 Calibre 书库继续阅读。</p></div><button class="btn btn-primary" data-external="calibre">打开 Calibre ↗</button></div>
      <div class="reading-room-grid"><article class="card personal-panel"><div class="personal-panel-heading"><div><h2>最近阅读</h2><p>来自 Calibre 书库</p></div><div class="reading-room-book"><div class="personal-book-cover" aria-hidden="true"><span>书库</span><small>CALIBRE</small></div><div><h3>正在从书库读取…</h3><p>保存的书签可用于跨设备续读。</p></div></div></article><article class="card personal-panel reading-room-entry"><span class="personal-feature-icon">▤</span><h2>打开你的书库</h2><p>继续由现有 Calibre 服务管理书籍与阅读。</p><button class="btn btn-light" data-external="calibre">进入书库 ↗</button></article></div>
    </section>

    <section class="page" id="page-writing">
      <div class="personal-page-heading"><div><div class="personal-eyebrow">WRITING ROOM</div><h1>写作室</h1><p>保留 Memos 作为现有写作入口；此处提供一个仅保存在本机浏览器的草稿框。</p></div><button class="btn btn-light" data-external="memos">打开现有 Memos ↗</button></div>
      <article class="card personal-editor"><div class="personal-editor-heading"><div><h2>本地 Markdown 草稿</h2><p>内容只保存在当前浏览器的 localStorage，不会发送到服务器。</p></div><span id="personalDraftStatus" class="personal-demo-tag">本地预览</span></div><label for="personalDraftTitle">标题</label><input id="personalDraftTitle" class="input" type="text" maxlength="120" placeholder="给这段草稿起个名字"><label for="personalDraftBody">正文 · 支持 Markdown 语法</label><textarea id="personalDraftBody" class="personal-draft-body" spellcheck="false" placeholder="# 写下你的想法…&#10;&#10;支持标题、列表、引用和粗体。"></textarea><div class="personal-editor-footer"><span class="sub">本地草稿不会与线上 Memos 同步。</span><button id="savePersonalDraft" class="btn btn-primary">保存到此浏览器</button></div></article>
    </section>`;
  const newPages = [...pages.children];
  for (const page of newPages) content.insertBefore(page, overview);

  const previewMode = ['localhost', '127.0.0.1', '::1'].includes(location.hostname);
  const siteOrigin = 'https://entryinfinity.xyz';
  const serviceURL = (path) => previewMode ? `${siteOrigin}${path}` : path;
  if (previewMode) {
    const notice = document.createElement('div');
    notice.className = 'personal-preview-banner';
    notice.setAttribute('role', 'note');
    notice.textContent = '本地预览：文件、项目、活动与额度页中的静态示例不代表线上实时数据；服务器指标需通过认证工作站查看。';
    content.insertBefore(notice, content.firstElementChild);
  }

  document.querySelector('.sidebar > .group-label')?.remove();
  const nav = document.querySelector('#sideNav');
  const oldPageNodes = new Map([...nav.querySelectorAll(':scope > [data-page]')].map((el) => [el.dataset.page, el]));
  const pageButton = (page, icon, label) => {
    const button = oldPageNodes.get(page) || document.createElement('button');
    button.dataset.page = page;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = `<span class="ico" aria-hidden="true">${icon}</span><span class="entry-nav-label">${label}</span>`;
    return button;
  };
  const sectionLabel = (text) => {
    const label = document.createElement('div');
    label.className = 'group-label';
    label.textContent = text;
    return label;
  };

  // 外部服务单独一组、两列紧凑排列，避免把 19 项塞进同一列造成侧边栏溢出。
  const serviceGrid = document.createElement('div');
  serviceGrid.className = 'nav-services';
  const serviceChip = (name, icon, label, path) => {
    const button = document.createElement('button');
    button.className = 'service-chip';
    button.dataset.external = name;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = `<span class="ico" aria-hidden="true">${icon}</span><span class="entry-nav-label">${label}</span>`;
    if (name === 'ops') button.style.display = 'none';
    return button;
  };
  serviceGrid.append(
    serviceChip('dsh', '◈', 'DSH', '/dsh'),
    serviceChip('codex', '⌘', 'Codex', '/codex/'),
    serviceChip('calibre', '▥', '书库', '/calibre/'),
    serviceChip('ops', '◷', '运维', '/operations'),
    serviceChip('memos', '✎', 'Memos', '/memos/'),
    serviceChip('wbos', '✦', 'WBOS 世界观', '/wbos/'),
  );

  const tasks = document.createElement('button');
  tasks.type = 'button';
  tasks.title = '任务与调度';
  tasks.setAttribute('aria-label', '任务与调度');
  tasks.innerHTML = '<span class="ico" aria-hidden="true">☷</span><span class="entry-nav-label">任务</span>';
  tasks.onclick = () => {
    document.querySelector('.sidebar')?.classList.remove('mobile-open');
    document.querySelector('#entryTaskButton')?.click();
  };
  nav.replaceChildren(
    sectionLabel('工作区'),
    pageButton('overview', '◫', '总览'),
    pageButton('chat', '◈', '会话'),
    pageButton('files', '▧', '资料'),
    pageButton('projects', '▦', '项目'),
    tasks,
    sectionLabel('个人空间'),
    pageButton('personal', '⌂', '我的空间'),
    pageButton('reading', '▤', '阅读室'),
    pageButton('writing', '✎', '写作室'),
    sectionLabel('管理'),
    pageButton('admin', '♙', '管理后台'),
    pageButton('websettings', '⚙', '工作区设置'),
    pageButton('account', '◉', '账户信息'),
    sectionLabel('服务'),
    serviceGrid,
  );
  const servicePaths = { dsh: '/dsh', codex: '/codex/', calibre: '/calibre/', ops: '/operations', memos: '/memos/', wbos: '/wbos/' };
  const knownPaths = new Set(Object.values(servicePaths));
  document.addEventListener('click', (event) => {
    const control = event.target.closest?.('[data-external], [data-tool="dsh"], [data-tool="codex"], a[href]');
    if (!control || control.disabled || event.button !== 0) return;
    let path = servicePaths[control.dataset.external || control.dataset.tool];
    if (!path && control.tagName === 'A') {
      const url = new URL(control.href, location.href);
      if (url.origin === location.origin && knownPaths.has(url.pathname)) path = url.pathname + url.search + url.hash;
    }
    if (!path) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    document.querySelector('.sidebar')?.classList.remove('mobile-open');
    const newTab = event.ctrlKey || event.metaKey || event.shiftKey || webPrefs.externalTarget === 'new';
    window.open(serviceURL(path), newTab ? '_blank' : '_self', 'noopener,noreferrer');
  }, true);

  const crumb = document.querySelector('.crumb');
  const pageGroups = { personal: '我的空间', reading: '我的空间', writing: '我的空间', files: '我的空间', projects: '工作区', chat: '工作区', overview: '工作区',  admin: '工作站', websettings: '工作站', account: '工作站' };
  crumb.innerHTML = '<span id="crumb" hidden>我的空间</span><span class="breadcrumb-prefix">Entry Infinity</span><b class="breadcrumb-group">我的空间</b><span class="breadcrumb-sep">/</span><b class="breadcrumb-current">我的空间</b>';

  const mobileNav = document.querySelector('#mobileNav');
  mobileNav.innerHTML = '<button data-page="overview"><span>◫</span>总览</button><button data-page="chat"><span>◈</span>会话</button><button data-page="files"><span>▧</span>资料</button><button data-page="projects"><span>▦</span>项目</button><button data-page="personal"><span>⌂</span>空间</button><button id="mobileMore" type="button"><span>⋯</span>更多</button>';

  function navigate(page, historyMode = 'push') {
    if (!Object.hasOwn(labels, page) || !document.getElementById('page-' + page)) return;
    go(page);
    activeReadingPage = page;
    window.dispatchEvent(new CustomEvent('ei:page', { detail: { page } }));
    loadReading();
    document.querySelectorAll('[data-page]').forEach((control) => {
      if (control.dataset.page === page) control.setAttribute('aria-current', 'page');
      else control.removeAttribute('aria-current');
    });
    document.title = `${labels[page] || '我的空间'} · Entry Infinity`;
    document.querySelectorAll('.breadcrumb-current').forEach((el) => { el.textContent = labels[page] || page; });
    document.querySelectorAll('.breadcrumb-group').forEach((el) => { el.textContent = pageGroups[page] || '工作站'; });
    document.querySelector('.sidebar')?.classList.remove('mobile-open');
    try {
      if (historyMode && location.hash !== '#' + page) {
        if (historyMode === 'replace') history.replaceState(null, '', '#' + page);
        else history.pushState(null, '', '#' + page);
      }
    } catch { /* 预览环境不支持改地址时忽略 */ }
  }
  document.querySelectorAll('[data-page]').forEach((button) => { button.onclick = () => navigate(button.dataset.page); });

  // 移动端：汉堡与「更多」都打开侧边栏抽屉（覆盖 base-ui 的提示 toast）
  const openDrawer = () => document.querySelector('.sidebar')?.classList.add('mobile-open');
  const menuBtn = document.querySelector('#menuBtn');
  if (menuBtn) menuBtn.onclick = openDrawer;
  document.querySelector('#mobileMore')?.addEventListener('click', openDrawer);
  document.addEventListener('click', (event) => {
    const sidebar = document.querySelector('.sidebar');
    if (!sidebar?.classList.contains('mobile-open')) return;
    if (sidebar.contains(event.target) || menuBtn?.contains(event.target)) return;
    if (event.target.closest?.('#mobileMore, #mobileNav')) return;
    sidebar.classList.remove('mobile-open');
  });
  // 抽屉打开时点击遮罩或任一导航项即关闭
  const drawerBackdrop = document.createElement('div');
  drawerBackdrop.className = 'drawer-backdrop';
  drawerBackdrop.addEventListener('click', () => document.querySelector('.sidebar')?.classList.remove('mobile-open'));
  document.body.append(drawerBackdrop);
  document.querySelectorAll('.sidebar [data-page], .sidebar [data-external]').forEach((item) => {
    item.addEventListener('click', () => document.querySelector('.sidebar')?.classList.remove('mobile-open'));
  });

  const globalSearch = document.querySelector('#globalSearchInput');
  if (globalSearch) {
    const searchForm = globalSearch.closest('form');
    if (previewMode && searchForm) searchForm.addEventListener('submit', (event) => {
      event.preventDefault();
      window.toast('本地预览不会发送搜索内容；线上搜索入口仍保留。');
    });
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        globalSearch.focus();
      }
    });
  }
  document.querySelector('#personalSearchHint')?.addEventListener('click', () => globalSearch?.focus());

  const draftKey = 'entry-infinity-personal-preview-draft-v1';
  const titleInput = document.querySelector('#personalDraftTitle');
  const bodyInput = document.querySelector('#personalDraftBody');
  const draftStatus = document.querySelector('#personalDraftStatus');
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey) || 'null');
    if (saved && typeof saved === 'object') {
      titleInput.value = typeof saved.title === 'string' ? saved.title : '';
      bodyInput.value = typeof saved.body === 'string' ? saved.body : '';
      draftStatus.textContent = '已从此浏览器恢复';
    }
  } catch { draftStatus.textContent = '本地存储不可用'; }
  [titleInput, bodyInput].forEach((field) => field.addEventListener('input', () => { draftStatus.textContent = '有未保存修改'; }));
  document.querySelector('#savePersonalDraft').addEventListener('click', () => {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ title: titleInput.value, body: bodyInput.value, savedAt: new Date().toISOString() }));
      draftStatus.textContent = '已保存到此浏览器';
      window.toast('本地草稿已保存');
    } catch { draftStatus.textContent = '保存失败：浏览器存储不可用'; }
  });

  // 移除三个不再使用的页面：虚构的 AI 对话、与真实 DSH 冲突的智能体列表，
  // 以及与「总网页设置」重复的旧设置页（它和占位页都叫「账户设置」）。
  ['#page-dsh', '#page-settings'].forEach((selector) => {
    document.querySelector(selector)?.remove();
  });

  const escHtml = (value) => String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const readingState = {
    unlinked: '当前账户的书库还未关联。请先进入书库。',
    restricted: '请在书库内查看当前账户允许访问的阅读记录。',
    empty: '还没有阅读记录。打开一本书并保存书签后即可在这里续读。',
    error: '暂时无法读取阅读记录。请重试。',
    loading: '正在读取阅读记录…',
  };
  const bookCard = (book) => {
    const status = book.readStatus === 1 ? '已读完' : book.readStatus === 2 ? '阅读中' : '已保存书签';
    const id = Number(book.id);
    const url = book.resume ? '/calibre/read/' + id + '/epub' : '/calibre/book/' + id;
    return '<article class="personal-feature-copy reading-history-item"><h3>' + escHtml(book.title) + '</h3>'
      + '<p>' + escHtml(book.author || '未知作者') + ' · ' + status + '</p>'
      + '<a class="btn btn-light" href="' + url + '">' + (book.resume ? '继续阅读 EPUB' : '打开此书') + '</a></article>';
  };
  const renderReading = (items, state) => {
    const home = document.querySelector('#page-personal .personal-reading-feature .personal-feature-content');
    const room = document.querySelector('#page-reading .reading-room-book');
    const activity = document.querySelector('#page-personal .personal-activity-list');
    const message = '<p role="status">' + readingState[state] + '</p>' +
      (state === 'error' ? '<button type="button" class="btn btn-light" data-reading-retry>重试</button>' : '');
    if (home) home.innerHTML = items.length ? bookCard(items[0]) : message;
    if (room) room.innerHTML = items.length ? items.map(bookCard).join('') : message;
    if (activity) {
      activity.innerHTML = items.length
        ? items.map(book => '<div class="personal-activity-row"><span aria-hidden="true">▤</span><div><b>' +
          escHtml(book.title) + '</b><small>' + escHtml(book.author || '') + '</small></div></div>').join('')
        : message;
    }
    document.querySelectorAll('[data-reading-retry]').forEach(button => { button.onclick = () => loadReading(true); });
  };
  let readingRequest;
  let readingAt = 0;
  let activeReadingPage;
  function loadReading(force = false) {
    if (previewMode || !['personal', 'reading'].includes(activeReadingPage) ||
        document.visibilityState !== 'visible' || readingRequest) return;
    if (!force && Date.now() - readingAt < 30000) return;
    renderReading([], 'loading');
    readingRequest = fetch('/api/reading/recent?limit=6', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8000) })
      .then(response => {
        if (!response.ok) throw new Error('Reading history unavailable');
        return response.json();
      })
      .then(data => {
        const items = Array.isArray(data.items) ? data.items.filter(book => Number.isSafeInteger(book.id) && book.id > 0) : [];
        readingAt = Date.now();
        renderReading(items, data.state === 'unlinked' || data.state === 'restricted' ? data.state : 'empty');
      })
      .catch(() => { readingAt = 0; renderReading([], 'error'); })
      .finally(() => { readingRequest = null; });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') loadReading(true);
  });
  window.addEventListener('pageshow', event => { if (event.persisted) loadReading(true); });
  window.addEventListener('ei:refresh', () => loadReading(true));

  const WEB_KEY = 'entry-infinity-web-prefs-v1';
  const defaults = { theme: 'system', accent: 'purple', density: 'cozy', reduceMotion: false,
    showResourceCards: true, showAiStatus: true, showTraffic: true, showRecentActivity: true,
    refreshSeconds: 30, landingPage: 'personal', externalTarget: 'new' };
  const accents = {
    purple: ['#5746c2', '#eeecfe', '#302753', '#bdb3ff'],
    blue: ['#2459b7', '#e8f0ff', '#1d2b45', '#a7c6ff'],
    green: ['#266753', '#e4f3ed', '#203d34', '#91d7bd'],
    amber: ['#89540e', '#fdf2df', '#3a2e18', '#ffd193'],
    rose: ['#a63667', '#fdeaf2', '#3d1f2b', '#ffaed0'],
  };
  const options = {
    theme: ['system', 'light', 'dark'], accent: Object.keys(accents),
    density: ['compact', 'cozy', 'roomy'], refreshSeconds: [0, 30, 60, 300],
    landingPage: ['personal', 'overview', 'chat', 'files', 'projects', 'reading', 'writing'],
    externalTarget: ['new', 'self'],
  };
  const controls = {
    theme: 'webTheme', accent: 'accentColor', density: 'density', reduceMotion: 'reduceMotion',
    showResourceCards: 'showResourceCards', showAiStatus: 'showAiStatus', showTraffic: 'showTraffic',
    showRecentActivity: 'showRecentActivity', refreshSeconds: 'refreshInterval',
    landingPage: 'landingPage', externalTarget: 'externalTarget',
  };
  function normalizePrefs(value) {
    const source = value && typeof value === 'object' ? value : {};
    const next = { ...defaults };
    for (const key of Object.keys(defaults)) {
      if (options[key]?.includes(source[key]) || (typeof defaults[key] === 'boolean' && typeof source[key] === 'boolean')) {
        next[key] = source[key];
      }
    }
    if (!options.theme.includes(source.theme) && typeof source.dark === 'boolean') {
      next.theme = source.dark ? 'dark' : 'light';
    }
    return next;
  }
  let webPrefs = { ...defaults };
  try { webPrefs = normalizePrefs(JSON.parse(localStorage.getItem(WEB_KEY) || '{}')); } catch { /* Storage can be unavailable. */ }
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const systemMotion = matchMedia('(prefers-reduced-motion: reduce)');
  function applyAppearance() {
    const root = document.documentElement;
    const dark = webPrefs.theme === 'dark' || (webPrefs.theme === 'system' && systemTheme.matches);
    root.dataset.theme = dark ? 'dark' : 'light';
    root.dataset.density = webPrefs.density;
    root.dataset.motion = webPrefs.reduceMotion || systemMotion.matches ? 'off' : 'on';
    const [accent, soft, darkSoft, darkAccent] = accents[webPrefs.accent];
    root.style.setProperty('--accent', dark ? darkAccent : accent);
    root.style.setProperty('--entry-solid-accent', accent);
    root.style.setProperty('--accent-soft', dark ? darkSoft : soft);
    root.style.setProperty('--purple', dark ? darkAccent : accent);
    root.style.setProperty('--lav', dark ? darkSoft : soft);
  }
  function applyModules() {
    const visible = {
      '.health,.processes': webPrefs.showResourceCards,
      '.tasks,.balances,.automations': webPrefs.showAiStatus,
      '.traffic': webPrefs.showTraffic,
    };
    for (const [selectors, show] of Object.entries(visible)) {
      const root = document.querySelector('#page-overview');
      root?.querySelectorAll(selectors).forEach(panel => { panel.hidden = !show; });
    }
    const activityCard = document.querySelector('#page-personal .personal-activity-list')?.closest('.card');
    if (activityCard) activityCard.hidden = !webPrefs.showRecentActivity;
  }
  function applySettings() {
    applyAppearance();
    applyModules();
    window.dispatchEvent(new CustomEvent('ei:preferences-saved', { detail: { refreshSeconds: webPrefs.refreshSeconds } }));
  }
  function syncControls() {
    for (const [key, id] of Object.entries(controls)) {
      const input = document.getElementById(id);
      if (!input) continue;
      if (input.type === 'checkbox') input.checked = webPrefs[key];
      else input.value = String(webPrefs[key]);
    }
  }
  function saveSettings(next, successMessage) {
    webPrefs = normalizePrefs(next);
    let message = successMessage;
    try { localStorage.setItem(WEB_KEY, JSON.stringify(webPrefs)); }
    catch { message = '设置已生效，浏览器关闭后不会保留。'; }
    syncControls();
    applySettings();
    document.querySelector('#entrySettingsStatus').textContent = message;
  }
  for (const [key, id] of Object.entries(controls)) {
    document.getElementById(id)?.addEventListener('change', event => {
      const control = event.currentTarget;
      const value = control.type === 'checkbox' ? control.checked :
        key === 'refreshSeconds' ? Number(control.value) : control.value;
      saveSettings({ ...webPrefs, [key]: value }, '设置已保存。');
    });
  }
  document.querySelector('#resetWebSettings')?.addEventListener('click', () => {
    if (window.confirm('恢复工作区默认设置？')) saveSettings(defaults, '已恢复默认设置。');
  });
  systemTheme.addEventListener('change', applyAppearance);
  systemMotion.addEventListener('change', applyAppearance);
  syncControls();
  applySettings();

  const initialPage = location.hash.replace(/^#/, '');
  const landing = webPrefs.landingPage;
  const validPage = (page) => Object.hasOwn(labels, page) && document.getElementById('page-' + page);
  navigate(validPage(initialPage) ? initialPage : landing, 'replace');

  window.addEventListener('hashchange', () => {
    const page = location.hash.slice(1);
    navigate(validPage(page) ? page : webPrefs.landingPage, validPage(page) ? null : 'replace');
  });
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && globalSearch) {
      event.preventDefault();
      globalSearch.focus();
    }
    if (event.key === 'Escape') document.querySelector('.sidebar')?.classList.remove('mobile-open');
  });
})();
