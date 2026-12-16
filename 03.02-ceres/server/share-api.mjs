import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.EI_SHARE_PORT) || 8110;
const DIR = process.env.EI_SHARE_DIR || '<data-dir>/share';
const DB_FILE = path.join(DIR, 'share.sqlite');
const SITE = process.env.EI_SHARE_SITE || 'https://entryinfinity.xyz';
const HUB_PUBLIC = process.env.EI_SHARE_HUB_PUBLIC === '1';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED_FILE = process.env.EI_SHARE_SEED || path.join(HERE, 'share-seed.json');

const db = new DatabaseSync(DB_FILE);
try { db.exec('PRAGMA journal_mode=WAL'); } catch { /* 只读时忽略 */ }

function esc(value) {
  return String(value == null ? '' : value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function typeHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': `default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'nonce-${SCRIPT_NONCE}'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    ...extra,
  };
}

function hubHeaders(extra = {}) {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': `default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'nonce-${SCRIPT_NONCE}'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    ...extra,
  };
}

const STATUS = {
  interested: ['感兴趣', 's-interested'],
  trying: ['试用中', 's-trying'],
  used: ['用过', 's-used'],
  keep: ['必存', 's-keep'],
  archived: ['归档', 's-archived'],
};

function safeJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function initStore() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS share_items (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'interested',
      meta TEXT NOT NULL DEFAULT '{}',
      note TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      created TEXT NOT NULL,
      updated TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS share_items_category ON share_items(category);
    CREATE INDEX IF NOT EXISTS share_items_status ON share_items(status);
  `);
}

function seedStore() {
  let rows;
  try { rows = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') console.error('share seed read failed:', error.message);
    return;
  }
  if (!Array.isArray(rows)) return;
  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT OR IGNORE INTO share_items
      (id, category, title, url, description, tags, status, meta, note, pinned, created, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let added = 0;
  for (const row of rows) {
    if (!row || !row.id || !row.category || !row.title || !row.url) continue;
    const result = insert.run(
      String(row.id), String(row.category), String(row.title), String(row.url),
      String(row.description || ''), JSON.stringify(row.tags || []),
      STATUS[row.status] ? row.status : 'interested',
      JSON.stringify(row.meta || {}), String(row.note || ''),
      Number(row.pinned) || 0, now, now
    );
    added += Number(result.changes) || 0;
  }
  if (added) console.log('share seed inserted:', added);
}

initStore();
seedStore();


/* ---------- 渲染层：与主站同一套 Entry Harmony 视觉 ---------- */
const UI_VERSION = '20261209-share2';
const SCRIPT_NONCE = crypto.randomBytes(16).toString('base64');

/* 与主站 data-theme 同步：同一 origin 的 localStorage 偏好 + 系统回退。
   分享页是独立文档，不能继承主站的 data-theme，所以在 head 里做一次早读。 */
const THEME_BOOT = `<script nonce="${SCRIPT_NONCE}">(function(){
  try {
    var prefs = JSON.parse(localStorage.getItem('entry-infinity-prefs-v2') || '{}') || {};
    var choice = prefs.theme || 'system';
    var appTheme = document.documentElement.dataset.appTheme ||
      (navigator.userAgent.match(/EntryTheme\\/(dark|light)/i) || [])[1];
    var systemDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var dark = choice === 'dark' || (choice === 'system' && (appTheme ? appTheme === 'dark' : systemDark));
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0A1119' : '#F4F1E8');
  } catch (e) { /* 隐私模式/损坏偏好：保留系统回退 */ }
})();</script>`;

const SHARE_CSS = `
:root{
  color-scheme:light;
  --bg:#F4F1E8;--surface:#FAF8F1;--surface-2:#EFEBDD;--surface-3:#E4DFCE;
  --line:rgba(10,10,10,.14);--line-strong:rgba(10,10,10,.28);
  --ink:#0A0A0A;--ink-2:#24241F;--muted:#6E6A5C;--faint:#9C9788;
  --accent:#1D4E6F;--accent-2:#3A6B8C;--accent-ink:#F8F6EE;--accent-soft:#E7E3D3;--accent-line:#C9C3AE;
  --ok:#3C6B4A;--ok-soft:#E6EFE6;--warn:#A8641E;--warn-soft:#F5E9D8;--bad:#C1352C;--bad-soft:#F6E3DF;
  --signal:#E4EF00;--signal-ink:#0A0A0A;
  --grid-c:rgba(10,10,10,.045);
  --nav-w:214px;
  --ei-font-mono:"DejaVu Sans Mono","JetBrains Mono","SFMono-Regular",Menlo,Consolas,monospace;
}
:root[data-theme="dark"]{
  color-scheme:dark;
  --bg:#0A1119;--surface:#0B141C;--surface-2:#0E1A24;--surface-3:#122230;
  --line:rgba(150,195,230,.14);--line-strong:rgba(150,195,230,.28);
  --ink:#E7EDF3;--ink-2:#B6C4D0;--muted:#6C8092;--faint:#445465;
  --accent:#3E9BD6;--accent-2:#7FB9DD;--accent-ink:#05090E;--accent-soft:#0F2233;--accent-line:#1C4A6B;
  --ok:#5FB98A;--ok-soft:#0E2A25;--warn:#D9A05B;--warn-soft:#2A2110;--bad:#D9534F;--bad-soft:#2A1218;
  --signal:#3E9BD6;--signal-ink:#05090E;
  --grid-c:rgba(140,190,225,.05);
}
@media (prefers-color-scheme:dark){
  :root:not([data-theme]){
    color-scheme:dark;
    --bg:#0A1119;--surface:#0B141C;--surface-2:#0E1A24;--surface-3:#122230;
    --line:rgba(150,195,230,.14);--line-strong:rgba(150,195,230,.28);
    --ink:#E7EDF3;--ink-2:#B6C4D0;--muted:#6C8092;--faint:#445465;
    --accent:#3E9BD6;--accent-2:#7FB9DD;--accent-ink:#05090E;--accent-soft:#0F2233;--accent-line:#1C4A6B;
    --ok:#5FB98A;--ok-soft:#0E2A25;--warn:#D9A05B;--warn-soft:#2A2110;--bad:#D9534F;--bad-soft:#2A1218;
    --signal:#3E9BD6;--signal-ink:#05090E;
    --grid-c:rgba(140,190,225,.05);
  }
}
*{box-sizing:border-box}
html,body{min-height:100%}
body{
  margin:0;background:var(--bg);color:var(--ink);
  background-image:linear-gradient(var(--grid-c) 1px,transparent 1px),linear-gradient(90deg,var(--grid-c) 1px,transparent 1px);
  background-size:24px 24px;background-attachment:fixed;
  font-family:"MiSans","Entry Harmony","PingFang SC","Noto Sans SC",-apple-system,"Segoe UI",sans-serif;
  font-size:13.5px;line-height:1.6;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
}
a{color:var(--accent);text-decoration:none}
button,input,select,textarea{font:inherit;color:inherit}
button{cursor:pointer}
::selection{background:var(--signal);color:var(--signal-ink)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.ico{width:16px;height:16px;flex:0 0 auto;display:inline-block;vertical-align:-3px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}

/* ---------- 主站式双栏外壳 ---------- */
.layout{display:grid;grid-template-columns:var(--nav-w) minmax(0,1fr);min-height:100vh}
.sidebar{
  position:sticky;top:0;height:100vh;display:flex;flex-direction:column;gap:0;
  padding:0 0 12px;background:var(--bg);border-right:1px solid var(--line-strong);overflow:auto;
}
.brand{display:flex;align-items:center;gap:10px;padding:16px 16px 15px;margin-bottom:5px;border-bottom:1px solid var(--line-strong);color:var(--ink);text-decoration:none}
.brand .mark{width:30px;height:30px;flex:0 0 auto;display:grid;place-items:center;background:var(--ink);color:var(--bg);font-size:17px;line-height:1;font-family:"DejaVu Sans",sans-serif}
.brand-copy{min-width:0}
.brand-copy b{display:block;font-size:12.5px;line-height:1.2;letter-spacing:.10em;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.brand-copy small{display:block;margin-top:4px;font-size:7.5px;line-height:1.2;letter-spacing:.16em;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.side-cta{
  display:flex;align-items:center;gap:9px;min-height:38px;margin:10px 12px 12px;padding:0 12px;
  background:var(--ink);color:var(--bg);font-size:11.5px;letter-spacing:.05em;text-decoration:none;
  transition:background .15s ease,color .15s ease;
}
.side-cta:hover{background:var(--accent);color:var(--accent-ink)}
.side-cta .ico{width:15px;height:15px}
.nav{display:flex;flex-direction:column}
.nav-label{
  padding:12px 16px 7px;font-family:var(--ei-font-mono);font-size:7px;font-weight:400;
  line-height:1.2;letter-spacing:.22em;text-transform:uppercase;color:var(--faint);
}
.nav a{
  display:flex;align-items:center;gap:9px;min-height:38px;padding:9px 16px;
  border-left:2px solid transparent;color:var(--ink-2);font-size:11.5px;letter-spacing:.04em;text-decoration:none;
  transition:background .15s ease,color .15s ease;
}
.nav a:hover{background:var(--surface-2);color:var(--ink)}
.nav a[aria-current="page"]{background:var(--signal);border-left-color:var(--signal);color:var(--signal-ink);font-weight:700}
.nav a .ico{width:15px;height:15px;opacity:.7}
.nav a[aria-current="page"] .ico{opacity:1}
.nav a em{
  margin-left:auto;font-family:var(--ei-font-mono);font-size:9px;font-style:normal;letter-spacing:0;
  color:var(--muted);font-weight:400;
}
.nav a[aria-current="page"] em{color:var(--signal-ink);opacity:.72}
.side-foot{margin-top:auto;padding:12px 14px 0;border-top:1px solid var(--line)}
.side-badge{
  display:inline-block;margin-bottom:8px;padding:2px 6px;background:var(--signal);color:var(--signal-ink);
  font-family:var(--ei-font-mono);font-size:7.5px;letter-spacing:.14em;line-height:1.6;
}
.side-foot p{margin:0;color:var(--muted);font-size:10px;line-height:1.7}

.main{min-width:0;display:flex;flex-direction:column}
.topbar{
  position:sticky;top:0;z-index:15;display:flex;align-items:center;gap:10px;
  padding:11px clamp(16px,2.4vw,32px);background:color-mix(in srgb,var(--bg) 88%,transparent);
  backdrop-filter:blur(8px);border-bottom:1px solid var(--line-strong);
}
.page-heading{display:flex;align-items:center;gap:10px;min-width:0}
.page-heading h1{margin:0;font-size:15px;line-height:1.2;font-weight:700;letter-spacing:.02em;white-space:nowrap}
.page-heading .sub{font-family:var(--ei-font-mono);font-size:8px;line-height:1.2;letter-spacing:.14em;color:var(--faint);white-space:nowrap}
.spacer{flex:1}
.top-btn{
  display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 12px;
  border:1px solid var(--ink);background:var(--ink);color:var(--bg);
  font-family:var(--ei-font-mono);font-size:9.5px;letter-spacing:.12em;text-transform:uppercase;text-decoration:none;
  transition:background .15s ease,color .15s ease,border-color .15s ease;
}
.top-btn:hover{background:var(--signal);border-color:var(--signal);color:var(--signal-ink)}
.top-btn .ico{width:14px;height:14px}
.mobile-brand{display:none;align-items:center;gap:9px;min-width:0;color:var(--ink);text-decoration:none}
.mobile-brand .mark{width:30px;height:30px;flex:0 0 auto;display:grid;place-items:center;background:var(--ink);color:var(--bg);font-size:17px;line-height:1}
.mobile-brand b{display:block;font-size:12px;line-height:1.1;letter-spacing:.08em;white-space:nowrap}
.mobile-brand small{display:block;margin-top:3px;font-size:7px;line-height:1.1;letter-spacing:.14em;color:var(--muted);white-space:nowrap}
.share-mobile-nav{display:none}
.content{width:100%;max-width:1440px;margin:0 auto;padding:clamp(20px,3vw,34px) clamp(16px,2.4vw,32px) 48px;flex:1}
.share-foot{
  display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;
  padding:14px clamp(16px,2.4vw,32px);border-top:1px solid var(--line);
  color:var(--faint);font-family:var(--ei-font-mono);font-size:8px;letter-spacing:.08em;line-height:1.6;
}

/* ---------- Hero / 区块标题 ---------- */
.share-hero{padding:6px 0 24px;margin-bottom:20px;border-bottom:1px solid var(--line-strong)}
.kicker{
  display:flex;align-items:center;gap:8px;margin:0 0 12px;color:var(--accent);
  font-family:var(--ei-font-mono);font-size:9.5px;line-height:1.2;letter-spacing:.18em;text-transform:uppercase;
}
.kicker::before{content:"";width:22px;height:1.5px;background:var(--accent);display:inline-block}
.share-hero h1{margin:0;font-size:clamp(30px,4vw,46px);line-height:1.06;font-weight:700;letter-spacing:-.045em;max-width:16ch}
.share-hero .lede{max-width:62ch;margin:14px 0 0;color:var(--muted);font-size:14px;line-height:1.7}
.section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding-bottom:6px;margin:0 0 0;border-bottom:1px solid var(--line-strong)}
.section-head h2{margin:0;font-family:var(--ei-font-mono);font-size:9.5px;font-weight:400;letter-spacing:.18em;text-transform:uppercase;color:var(--ink-2)}
.section-head h2::before{content:"[ ";color:var(--faint)}
.section-head h2::after{content:" ]";color:var(--faint)}
.section-head .more{font-family:var(--ei-font-mono);font-size:7.5px;letter-spacing:.12em;color:var(--muted);white-space:nowrap}

/* ---------- Hub 入口 ---------- */
.hub-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px;background:var(--line-strong);border:1px solid var(--line-strong)}
.hub-card{
  position:relative;display:flex;flex-direction:column;gap:8px;min-height:238px;padding:22px;
  background:var(--surface);color:var(--ink);text-decoration:none;
  transition:background .15s ease;
}
.hub-card:hover{background:var(--surface-2)}
.hub-card::after{content:"";position:absolute;top:0;right:0;width:9px;height:9px;background:var(--signal)}
.hub-card:focus-visible::after{width:100%;height:2px}
.hub-top{display:flex;justify-content:space-between;gap:10px;align-items:center}
.cat{font-family:var(--ei-font-mono);font-size:8px;letter-spacing:.16em;text-transform:uppercase;color:var(--faint);white-space:nowrap}
.hub-card .num{font-family:var(--ei-font-mono);font-size:48px;font-weight:700;line-height:1;letter-spacing:-.04em;color:var(--accent);margin:2px 0 0}
.hub-card h2{margin:0;font-size:16px;line-height:1.35;font-weight:700;letter-spacing:-.01em}
.hub-card p{margin:0;color:var(--muted);font-size:12px;line-height:1.65;max-width:38ch}
.hub-counts{font-family:var(--ei-font-mono);font-size:8px;line-height:1.7;letter-spacing:.03em;color:var(--muted)}
.hub-card .go{
  display:inline-flex;align-items:center;gap:7px;margin-top:auto;padding-top:12px;
  border-top:1px solid var(--line);font-family:var(--ei-font-mono);font-size:9px;letter-spacing:.14em;text-transform:uppercase;color:var(--accent);
}
.hub-card .go .ico{width:13px;height:13px;transition:transform .15s ease}
.hub-card:hover .go .ico{transform:translateX(3px)}

/* ---------- 计数 / 说明 ---------- */
.stat-line{display:flex;flex-wrap:wrap;margin:16px 0 0;background:var(--surface);border:1px solid var(--line)}
.stat-line span{flex:1 1 90px;min-width:0;padding:10px 12px;border-right:1px solid var(--line)}
.stat-line span:last-child{border-right:0}
.stat-line b{display:block;font-family:var(--ei-font-mono);font-size:7px;font-weight:400;letter-spacing:.16em;text-transform:uppercase;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.stat-line em{display:block;margin-top:3px;font-family:var(--ei-font-mono);font-size:17px;font-style:normal;font-weight:700;line-height:1.1;color:var(--ink)}
.note{
  margin-top:18px;padding:12px 14px;border:1px solid var(--line);border-left:3px solid var(--accent);
  background:var(--surface);color:var(--muted);font-size:11.5px;line-height:1.7;
}
.note code{padding:1px 4px;border:1px solid var(--line);background:var(--surface-2);font-family:var(--ei-font-mono);font-size:10px;color:var(--ink-2)}

/* ---------- 最近加入 ---------- */
.recent{margin-top:28px}
.recent-list{margin-top:0;border:1px solid var(--line);border-top:0;background:var(--surface)}
.recent-item{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:10px 14px;border-bottom:1px solid var(--line);color:var(--ink-2);text-decoration:none;font-size:12px}
.recent-item:last-child{border-bottom:0}
.recent-item:hover{background:var(--surface-2);color:var(--ink)}
.recent-item b{min-width:0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.recent-item span{flex:0 0 auto;font-family:var(--ei-font-mono);font-size:8px;letter-spacing:.06em;color:var(--muted);white-space:nowrap}

/* ---------- 筛选 ---------- */
.filters{display:flex;align-items:stretch;margin:0 0 12px;background:var(--surface);border:1px solid var(--line-strong)}
.filters input{
  flex:1 1 auto;min-width:0;height:42px;padding:0 14px;border:0;background:transparent;
  color:var(--ink);font-size:13px;outline:none;
}
.filters input::placeholder{color:var(--faint)}
.filters input:focus{box-shadow:inset 0 0 0 1px var(--accent)}
.filters button{
  flex:0 0 auto;height:42px;padding:0 20px;border:0;border-left:1px solid var(--line-strong);
  background:var(--ink);color:var(--bg);font-family:var(--ei-font-mono);font-size:9.5px;letter-spacing:.14em;text-transform:uppercase;
  transition:background .15s ease,color .15s ease;
}
.filters button:hover{background:var(--signal);color:var(--signal-ink)}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 18px}
.chip{
  display:inline-flex;align-items:center;gap:6px;padding:5px 9px;border:1px solid var(--line);
  background:var(--surface);color:var(--muted);font-family:var(--ei-font-mono);font-size:8.5px;line-height:1.4;letter-spacing:.05em;text-decoration:none;
  transition:background .15s ease,border-color .15s ease,color .15s ease;
}
.chip:hover{border-color:var(--ink);color:var(--ink)}
.chip.on{background:var(--signal);border-color:var(--signal);color:var(--signal-ink);font-weight:700}
.chip .n{opacity:.72}
.list-meta{display:flex;gap:14px;flex-wrap:wrap;margin:0 0 12px;color:var(--faint);font-family:var(--ei-font-mono);font-size:8px;letter-spacing:.08em}

/* ---------- 索引卡片 ---------- */
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px}
.share-card{
  display:flex;flex-direction:column;gap:8px;min-width:0;padding:15px;
  background:var(--surface);border:1px solid var(--line);
  transition:border-color .15s ease,background .15s ease;
}
.share-card:hover{border-color:var(--ink);background:var(--surface)}
.card-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
.badge{
  display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border:1px solid transparent;
  font-family:var(--ei-font-mono);font-size:8px;line-height:1.5;letter-spacing:.08em;white-space:nowrap;
}
.badge::before{content:"";width:5px;height:5px;background:currentColor;flex:0 0 auto}
.s-interested{background:var(--surface-2);border-color:var(--line);color:var(--muted)}
.s-trying{background:var(--accent-soft);border-color:var(--accent-line);color:var(--accent)}
.s-used{background:var(--ok-soft);border-color:color-mix(in srgb,var(--ok) 24%,transparent);color:var(--ok)}
.s-keep{background:var(--signal);border-color:var(--signal);color:var(--signal-ink)}
.s-archived{background:transparent;border-color:var(--line);color:var(--faint)}
.share-card h2{margin:0;font-size:14px;line-height:1.45;font-weight:700;letter-spacing:-.01em}
.share-card h2 a{color:var(--ink);text-decoration:none}
.share-card h2 a:hover{color:var(--accent);text-decoration:underline;text-underline-offset:3px}
.share-card .desc{
  margin:0;color:var(--muted);font-size:12px;line-height:1.65;
  display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;
}
.share-card .meta{margin:0;color:var(--muted);font-family:var(--ei-font-mono);font-size:8.5px;line-height:1.65;letter-spacing:.02em;word-break:break-word}
.tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:auto;padding-top:2px}
.tag{padding:2px 6px;border:1px solid var(--line);background:var(--surface-2);color:var(--muted);font-family:var(--ei-font-mono);font-size:8px;line-height:1.6;letter-spacing:.02em}
.empty{
  grid-column:1/-1;padding:34px 24px;border:1px dashed var(--line-strong);background:var(--surface);
  text-align:center;color:var(--muted);font-size:12.5px;
}
.empty strong{display:block;margin-bottom:6px;color:var(--ink);font-size:14px}
.empty p{margin:0}

/* ---------- 限期 token 页 ---------- */
.token-body{background-attachment:fixed}
.token-top{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:15px clamp(16px,4vw,32px);border-bottom:1px solid var(--line-strong);background:var(--bg);
}
.token-brand{display:flex;align-items:center;gap:10px;color:var(--muted);font-family:var(--ei-font-mono);font-size:8.5px;letter-spacing:.16em;text-transform:uppercase}
.token-brand .mark{width:30px;height:30px;flex:0 0 auto;display:grid;place-items:center;background:var(--ink);color:var(--bg);font-size:17px;line-height:1}
.token-tag{padding:3px 7px;background:var(--signal);color:var(--signal-ink);font-family:var(--ei-font-mono);font-size:7.5px;letter-spacing:.12em;white-space:nowrap}
.token-main{max-width:780px;margin:0 auto;padding:clamp(30px,6vw,64px) clamp(16px,4vw,32px) 72px}
.token-main .kicker{margin-bottom:14px}
.token-main h1{margin:0 0 8px;font-size:clamp(24px,4vw,34px);line-height:1.2;font-weight:700;letter-spacing:-.025em;word-break:break-word}
.token-main .meta{margin:0 0 22px;color:var(--muted);font-family:var(--ei-font-mono);font-size:9px;line-height:1.7;letter-spacing:.03em;word-break:break-word}
.token-main .badge{margin-left:8px;vertical-align:1px}
.token-main pre{
  margin:0;padding:18px;border:1px solid var(--line);background:var(--surface);
  color:var(--ink);font-family:var(--ei-font-mono);font-size:12px;line-height:1.8;
  white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;
}
.token-main img{display:block;max-width:100%;height:auto;margin:0 auto;border:1px solid var(--line);background:var(--surface)}
.token-foot{margin:28px 0 0;color:var(--faint);font-family:var(--ei-font-mono);font-size:8px;line-height:1.8;letter-spacing:.06em}

/* ---------- 移动端 ---------- */
@media (max-width:900px){
  .layout{display:block}
  .sidebar{display:none}
  .share-mobile-nav{
    display:flex;gap:2px;overflow-x:auto;padding:4px 8px;
    background:var(--surface);border-bottom:1px solid var(--line-strong);scrollbar-width:none;
  }
  .share-mobile-nav::-webkit-scrollbar{display:none}
  .share-mobile-nav a{
    display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;min-height:34px;padding:0 10px;
    color:var(--muted);font-family:var(--ei-font-mono);font-size:8.5px;letter-spacing:.06em;text-decoration:none;white-space:nowrap;
  }
  .share-mobile-nav a[aria-current="page"]{background:var(--signal);color:var(--signal-ink);font-weight:700}
  .share-mobile-nav a .ico{width:14px;height:14px}
  .topbar{padding:8px 12px;gap:8px}
  .page-heading{display:none}
  .mobile-brand{display:flex}
  .top-btn{height:32px;padding:0 10px;font-size:8.5px}
  .content{padding:18px 14px 40px}
  .share-hero{padding:2px 0 18px;margin-bottom:16px}
  .share-hero h1{font-size:clamp(28px,8vw,38px);max-width:none}
  .share-hero .lede{font-size:13px}
  .hub-grid{grid-template-columns:1fr}
  .hub-card{min-height:0;padding:18px}
  .hub-card .num{font-size:42px}
  .stat-line span{flex:1 1 33.333%}
  .grid{grid-template-columns:repeat(auto-fill,minmax(260px,1fr))}
  .recent-item{align-items:flex-start;flex-direction:column;gap:2px}
  .recent-item span{white-space:normal}
  .share-foot{padding:12px 14px}
}
@media (max-width:560px){
  .grid{grid-template-columns:1fr}
  .stat-line span{flex:1 1 50%}
  .filters button{padding:0 14px}
  .share-hero .lede{font-size:12.5px}
  .hub-card p{font-size:11.5px}
  .token-main{padding-top:32px}
}
`;

const ICON_PATHS = {
  hub: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  github: '<path d="M9 19c-4 1.5-4-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><path d="m6.3 6.3 2.8 2.8M14.9 14.9l2.8 2.8M17.7 6.3l-2.8 2.8M9.1 14.9l-2.8 2.8"/>',
  'arrow-left': '<path d="M19 12H5"/><path d="m11 6-6 6 6 6"/>',
  'arrow-right': '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
  overview: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  library: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  terminal: '<path d="m5 7 5 5-5 5"/><path d="M13 17h6"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h6v18H6a2 2 0 0 1-2-2z"/><path d="M20 5a2 2 0 0 0-2-2h-6v18h6a2 2 0 0 0 2-2z"/>',
  file: '<path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
};

function icon(name) {
  const paths = ICON_PATHS[name] || ICON_PATHS.file;
  return '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
}

function totalCount(counts) {
  return Object.values(counts).reduce((sum, value) => sum + (Number(value) || 0), 0);
}

function statusSummary(counts) {
  const bits = Object.entries(STATUS)
    .filter(([key]) => Number(counts[key]) > 0)
    .map(([key, meta]) => `${esc(meta[0])} ${Number(counts[key])}`);
  return bits.length ? bits.join(' · ') : '暂无条目';
}

function categoryLabel(category) {
  if (category === 'github') return 'GITHUB';
  if (category === 'skill') return 'SKILL';
  if (category === 'local') return 'LOCAL';
  if (category === 'cloud') return 'CLOUD';
  return esc(String(category || 'ITEM').toUpperCase());
}

function navLink(key, href, label, iconName, active, count) {
  const on = key === active ? ' aria-current="page"' : '';
  const badge = count == null ? '' : `<em>${esc(String(count))}</em>`;
  return `<a href="${href}"${on}>${icon(iconName)}<span>${label}</span>${badge}</a>`;
}

function tokenShell(title, inner, kicker = 'SHARED FILE') {
  return `<!doctype html><html lang="zh-CN" data-entry-ui="share"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="theme-color" content="#F4F1E8">
${THEME_BOOT}
<title>${esc(title)} · Entry Infinity</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/entry-ui.css?v=${UI_VERSION}">
<link rel="stylesheet" href="/ei-type.css">
<style>${SHARE_CSS}</style></head><body class="token-body">
<header class="token-top"><span class="token-brand"><span class="mark">∞</span><span>ENTRY INFINITY · SHARE</span></span><span class="token-tag">READ-ONLY</span></header>
<main class="token-main">
<p class="kicker">${esc(kicker)}</p>
${inner}
<p class="token-foot">这是一条限期只读分享；到期或被撤回后链接立即失效。元数据为写入时快照。</p>
</main></body></html>`;
}

function page(title, inner, status = 200, kicker = 'SHARED FILE') {
  return { status, body: tokenShell(title, inner, kicker) };
}

function notFound() {
  return page('链接无效', '<h1>链接无效或已过期</h1><p class="meta">分享内容可能已到期、被撤回，或链接不完整。</p>', 404, 'SHARE LINK');
}

function gone(reason) {
  return page('链接已失效', `<h1>链接已失效</h1><p class="meta">${esc(reason)}</p>`, 410, 'SHARE LINK');
}

function hubShell(title, inner, active = '', sub = 'GITHUB / SKILL INDEX') {
  const hostLinks = [
    ['/', '总览', 'overview'],
    ['/pdlm/', '文档库', 'library'],
    ['/dsh', 'DSH', 'terminal'],
    ['/calibre/', '书库', 'book'],
  ].map(([href, label, iconName]) => `<a href="${href}">${icon(iconName)}<span>${label}</span></a>`).join('');

  const shareLinks = [
    navLink('hub', '/share/', 'Share Hub', 'hub', active),
    navLink('gs', '/share/gs', 'GitHub Share', 'github', active),
    navLink('skills', '/share/skills', 'Skill Share', 'spark', active),
  ].join('');

  const mobileLinks = [
    navLink('hub', '/share/', 'Hub', 'hub', active),
    navLink('gs', '/share/gs', 'GitHub', 'github', active),
    navLink('skills', '/share/skills', 'Skill', 'spark', active),
    `<a href="/">${icon('arrow-left')}<span>主站</span></a>`,
  ].join('');

  return `<!doctype html><html lang="zh-CN" data-entry-ui="share"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="theme-color" content="#F4F1E8">
${THEME_BOOT}
<title>${esc(title)} · Entry Infinity</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/entry-ui.css?v=${UI_VERSION}">
<link rel="stylesheet" href="/ei-type.css">
<style>${SHARE_CSS}</style></head><body class="share-body">
<div class="layout">
  <aside class="sidebar">
    <a class="brand" href="/share/"><span class="mark" aria-hidden="true">∞</span><span class="brand-copy"><b>Entry Infinity</b><small>SHARE INDEX</small></span></a>
    <a class="side-cta" href="/">${icon('arrow-left')}<span>回到主站</span></a>
    <nav class="nav" aria-label="分享索引"><div class="nav-label">分享索引</div>${shareLinks}</nav>
    <nav class="nav" aria-label="主站"><div class="nav-label">主站</div>${hostLinks}</nav>
    <div class="side-foot"><span class="side-badge">READ-ONLY</span><p>GitHub 与 Agent Skill 的长期索引。<br>与主站共用登录，不存放原始文件。</p></div>
  </aside>
  <div class="main">
    <header class="topbar">
      <a class="mobile-brand" href="/share/" aria-label="Share 索引"><span class="mark" aria-hidden="true">∞</span><span><b>Entry Infinity</b><small>SHARE INDEX</small></span></a>
      <div class="page-heading"><h1>${esc(title)}</h1><span class="sub">${esc(sub)}</span></div>
      <span class="spacer"></span>
      <a class="top-btn" href="/">${icon('arrow-left')}<span>主站</span></a>
    </header>
    <nav class="share-mobile-nav" aria-label="分享导航">${mobileLinks}</nav>
    <div class="content">${inner}</div>
    <footer class="share-foot"><span>ENTRY INFINITY / SHARE · PRIVATE READ-ONLY INDEX</span><span>与主站共用登录 · 元数据为写入时快照</span></footer>
  </div>
</div>
</body></html>`;
}

function countByStatus(category) {
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM share_items WHERE category=? GROUP BY status').all(category);
  const counts = {};
  for (const row of rows) counts[row.status] = Number(row.n) || 0;
  return counts;
}

function itemCard(row) {
  const meta = safeJson(row.meta, {});
  const tags = safeJson(row.tags, []);
  const status = STATUS[row.status] || STATUS.interested;
  const stars = Number(meta.stars) > 0 ? `★ ${Number(meta.stars).toLocaleString('en-US')}` : '';
  const bits = [meta.repo, meta.version, stars, meta.language, meta.license].filter(Boolean);
  return `<article class="share-card">
    <div class="card-top"><span class="badge ${status[1]}">${esc(status[0])}</span><span class="cat">${categoryLabel(row.category)}</span></div>
    <h2><a href="${esc(row.url)}" target="_blank" rel="noopener noreferrer">${esc(row.title)}</a></h2>
    <p class="desc">${esc(row.description)}</p>
    ${bits.length ? `<p class="meta">${esc(bits.join(' · '))}</p>` : ''}
    ${tags.length ? `<div class="tags">${tags.map(tag => `<span class="tag">${esc(tag)}</span>`).join('')}</div>` : ''}
  </article>`;
}

async function sessionOk(req) {
  const cookie = req.headers.cookie;
  if (!cookie) return false;
  return new Promise((resolve) => {
    const request = http.request({
      host: '127.0.0.1', port: 8090, path: '/api/session', method: 'GET',
      headers: { cookie },
    }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        try {
          const data = JSON.parse(body);
          resolve(response.statusCode === 200 && data.authenticated === true);
        } catch {
          resolve(false);
        }
      });
    });
    request.setTimeout(2500, () => { request.destroy(); resolve(false); });
    request.on('error', () => resolve(false));
    request.end();
  });
}

async function pageAllowed(req, res) {
  if (HUB_PUBLIC) return true;
  if (await sessionOk(req)) return true;
  const next = encodeURIComponent(req.url || '/share/');
  res.writeHead(302, hubHeaders({ Location: '/login?next=' + next, 'Content-Type': 'text/plain; charset=utf-8' }));
  res.end('需要登录');
  return false;
}

async function handleHub(req, res) {
  if (!(await pageAllowed(req, res))) return;
  const github = countByStatus('github');
  const skill = countByStatus('skill');
  const totalGithub = totalCount(github);
  const totalSkill = totalCount(skill);
  const recent = db.prepare('SELECT * FROM share_items ORDER BY pinned DESC, updated DESC LIMIT 8').all();
  const inner = `<section class="share-hero">
    <p class="kicker">SHARE / PRIVATE INDEX</p>
    <h1>用过的东西，<br>留在一个地方。</h1>
    <p class="lede">GitHub 项目与 Agent Skill 的长期索引。状态有五种：感兴趣、试用中、用过、必存、归档。GitHub 负责发现，这里负责记住你为什么留下它。</p>
  </section>
  <div class="hub-grid">
    <a class="hub-card" href="/share/gs"><span class="hub-top"><span class="cat">GITHUB SHARE</span><span class="cat">OPEN SOURCE</span></span><strong class="num">${totalGithub}</strong><h2>GitHub 项目</h2><p>服务器上真正用到或借鉴过的开源项目，带版本、语言、许可证和用途说明。</p><span class="hub-counts">${statusSummary(github)}</span><span class="go">打开索引 ${icon('arrow-right')}</span></a>
    <a class="hub-card" href="/share/skills"><span class="hub-top"><span class="cat">SKILL SHARE</span><span class="cat">AGENT SKILLS</span></span><strong class="num">${totalSkill}</strong><h2>Agent Skill</h2><p>从 GitHub 收集的 Agent Skill：SKILL.md、安装方式、适用平台和使用状态。</p><span class="hub-counts">${statusSummary(skill)}</span><span class="go">打开索引 ${icon('arrow-right')}</span></a>
  </div>
  <div class="stat-line"><span><b>GitHub</b><em>${totalGithub}</em></span><span><b>Skill</b><em>${totalSkill}</em></span><span><b>合计</b><em>${totalGithub + totalSkill}</em></span></div>
  <div class="note">限期文件分享仍然走 <code>/share/&lt;token&gt;</code>，到期或被撤回即失效；这个 Hub 只放长期索引，不放原始文件。</div>
  ${recent.length ? `<section class="recent"><div class="section-head"><h2>最近加入</h2><span class="more">LATEST ${recent.length}</span></div><div class="recent-list">${recent.map(row => `<a class="recent-item" href="${esc(row.url)}" target="_blank" rel="noopener noreferrer"><b>${esc(row.title)}</b><span>${esc((STATUS[row.status] || STATUS.interested)[0])} · ${categoryLabel(row.category)}</span></a>`).join('')}</div></section>` : ''}`;
  const body = hubShell('Share', inner, 'hub', 'GITHUB / SKILL INDEX');
  res.writeHead(200, hubHeaders());
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function handleList(req, res, url, category) {
  if (!(await pageAllowed(req, res))) return;
  const q = String(url.searchParams.get('q') || '').trim().slice(0, 80);
  const status = STATUS[url.searchParams.get('status')] ? url.searchParams.get('status') : '';
  const counts = countByStatus(category);
  const total = totalCount(counts);

  let sql = 'SELECT * FROM share_items WHERE category=?';
  const params = [category];
  if (status) { sql += ' AND status=?'; params.push(status); }
  if (q) {
    sql += ' AND (title LIKE ? OR description LIKE ? OR tags LIKE ? OR meta LIKE ?)';
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  sql += ' ORDER BY pinned DESC, updated DESC, title ASC LIMIT 200';
  const rows = db.prepare(sql).all(...params);

  const isSkill = category === 'skill';
  const title = isSkill ? 'Skill Share' : 'GitHub Share';
  const subtitle = isSkill
    ? '从 GitHub 收集的 Agent Skill；先存链接和 SKILL.md，再决定要不要装。'
    : '服务器上真正用到或借鉴过的开源项目；按状态筛选，不用再翻聊天记录找链接。';

  const qs = (nextStatus) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (nextStatus) search.set('status', nextStatus);
    const suffix = search.toString();
    return `/share/${isSkill ? 'skills' : 'gs'}${suffix ? '?' + suffix : ''}`;
  };

  const chips = [
    `<a class="chip ${status ? '' : 'on'}" href="${esc(qs(''))}">全部 <span class="n">${total}</span></a>`,
    ...Object.entries(STATUS).filter(([key]) => counts[key]).map(([key, meta]) =>
      `<a class="chip ${status === key ? 'on' : ''}" href="${esc(qs(key))}">${esc(meta[0])} <span class="n">${counts[key]}</span></a>`),
  ].join('');

  const cards = rows.length ? rows.map(itemCard).join('') : `<div class="empty"><strong>${isSkill ? '还没开始收技能' : '没有匹配的项目'}</strong><p>${isSkill ? '等第一批 Skill 进来，这里会按平台、状态和标签列出来。' : '换个关键词或清掉状态筛选再试。'}</p></div>`;

  const metaBits = [`共 ${total} 条`, `显示 ${rows.length} 条`];
  if (q) metaBits.push(`搜索 “${esc(q)}”`);
  if (status) metaBits.push(`状态 ${esc(STATUS[status][0])}`);

  const inner = `<section class="share-hero">
    <p class="kicker">${isSkill ? 'SHARE / AGENT SKILLS' : 'SHARE / GITHUB'}</p>
    <h1>${title}</h1>
    <p class="lede">${subtitle}</p>
  </section>
  <form class="filters" method="get" action="/share/${isSkill ? 'skills' : 'gs'}">
    <label class="sr-only" for="q">搜索索引</label>
    <input id="q" type="search" name="q" value="${esc(q)}" placeholder="搜标题、描述、标签" autocomplete="off">
    ${status ? `<input type="hidden" name="status" value="${esc(status)}">` : ''}
    <button type="submit">搜索</button>
  </form>
  <div class="chips">${chips}</div>
  <p class="list-meta">${metaBits.map(bit => `<span>${bit}</span>`).join('')}</p>
  <div class="grid">${cards}</div>`;

  const body = hubShell(title, inner, isSkill ? 'skills' : 'gs', isSkill ? 'AGENT SKILLS INDEX' : 'OPEN SOURCE INDEX');
  res.writeHead(200, hubHeaders());
  res.end(req.method === 'HEAD' ? undefined : body);
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function isLocal(req) {
  const address = req.socket.remoteAddress || '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function readBody(req, limit = 96 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      body += chunk;
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function normalizeItem(input) {
  const id = String(input.id || '').trim();
  const title = String(input.title || '').trim().slice(0, 200);
  const url = String(input.url || '').trim().slice(0, 2000);
  const category = String(input.category || '').trim();
  const status = STATUS[input.status] ? input.status : 'interested';
  if (!title || !url) throw new Error('title 和 url 必填');
  if (!['github', 'skill', 'local', 'cloud'].includes(category)) throw new Error('category 不合法');
  if (!/^https?:\/\/|^\//.test(url)) throw new Error('url 只接受 http(s) 或站内路径');
  return {
    id,
    title,
    url,
    category,
    description: String(input.description || '').trim().slice(0, 1200),
    tags: Array.isArray(input.tags) ? input.tags.map(String).slice(0, 12) : [],
    status,
    meta: input.meta && typeof input.meta === 'object' ? input.meta : {},
    note: String(input.note || '').trim().slice(0, 2000),
    pinned: Number(input.pinned) || 0,
  };
}

async function handleApi(req, res, url) {
  if (!isLocal(req)) { json(res, 403, { ok: false, error: '仅本机可访问' }); return; }

  if (url.pathname === '/api/share/items' && req.method === 'GET') {
    const category = String(url.searchParams.get('category') || '').trim();
    const status = STATUS[url.searchParams.get('status')] ? url.searchParams.get('status') : '';
    let sql = 'SELECT * FROM share_items WHERE 1=1';
    const params = [];
    if (category) { sql += ' AND category=?'; params.push(category); }
    if (status) { sql += ' AND status=?'; params.push(status); }
    sql += ' ORDER BY pinned DESC, updated DESC, title ASC LIMIT 200';
    const rows = db.prepare(sql).all(...params).map(row => ({
      ...row, tags: safeJson(row.tags, []), meta: safeJson(row.meta, {}),
    }));
    json(res, 200, { ok: true, items: rows }); return;
  }

  if (url.pathname === '/api/share/items' && req.method === 'POST') {
    let input;
    try { input = normalizeItem(JSON.parse(await readBody(req))); }
    catch (error) { json(res, 400, { ok: false, error: error.message }); return; }
    const id = String(input.id || '').trim() || `${input.category}-${crypto.randomUUID()}`;
    if (!/^[A-Za-z0-9._-]{1,120}$/.test(id)) { json(res, 400, { ok: false, error: 'id 只允许字母、数字、点、下划线和短横线' }); return; }
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT OR IGNORE INTO share_items
        (id, category, title, url, description, tags, status, meta, note, pinned, created, updated)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, input.category, input.title, input.url, input.description, JSON.stringify(input.tags),
      input.status, JSON.stringify(input.meta), input.note, input.pinned, now, now);
    if (!Number(result.changes)) { json(res, 409, { ok: false, error: 'id 已存在' }); return; }
    const row = db.prepare('SELECT * FROM share_items WHERE id=?').get(id);
    json(res, 201, { ok: true, item: { ...row, tags: safeJson(row.tags, []), meta: safeJson(row.meta, {}) } }); return;
  }

  const match = /^\/api\/share\/items\/([A-Za-z0-9._-]{1,120})$/.exec(url.pathname);
  if (match && req.method === 'PATCH') {
    const id = match[1];
    const row = db.prepare('SELECT * FROM share_items WHERE id=?').get(id);
    if (!row) { json(res, 404, { ok: false, error: '不存在' }); return; }
    let input;
    try { input = JSON.parse(await readBody(req)); } catch (error) { json(res, 400, { ok: false, error: 'JSON 不合法' }); return; }
    const next = {
      title: String(input.title ?? row.title).trim().slice(0, 200),
      url: String(input.url ?? row.url).trim().slice(0, 2000),
      description: String(input.description ?? row.description).trim().slice(0, 1200),
      tags: Array.isArray(input.tags) ? input.tags.map(String).slice(0, 12) : safeJson(row.tags, []),
      status: STATUS[input.status] ? input.status : row.status,
      meta: input.meta && typeof input.meta === 'object' ? input.meta : safeJson(row.meta, {}),
      note: String(input.note ?? row.note).trim().slice(0, 2000),
      pinned: Number(input.pinned ?? row.pinned) || 0,
    };
    if (!next.title || !next.url) { json(res, 400, { ok: false, error: 'title 和 url 必填' }); return; }
    db.prepare(`UPDATE share_items SET title=?, url=?, description=?, tags=?, status=?, meta=?, note=?, pinned=?, updated=? WHERE id=?`)
      .run(next.title, next.url, next.description, JSON.stringify(next.tags), next.status,
        JSON.stringify(next.meta), next.note, next.pinned, new Date().toISOString(), id);
    const updated = db.prepare('SELECT * FROM share_items WHERE id=?').get(id);
    json(res, 200, { ok: true, item: { ...updated, tags: safeJson(updated.tags, []), meta: safeJson(updated.meta, {}) } }); return;
  }

  json(res, 404, { ok: false, error: '不支持的操作' });
}

// 主站页内视图（#/share）用的只读 JSON：只返回展示字段，不含 note 等草稿内容。
async function handleWebItems(req, res, url) {
  if (!(await pageAllowed(req, res))) return;
  const category = String(url.searchParams.get('category') || '').trim();
  const status = STATUS[url.searchParams.get('status')] ? url.searchParams.get('status') : '';
  let sql = 'SELECT id, category, title, url, description, tags, status, meta, pinned, updated FROM share_items WHERE 1=1';
  const params = [];
  if (category) { sql += ' AND category=?'; params.push(category); }
  if (status) { sql += ' AND status=?'; params.push(status); }
  sql += ' ORDER BY pinned DESC, updated DESC, title ASC LIMIT 200';
  const items = db.prepare(sql).all(...params).map(row => ({
    id: row.id,
    category: row.category,
    title: row.title,
    url: row.url,
    description: row.description,
    tags: safeJson(row.tags, []),
    status: row.status,
    meta: safeJson(row.meta, {}),
    pinned: Number(row.pinned) || 0,
    updated: row.updated,
  }));
  json(res, 200, { ok: true, items });
}

// 对外仓库面：本地推上来的 showcase.json，只读展示，走与 items 相同的登录校验。
async function handleWebShowcase(req, res) {
  if (!(await pageAllowed(req, res))) return;
  const file = process.env.EI_SHOWCASE_FILE || path.resolve(DIR, '..', 'data', 'showcase.json');
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || !data.repo) throw new Error('schema');
    json(res, 200, data);
  } catch {
    json(res, 200, { repo: null, units: [] });
  }
}

const tokenRe = /^\/share\/([A-Za-z0-9_-]{20,24})(?:\/raw)?$/;

const server = http.createServer(async (req, res) => {
  const href = req.url || '/';
  const url = new URL(href, 'http://127.0.0.1');
  const pathname = url.pathname;

  try {
    if (pathname === '/share/api/items' && req.method === 'GET') { await handleWebItems(req, res, url); return; }
    if (pathname === '/share/api/showcase' && req.method === 'GET') { await handleWebShowcase(req, res); return; }
    if (pathname.startsWith('/api/share/')) { await handleApi(req, res, url); return; }
    if (pathname === '/share' || pathname === '/share/') { await handleHub(req, res); return; }
    if (/^\/share\/gs(?:\/)?$/.test(pathname)) { await handleList(req, res, url, 'github'); return; }
    if (/^\/share\/skills(?:\/)?$/.test(pathname)) { await handleList(req, res, url, 'skill'); return; }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, typeHeaders());
      res.end();
      return;
    }
    const match = tokenRe.exec(pathname);
    if (!match) {
      const body = notFound();
      res.writeHead(body.status, typeHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
      res.end(req.method === 'HEAD' ? undefined : body.body);
      return;
    }

    const token = match[1];
    const raw = pathname.endsWith('/raw');
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    let row;
    try {
      row = db.prepare('SELECT * FROM share_links WHERE token_hash=?').get(hash);
    } catch {
      row = null;
    }
    if (!row || row.revoked) {
      const body = notFound();
      res.writeHead(body.status, typeHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
      res.end(req.method === 'HEAD' ? undefined : body.body);
      return;
    }
    if (Date.parse(row.expires_at) < Date.now()) {
      const body = gone('这条分享已经到期。');
      res.writeHead(body.status, typeHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
      res.end(req.method === 'HEAD' ? undefined : body.body);
      return;
    }
    if (Number(row.max_views) > 0 && Number(row.views) >= Number(row.max_views)) {
      const body = gone('这条分享已达到查看次数上限。');
      res.writeHead(body.status, typeHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
      res.end(req.method === 'HEAD' ? undefined : body.body);
      return;
    }

    if (raw) {
      if (row.kind !== 'image' || !fs.existsSync(row.snapshot)) {
        const body = notFound();
        res.writeHead(body.status, typeHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
        res.end(body.body);
        return;
      }
      const stat = fs.statSync(row.snapshot);
      res.writeHead(200, typeHeaders({
        'Content-Type': row.mime || 'image/png',
        'Content-Length': stat.size,
        'Cache-Control': 'private, max-age=3600',
      }));
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(row.snapshot).pipe(res);
      return;
    }

    try {
      db.prepare('UPDATE share_links SET views=views+1, last_view=? WHERE id=?').run(new Date().toISOString(), row.id);
    } catch { /* 计数失败不影响阅读 */ }

    const expires = new Date(row.expires_at);
    const created = new Date(row.created);
    const stamp = `${created.toLocaleString('zh-CN', { hour12: false })} 分享 · 有效至 ${expires.toLocaleString('zh-CN', { hour12: false })}`;
    let inner;
    if (row.kind === 'image') {
      inner = `<h1>${esc(row.file_name)}</h1><p class="meta">${esc(stamp)}</p>
        <img src="/share/${token}/raw" alt="${esc(row.file_name)}">`;
    } else {
      const text = fs.existsSync(row.snapshot) ? fs.readFileSync(row.snapshot, 'utf8') : '（内容已被清理）';
      inner = `<h1>${esc(row.file_name)}</h1><p class="meta">${esc(stamp)}<span class="badge">已脱敏</span></p>
        <pre>${esc(text)}</pre>`;
    }
    const body = page(row.file_name, inner);
    res.writeHead(body.status, typeHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
    res.end(req.method === 'HEAD' ? undefined : body.body);
  } catch (error) {
    console.error('share-api error:', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    res.end('服务错误');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('share-api listening on 127.0.0.1:' + PORT + ' site=' + SITE + ' hubPublic=' + HUB_PUBLIC);
});
