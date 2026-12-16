(() => {
  const root = document.documentElement;
  if (/\bEntryInfinityAndroid\/\d/.test(navigator.userAgent)) root.dataset.entryNative = '';
  const appTheme = navigator.userAgent.match(/EntryTheme\/(dark|light)/i);
  if (appTheme) {
    root.dataset.entryTheme = appTheme[1].toLowerCase();
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', appTheme[1].toLowerCase() === 'dark' ? '#0A1119' : '#F4F1E8');
  }
  const current = location.pathname.replace(/\/$/, '') || '/';
  let sameTab = false;
  try { sameTab = JSON.parse(localStorage.getItem('entry-infinity-web-prefs-v1') || '{}')?.externalTarget === 'self'; }
  catch { /* The standard navigation still works without local storage. */ }
  for (const link of document.querySelectorAll('.entry-services a')) {
    const route = new URL(link.href).pathname.replace(/\/$/, '') || '/';
    if (route === current || (route === '/' && current === '/index.html')) {
      link.setAttribute('aria-current', 'page');
    }
    if (sameTab && route !== '/') link.target = '_self';
  }

  // 字体：MiSans（内置）/ 系统字体，一键切换
  const FONT_KEY = 'ei-font-v1';
  const applyFont = (v) => {
    const next = v === 'system' ? 'system' : 'misans';
    root.dataset.font = next;
    try { localStorage.setItem(FONT_KEY, next); } catch { /* 隐私模式忽略 */ }
    const btn = document.getElementById('fontBtn');
    if (btn) {
      btn.textContent = next === 'misans' ? 'Mi' : 'Aa';
      btn.title = next === 'misans' ? '当前 MiSans，点击切系统字体' : '当前系统字体，点击切 MiSans';
    }
  };
  let savedFont = 'misans';
  try { savedFont = localStorage.getItem(FONT_KEY) || 'misans'; } catch { /* 默认 MiSans */ }
  applyFont(savedFont);

  const mountFontBtn = () => {
    const bar = document.getElementById('topbar');
    if (!bar || document.getElementById('fontBtn')) return;
    const btn = document.createElement('button');
    btn.className = 'icon-btn';
    btn.id = 'fontBtn';
    btn.type = 'button';
    btn.setAttribute('aria-label', '切换字体');
    btn.style.fontFamily = 'MiSans, sans-serif';
    btn.style.fontWeight = '600';
    btn.style.fontSize = '13px';
    btn.addEventListener('click', () => {
      applyFont(root.dataset.font === 'misans' ? 'system' : 'misans');
    });
    const themeBtn = document.getElementById('themeBtn');
    if (themeBtn && themeBtn.parentNode === bar) bar.insertBefore(btn, themeBtn);
    else bar.appendChild(btn);
    applyFont(root.dataset.font);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountFontBtn, { once: true });
  } else {
    mountFontBtn();
  }
})();
