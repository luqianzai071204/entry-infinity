// Static invariants for the integrated Entry Infinity front end.
// Run from the release root: node test/static-check.mjs
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const pub = path.join(root, 'public');
const read = (p) => fs.readFileSync(path.join(pub, p), 'utf8');
const errors = [];
const warns = [];
const skips = [];
const ok = (cond, msg) => { if (!cond) errors.push(msg); };

// 仓内故意不入库的运行期大件（备案徽图、woff2 字体、pdf.js 打包产物）属于部署产物，
// 公开仓只保留引用契约与说明。缺失记为 SKIP（不判失败），存在但损坏仍记 FAIL。
// 部署前自检请设 EI_STRICT_ASSETS=1，把 SKIP 升级为 FAIL。
const strictAssets = process.env.EI_STRICT_ASSETS === '1';
const needAsset = (exists, msg) => {
  if (exists) return true;
  (strictAssets ? errors : skips).push(msg + '（部署产物，未入库）');
  return false;
};

const indexHtml = read('index.html');
const serverSrc = fs.readFileSync(path.join(root, 'server', 'server.mjs'), 'utf8');
const httpSrc = fs.readFileSync(path.join(root, 'server', 'http.mjs'), 'utf8');
const authSrc = fs.readFileSync(path.join(root, 'server', 'auth.mjs'), 'utf8');
const factsSrc = fs.readFileSync(path.join(root, 'server', 'hostfacts.mjs'), 'utf8');
const backendSrc = [serverSrc, httpSrc, authSrc, factsSrc].join('\n');
const librarySrc = fs.readFileSync(path.join(root, 'server', 'library.mjs'), 'utf8');
const templates = ['index.html', 'login.html', 'operations.html', 'services.html'];

// 1. ICP footer: exactly one beian link per template with the approved markup.
const icpAnchor = '<a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">\u664bICP\u59072026018042\u53f7</a>';
for (const file of templates) {
  const html = read(file);
  const count = html.split('beian.miit.gov.cn').length - 1;
  ok(count === 1, file + ': expected exactly 1 beian link, found ' + count);
  ok(html.includes(icpAnchor), file + ': ICP anchor markup drift (href/target/rel/wording)');
}
ok(indexHtml.indexOf('entry-font-credit entry-icp') >= 0, 'ICP footer lost its entry-font-credit styling hook');

// 1b. 公安备案 footer: same approved markup in all four templates, badge served without auth.
const gonganAnchor = '<a href="https://beian.mps.gov.cn/#/query/webSearch?code=14042902000023" rel="noreferrer" target="_blank">\u664b\u516c\u7f51\u5b89\u590714042902000023\u53f7</a>';
for (const file of templates) {
  const html = read(file);
  ok(html.split(gonganAnchor).length - 1 === 1, file + ': expected exactly 1 gongan anchor');
  ok(html.split('src="/beian-gongan.png"').length - 1 === 1, file + ': gongan badge image missing');
  ok(html.indexOf('entry-font-credit entry-gongan') >= 0, file + ': gongan row lost its styling hook');
}
ok(indexHtml.indexOf('entry-font-credit entry-gongan') >= 0, 'gongan footer lost its entry-font-credit styling hook');
const badgePath = path.join(pub, 'beian-gongan.png');
if (needAsset(fs.existsSync(badgePath), 'public/beian-gongan.png 缺失')) {
  const badge = fs.readFileSync(badgePath);
  ok(badge.length > 800 && badge[1] === 0x50 && badge[2] === 0x4e && badge[3] === 0x47, 'beian-gongan.png is not a usable PNG');
}
ok(serverSrc.includes("pathname === '/beian-gongan.png'"), 'server.mjs does not publish the 公安备案 badge');
ok(fs.readFileSync(path.join(pub, 'entry-ui.css'), 'utf8').includes('.entry-gongan'), 'entry-ui.css lost the .entry-gongan rule');

// 2. Retired prototype files are gone and unreferenced.
const retired = ['base-ui.js', 'base-ui.css', 'integration.js', 'personal-space.js', 'personal-space.css', 'workspace.js', 'workspace.css', 'style.css', 'light.css', 'initial-theme.css', 'mobile-fixes.css'];
for (const file of retired) ok(!fs.existsSync(path.join(pub, file)), 'retired asset still present: ' + file);
const sources = fs.readdirSync(pub).filter((f) => f.endsWith('.js') || f.endsWith('.css') || f.endsWith('.html'));
const combined = sources.map((f) => '\n/* ' + f + ' */\n' + read(f)).join('');
for (const file of retired) ok(!combined.includes(file + '\''), 'retired asset still referenced: ' + file);

// 3. One navigation model, one page registry.
const navOwners = fs.readdirSync(pub).filter((f) => f.endsWith('.js')).filter((f) => read(f).includes('EI.NAV ='));
ok(navOwners.length === 1 && navOwners[0] === 'nav-model.js', 'navigation model must live only in nav-model.js, found: ' + navOwners.join(','));
ok(!indexHtml.includes('data-page="'), 'index.html still hardcodes navigation items');

// 4. No prototype fake features or inline code (CSP blocks inline script).
for (const marker of ['sendChat', 'uploadFile', 'newProject', 'createAgent', 'terminalLog', 'id="messages"']) {
  ok(!combined.includes(marker), 'prototype fake feature survived: ' + marker);
}
ok(!indexHtml.includes('<script>'), 'inline script in index.html');
for (const attr of [' onclick=', ' onload=', ' onerror=']) ok(!indexHtml.includes(attr), 'inline event handler in index.html: ' + attr);

// 5. Every asset referenced by index.html is actually served.
const refs = [];
for (const line of indexHtml.split('\n')) {
  for (const key of ['src="/', 'href="/']) {
    let from = 0;
    for (;;) {
      const at = line.indexOf(key, from);
      if (at < 0) break;
      const start = at + key.length;
      const end = line.indexOf('"', start);
      if (end > start) refs.push(line.slice(start, end));
      from = end + 1;
    }
  }
}
const served = new Set();
for (const line of serverSrc.split('\n')) {
  const trimmed = line.trim();
  if (trimmed.startsWith("['/")) {
    const end = trimmed.indexOf("'", 3);
    if (end > 3) served.add(trimmed.slice(2, end));
  }
}
for (const ref of refs) {
  const name = ref.split('?')[0];
  if (name.startsWith('#')) continue;
  if (name === 'dsh' || name === 'memos' || name === 'search' || name === 'operations' || name === 'login') continue;
  ok(served.has('/' + name) || serverSrc.includes('/' + name), 'index.html references an unserved asset: ' + name);
}
for (const name of ['favicon.svg', 'entry-ui.css', 'entry-ui.js', 'harmonyos-sans-license.txt']) {
  ok(serverSrc.includes('/' + name), 'server.mjs lost the route for ' + name);
}

// 6. Security headers required by the reader.
ok(backendSrc.includes("frame-src 'self'"), 'CSP must allow frame-src self for the book iframe');
ok(backendSrc.includes("worker-src 'self'"), 'CSP must allow worker-src self for the pdf.js worker');
ok(!backendSrc.includes("default-src *"), 'CSP must not be wildcarded');

// 7. Vendored pdf.js is present and whitelisted.
const pdfjs = path.join(pub, 'vendor', 'pdfjs');
for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  const full = path.join(pdfjs, file);
  if (needAsset(fs.existsSync(full), 'missing vendored pdf.js file: ' + file)) {
    ok(fs.statSync(full).size > 100000, 'suspiciously small vendored pdf.js file: ' + file);
  }
}
ok(serverSrc.includes('/vendor/pdfjs/'), 'server.mjs lost the /vendor/pdfjs/ route');

// 8. Reader persistence plumbing.
ok(librarySrc.includes('CREATE TABLE IF NOT EXISTS doc_read_state'), 'doc_read_state migration missing');
ok(librarySrc.includes("'/reading/recent'"), 'reading recent endpoint missing');
ok(librarySrc.includes("'/reading/'"), 'reading state endpoint missing');
// 文件路由必须仍提供 raw 直出：正则备选组里要有 raw，且存在 raw 处理分支（路由扩容会追加 share 等）
ok(librarySrc.includes('|raw|'), 'raw file endpoint missing from the files route alternation');
ok(librarySrc.includes("action === 'raw'"), 'raw file endpoint handler missing');
const uiSrc = read('ui.js');
ok(uiSrc.includes('EI.ACCENTS = ACCENTS'), 'ui.js must expose EI.ACCENTS for the settings page');
ok(uiSrc.includes('EI.md'), 'ui.js must expose the markdown renderer used by the reader');
ok(read('reader.js').includes('EI.reader.open'), 'reader entry point missing');
ok(read('nav-model.js').includes('EI.visibleNav'), 'nav model must expose visibleNav');
ok(librarySrc.includes('Accept-Ranges'), 'raw endpoint must advertise Range support');

// 9. CSS stays syntactically balanced and no third-party static dependencies.
for (const file of sources.filter((f) => f.endsWith('.css'))) {
  const css = read(file);
  let depth = 0;
  for (const ch of css) {
    if (ch === '{') depth += 1;
    if (ch === '}') depth -= 1;
    if (depth < 0) break;
  }
  ok(depth === 0, 'CSS brace imbalance in ' + file);
}
for (const file of templates) {
  const html = read(file);
  for (const match of html.split('https://').slice(1)) {
    ok(match.startsWith('beian.miit.gov.cn') || match.startsWith('beian.mps.gov.cn'), file + ': unexpected external dependency https://' + match.slice(0, 40));
  }
}

// 9b. Settings/reader affordances stay wired (attribute names must match the handlers).
const settingsSrc = read('settings.js');
const readerSrc = read('reader.js');
for (const attr of ['data-theme="light"', 'data-theme="dark"', 'data-density="comfortable"', 'data-motion="off"', 'data-motion="on"']) {
  ok(indexHtml.includes(attr), 'settings markup lost ' + attr);
}
ok(settingsSrc.includes('node.dataset.theme') && settingsSrc.includes('node.dataset.density'), 'settings.js no longer reads data-theme/data-density');
ok(settingsSrc.includes("dataset.motion === 'on'"), 'settings.js reduceMotion mapping drifted');
ok(uiSrc.includes('EI.ACCENTS = ACCENTS') && uiSrc.includes('accent.color') && uiSrc.includes('function mix('), 'ui.js accent palette contract drifted');
ok(readerSrc.includes('function pageFromScroll') && readerSrc.includes('function openRawText'), 'reader.js lost PDF page tracking or raw-text fallback');
ok(readerSrc.includes('function beginRestore') && readerSrc.includes('if (restoring) return'), 'reader.js lost the PDF position-restore guard');
ok(readerSrc.includes("current.kind === 'text'") && readerSrc.includes('textLabel') && readerSrc.includes('function scrollHandler'), 'reader.js lost text/Office scroll position saving');
ok(indexHtml.includes('class="row wrap" style="margin:14px 0 12px"'), 'library tab row lost wrap class (回收站 tab would be clipped on mobile)');
ok(uiSrc.includes('opts.body') && uiSrc.includes('opts.actions') && uiSrc.includes("data-action="), 'ui.js sheet lost body/actions support used by library.js');
ok(librarySrc.includes('UPDATE files SET project=NULL') && librarySrc.includes("route === '/projects'"), 'library.mjs lost project lifecycle routes');
ok(read('library.js').includes('data-edit-project') && read('library.js').includes('data-del-project'), 'library.js lost project rename/delete actions');
ok(!/placeholder="[0-9]{5,}"/.test(read('login.html')), 'login page still exposes an account id as placeholder');
const cssUi = read('entry-ui.css');
for (const font of ['harmonyos-sans-sc-regular.woff2', 'harmonyos-sans-sc-medium.woff2']) {
  const file = path.join(pub, font);
  const stat = fs.existsSync(file) ? fs.statSync(file) : null;
  if (needAsset(!!stat, 'woff2 font missing, UI would silently fall back: ' + font)) {
    ok(stat.size > 1000000, 'woff2 font missing, UI would silently fall back: ' + font);
  }
  ok(cssUi.includes('/' + font + '?v='), 'entry-ui.css no longer references the hashed woff2: ' + font);
}
ok(!cssUi.includes('.ttf?v='), 'entry-ui.css still points at the gzip TTF instead of woff2');
ok(serverSrc.includes("/harmonyos-sans-sc-regular.woff2'") && serverSrc.includes('font/woff2'), 'server.mjs font allowlist lost the woff2 assets');

// 12. Deep links, backup health (BK-04), unified reading cards, search ranking, annotations.
const assetlinksFile = path.join(pub, '.well-known', 'assetlinks.json');
ok(fs.existsSync(assetlinksFile), 'missing public/.well-known/assetlinks.json: App Links verification cannot succeed');
if (fs.existsSync(assetlinksFile)) {
  let statements = null;
  try { statements = JSON.parse(fs.readFileSync(assetlinksFile, 'utf8')); } catch { statements = null; }
  ok(Array.isArray(statements) && statements.length === 1, 'assetlinks.json must hold exactly one App Links statement');
  const target = Array.isArray(statements) ? (statements[0] || {}).target || {} : {};
  ok(target.namespace === 'android_app', 'assetlinks.json lost the android_app target');
  ok(target.package_name === 'xyz.entryinfinity.app', 'assetlinks.json package_name drifted: ' + target.package_name);
  ok(Array.isArray(target.sha256_cert_fingerprints) && target.sha256_cert_fingerprints.length === 1 && String(target.sha256_cert_fingerprints[0]).length === 95, 'assetlinks.json needs exactly one SHA-256 signing fingerprint');
}
ok(serverSrc.includes("pathname === '/.well-known/assetlinks.json'"), 'server.mjs must serve assetlinks.json explicitly');
ok(serverSrc.includes('BACKUP_HEALTH_FILE') && serverSrc.includes('readBackupHealth'), 'server.mjs lost the BK-04 backup health wiring');
ok(factsSrc.includes('backup-health/1') && factsSrc.includes('function readBackupHealth'), 'hostfacts.mjs must read the published backup-health/1 document');
ok(indexHtml.includes('id="backupCard"'), 'overview lost the backup health slot');
const uiSrc2 = read('ui.js');
ok(uiSrc2.includes('EI.renderReadingCards') && uiSrc2.includes('EI.renderBackupHealth'), 'ui.js lost the shared reading-card / backup-health renderers');
ok(read('overview.js').includes('EI.renderReadingCards') && read('overview.js').includes('renderBackup'), 'overview.js must use the shared renderers');
ok(indexHtml.includes('id="libBooksCards"') && read('library.js').includes('function renderBooks'), 'library page lost the calibre book cards');
ok(librarySrc.includes('function relevanceScore') && librarySrc.includes('scored.sort'), 'library.mjs lost deterministic search ranking');
ok(librarySrc.includes('CREATE TABLE IF NOT EXISTS doc_annotations') && librarySrc.includes("'/annotations/'"), 'library.mjs lost the annotation store or routes');
ok(indexHtml.includes('id="readerNotes"') && read('reader.js').includes('function openNotes') && read('reader.js').includes('function loadNotes'), 'reader lost the annotation panel');
ok(read('app.css').includes('.backup-slot'), 'app.css lost backup slot spacing');

// 10. Server modularity: the composition root stays thin, helpers live in modules.
for (const mod of ['http.mjs', 'auth.mjs', 'hostfacts.mjs', 'dsh-bridge.mjs']) {
  ok(serverSrc.includes("'./" + mod + "'"), 'server.mjs must import ' + mod);
}
ok(!serverSrc.includes('function probeBridge(') && !serverSrc.includes('function dshFailureView('), 'server.mjs re-grew the DSH bridge instead of using dsh-bridge.mjs');
ok(httpSrc.includes('export const MIME'), 'http.mjs must export MIME');
ok(httpSrc.includes('export function securityHeaders'), 'http.mjs must export securityHeaders');
ok(authSrc.includes('export function createAuthStore'), 'auth.mjs must export createAuthStore');
ok(authSrc.includes('function verifySession') && authSrc.includes('function sessionCookie'), 'auth.mjs lost session signing');
ok(factsSrc.includes('export function createHostFacts'), 'hostfacts.mjs must export createHostFacts');
ok(!serverSrc.includes('function readAuth(') && !serverSrc.includes('function sendJson('), 'server.mjs re-grew a helper that belongs in a module');

// 11. Size budgets that keep the shell reviewable.
// server.mjs 是组合根：900 行为提醒线（该拆了），1200 行为硬线（拒绝继续增长）。
// 2026-12-19 现状 1108 行，已登记为待拆债务（见 03.02-ceres/README.md「已知债务」）。
const SERVER_LINE_WARN = 900;
const SERVER_LINE_LIMIT = 1200;
const serverLines = serverSrc.split('\n').length;
if (serverLines > SERVER_LINE_LIMIT) errors.push('server.mjs grew past ' + SERVER_LINE_LIMIT + ' lines: ' + serverLines);
else if (serverLines > SERVER_LINE_WARN) warns.push('server.mjs 已 ' + serverLines + ' 行，超过提醒线 ' + SERVER_LINE_WARN + '，应按模块拆分');
for (const file of sources.filter((f) => f.endsWith('.js'))) {
  const bytes = fs.statSync(path.join(pub, file)).size;
  ok(bytes <= 40000, 'public script too large (split it): ' + file + ' ' + bytes + 'B');
}

// 12) 资料库运维：回收站保留策略、解析重试入口、批注跳转、备份卡明细
const libUi = read('library.js');
ok(librarySrc.includes('TRASH_DAYS') && librarySrc.includes('sweepTrash') && librarySrc.includes("route === '/trash'"), 'library.mjs lost trash retention or the purge route');
ok(libUi.includes('data-retry') && libUi.includes('data-purge-trash'), 'library.js lost retry / purge-trash entry points');
ok(uiSrc.includes('openBackupDetail') && uiSrc.includes('data-backup-detail'), 'ui.js backup card no longer opens per-source detail');
ok(readerSrc.includes('jumpToNote') && readerSrc.includes('data-note-jump'), 'reader.js annotation list lost jump-to-position');
ok(indexHtml.includes('accept=".pdf,.docx'), 'upload input lost its accept filter');
ok(readerSrc.includes('function openTools') && readerSrc.includes('function openToc') && readerSrc.includes('function runFind') && readerSrc.includes('function exportNotes'), 'reader.js lost TOC / find / export tools');
ok(indexHtml.includes('id="readerTools"'), 'reader header lost the tools entry');
for (const dead of ['harmonyos-sans-sc-regular.ttf', 'harmonyos-sans-sc-medium.ttf']) {
  ok(!fs.existsSync(path.join(pub, dead)), 'dead TTF still shipped in public/: ' + dead);
}

for (const message of skips) console.log('SKIP ' + message);
for (const message of warns) console.log('WARN ' + message);
if (errors.length) {
  for (const message of errors) console.error('FAIL ' + message);
  process.exit(1);
}
console.log('static invariants ok: ICP footer, single nav model, no prototype shells, CSP, reader plumbing, budgets (' + sources.length + ' assets, ' + skips.length + ' skip, ' + warns.length + ' warn)');
