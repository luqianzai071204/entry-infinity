# -*- coding: utf-8 -*-
"""
资产库控制台（本地面板）—— 人看的那一层
跑法：python @HOME@/02-polaris/service/panel/panel.py [端口]   默认 8899
只读：不改任何文件，不签发令牌。写操作一律走 CLI / 调度器（不可从网页绕过门禁）。
"""
import json, os, shutil, socket, sys, time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

PANEL = os.path.dirname(os.path.abspath(__file__))
SVC = os.path.dirname(PANEL)
SYS = os.path.dirname(SVC)
sys.path.insert(0, SYS)
import paths as P                                           # noqa: E402
REG = P.ATLAS_S
DOCS_S = str(P.DOCS)


def _rules():
    try:
        with open(str(P.RULES_PATH), 'r', encoding='utf-8-sig') as f:
            return json.load(f)
    except Exception:
        return {}


def LIB():
    return _rules().get('root') or os.path.expanduser('~/个人资产库')


def _json(path, default=None):
    try:
        with open(path, 'r', encoding='utf-8-sig') as f:
            return json.load(f)
    except Exception:
        return default


def _tail_jsonl(path, n=100):
    if not os.path.exists(path):
        return []
    out = []
    try:
        with open(path, 'r', encoding='utf-8-sig', errors='replace') as f:
            lines = f.readlines()
    except Exception:
        return []
    for line in lines[-n:]:
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except Exception:
            out.append({'raw': line})
    out.reverse()
    return out


def _count_jsonl(path):
    if not os.path.exists(path):
        return 0
    n = 0
    try:
        with open(path, 'r', encoding='utf-8-sig', errors='replace') as f:
            for line in f:
                if line.strip():
                    n += 1
    except Exception:
        return 0
    return n


def _sched_alive():
    key = os.path.join(SVC, 'state', 'sched.pid')
    pid = None
    if os.path.exists(key):
        try:
            pid = int(open(key, 'r', encoding='utf-8-sig').read().strip())
        except Exception:
            pid = None
    ok = False
    try:
        s = socket.create_connection(('127.0.0.1', 8898), timeout=0.6)
        s.close()
        ok = True
    except Exception:
        ok = False
    return ok, pid


def _age(iso):
    if not iso:
        return None
    try:
        t = datetime.fromisoformat(str(iso).replace('Z', '').replace('T', ' ')[:19])
        return round((datetime.now() - t).total_seconds() / 60.0, 1)
    except Exception:
        return None


def overview():
    lib = LIB()
    rules = _rules()
    fp = _json(os.path.join(REG, 'gate', 'data', 'fingerprint.json'), {}) or {}
    audit = _json(os.path.join(REG, 'gate', 'data', 'audit.json'), {}) or {}
    stamp = _json(os.path.join(REG, 'index', 'stamp.json'), {}) or {}
    status = _json(os.path.join(SVC, 'state', 'status.json'), {}) or {}
    watch = _json(os.path.join(SVC, 'state', 'watch.json'), {}) or {}
    alive, pid = _sched_alive()
    inbox = 0
    p = os.path.join(lib, '90_INBOX')
    if os.path.isdir(p):
        for _, _, fs in os.walk(p):
            inbox += len([x for x in fs if x != '.gitkeep'])
    disk = {}
    for d in ('/',):
        try:
            u = shutil.disk_usage(d)
            disk[d[0]] = {'free_gb': round(u.free / 2**30, 1), 'total_gb': round(u.total / 2**30, 1)}
        except Exception:
            pass
    sess = []
    sd = os.path.join(REG, 'sessions')
    if os.path.isdir(sd):
        for fn in os.listdir(sd):
            if fn.endswith('.md'):
                full = os.path.join(sd, fn)
                sess.append({'file': fn, 'mtime': datetime.fromtimestamp(os.path.getmtime(full)).strftime('%Y-%m-%d %H:%M')})
        sess.sort(key=lambda x: x['mtime'], reverse=True)
    appr = os.path.join(REG, 'gate', 'data', 'approvals')
    open_tok = 0
    if os.path.isdir(appr):
        for fn in os.listdir(appr):
            if fn.endswith('.json'):
                a = _json(os.path.join(appr, fn), {}) or {}
                if not a.get('used_at'):
                    open_tok += 1
    e2e = {}
    rd = os.path.join(REG, 'reports')
    if os.path.isdir(rd):
        fs = sorted([f for f in os.listdir(rd) if f.startswith('e2e-') and f.endswith('.json')], reverse=True)
        if fs:
            e = _json(os.path.join(rd, fs[0]), {}) or {}
            e2e = {'file': fs[0], 'at': e.get('at'), 'total': e.get('total'),
                   'pass': e.get('pass'), 'fail': e.get('fail'), 'sec': e.get('sec')}
    trash = _json(os.path.join(SVC, 'state', 'trash.json'), {}) or {}
    return {
        'now': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        'e2e': e2e,
        'trash': {'files': trash.get('files'), 'mb': trash.get('mb'),
                  'oldest_days': trash.get('oldest_days'), 'bogus': trash.get('bogus_mtime'),
                  'over_180_files': trash.get('over_180_files'), 'over_180_mb': trash.get('over_180_mb')},
        'gc': status.get('gc') or {},
        'mirror': status.get('mirror') or {},
        'tasks': status.get('tasks') or [],
        'lib': lib,
        'sys': SYS,
        'gate': {'mode': rules.get('mode'), 'rules_sha': fp.get('rules_sha256') or fp.get('sha'), 'rules_at': fp.get('pinned_at'),
                 'open_tokens': open_tok, 'scopes': len(rules.get('scopes') or [])},
        'sched': {'alive': alive, 'pid': pid},
        'audit': {'ts': audit.get('ts'), 'violations': audit.get('violations'),
                  'scanned': audit.get('current_count') or audit.get('scanned'),
                  'stale': bool(audit.get('stale')) or status.get('audit_stale') is True,
                  'age_min': _age(audit.get('ts'))},
        'index': {'files': _count_jsonl(os.path.join(REG, 'index', 'files.jsonl')),
                  'units': _count_jsonl(os.path.join(REG, 'index', 'units.jsonl')),
                  'summarized': stamp.get('summarized'), 'named': stamp.get('named'),
                  'stamp': stamp.get('ts') or stamp.get('at'), 'age_min': _age(stamp.get('ts') or stamp.get('at'))},
        'watch': {'at': watch.get('at'), 'need': watch.get('need'), 'age_min': _age(watch.get('at'))},
        'inbox': inbox,
        'changes_total': _count_jsonl(os.path.join(REG, 'gate', 'changes.jsonl')),
        'changes_recent': _tail_jsonl(os.path.join(REG, 'gate', 'changes.jsonl'), 5),
        'heartbeat_recent': _tail_jsonl(os.path.join(SVC, 'state', 'heartbeat.jsonl'), 3),
        'sessions': sess[:6],
        'sessions_total': len(sess),
        'disk': disk,
        'status': status,
    }


def do_search(q, limit=25):
    p = os.path.join(REG, 'index', 'files.jsonl')
    if not os.path.exists(p):
        return []
    q = (q or '').strip().lower()
    if not q:
        return []
    hits = []
    with open(p, 'r', encoding='utf-8-sig', errors='replace') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            blob = ' '.join(str(o.get(k, '')) for k in ('path', 'rel', 's', 'summary', 'tags', 'title')).lower()
            if q in blob:
                hits.append({'path': o.get('path') or o.get('rel'),
                             'summary': o.get('s') or o.get('summary') or o.get('title') or '',
                             'kind': {'A': '摘要', 'B': '目录', 'C': '仅名字'}.get(o.get('tier', ''), o.get('kind') or ''),
                             'size': o.get('size')})
                if len(hits) >= limit:
                    break
    return hits


DOCS = {
    'constitution': ('宪法 CONSTITUTION.md', os.path.join(DOCS_S, 'CONSTITUTION.md')),
    'status': ('STATUS.md（进度）', os.path.join(DOCS_S, 'STATUS.md')),
    'entry': ('入口 _入口.md', None),
    'lessons': ('教训 教训.md', os.path.join(DOCS_S, '教训.md')),
    'rules': ('RULES.md', os.path.join(DOCS_S, 'RULES.md')),
}


def read_doc(name):
    if name == 'entry':
        p = os.path.join(LIB(), '_入口.md')
    elif name in DOCS:
        p = DOCS[name][1]
    else:
        return None
    if not p or not os.path.exists(p):
        return None
    return open(p, 'r', encoding='utf-8-sig', errors='replace').read()


class H(BaseHTTPRequestHandler):
    server_version = 'AssetPanel/2.0'

    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype='application/json; charset=utf-8'):
        if isinstance(body, str):
            body = body.encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def _j(self, obj, code=200):
        self._send(code, json.dumps(obj, ensure_ascii=False, default=str))

    def do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        path = u.path
        try:
            if path in ('/', '/index.html'):
                return self._send(200, PAGE, 'text/html; charset=utf-8')
            if path == '/api/overview':
                return self._j(overview())
            if path == '/api/logs':
                name = (qs.get('name') or ['changes'])[0]
                n = int((qs.get('limit') or ['80'])[0])
                m = {
                    'changes': os.path.join(REG, 'gate', 'changes.jsonl'),
                    'sched': os.path.join(SVC, 'state', 'sched.jsonl'),
                    'watch': os.path.join(SVC, 'state', 'watch.jsonl'),
                    'heartbeat': os.path.join(SVC, 'state', 'heartbeat.jsonl'),
                    'ocr': os.path.join(SVC, 'state', 'ocr_drip.jsonl'),
                }
                if name not in m:
                    return self._j({'ok': False, 'error': '未知日志'}, 400)
                return self._j({'ok': True, 'name': name, 'rows': _tail_jsonl(m[name], n)})
            if path == '/api/search':
                return self._j({'ok': True, 'q': (qs.get('q') or [''])[0],
                                'hits': do_search((qs.get('q') or [''])[0])})
            if path == '/api/doc':
                name = (qs.get('name') or ['constitution'])[0]
                txt = read_doc(name)
                if txt is None:
                    return self._j({'ok': False, 'error': '没有这份文档'}, 404)
                return self._j({'ok': True, 'name': name, 'title': (DOCS.get(name) or ('', ''))[0], 'text': txt})
            if path == '/api/sessions':
                sd = os.path.join(REG, 'sessions')
                rows = []
                if os.path.isdir(sd):
                    for fn in os.listdir(sd):
                        if fn.endswith('.md'):
                            full = os.path.join(sd, fn)
                            rows.append({'file': fn, 'mtime': datetime.fromtimestamp(os.path.getmtime(full)).strftime('%Y-%m-%d %H:%M')})
                rows.sort(key=lambda x: x['mtime'], reverse=True)
                return self._j({'ok': True, 'rows': rows})
            if path == '/api/session':
                fn = (qs.get('file') or [''])[0]
                if not fn.endswith('.md') or '/' in fn or '\\' in fn or '..' in fn:
                    return self._j({'ok': False, 'error': '文件名不合法'}, 400)
                p = os.path.join(REG, 'sessions', fn)
                if not os.path.exists(p):
                    return self._j({'ok': False, 'error': '不存在'}, 404)
                return self._j({'ok': True, 'file': fn, 'text': open(p, 'r', encoding='utf-8-sig', errors='replace').read()})
            if path == '/favicon.ico':
                return self._send(204, b'', 'image/x-icon')
            return self._j({'ok': False, 'error': 'not found'}, 404)
        except Exception as e:
            return self._j({'ok': False, 'error': '%s: %s' % (type(e).__name__, e)}, 500)


PAGE = r"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>资产库控制台</title>
<style>
:root{--bg:#0e1116;--panel:#161b22;--line:#242c38;--fg:#d7dee8;--dim:#8892a4;--ok:#3fb950;--warn:#d29922;--bad:#f85149;--acc:#58a6ff}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
header{display:flex;align-items:center;gap:16px;padding:14px 22px;border-bottom:1px solid var(--line);position:sticky;top:0;background:rgba(14,17,22,.95);backdrop-filter:blur(6px);z-index:9}
header h1{font-size:15px;margin:0;letter-spacing:.5px}
header .sp{flex:1}
.badge{font-size:12px;padding:2px 9px;border-radius:20px;border:1px solid var(--line);color:var(--dim)}
.badge.ok{color:var(--ok);border-color:#1f4a2a}
.badge.bad{color:var(--bad);border-color:#5a1f1f}
nav{display:flex;gap:4px;padding:10px 22px;border-bottom:1px solid var(--line);flex-wrap:wrap}
nav button{background:none;border:1px solid transparent;color:var(--dim);padding:6px 13px;border-radius:6px;cursor:pointer;font-size:13px}
nav button:hover{color:var(--fg);background:#1b222c}
nav button.on{color:var(--acc);border-color:#1f3a5f;background:#132234}
main{padding:22px;max-width:1180px;margin:0 auto}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.card h3{margin:0 0 6px;font-size:12px;color:var(--dim);font-weight:500;letter-spacing:.6px}
.card .v{font-size:22px;font-weight:600}
.card .s{font-size:12px;color:var(--dim);margin-top:4px}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}.dim{color:var(--dim)}
table{width:100%;border-collapse:collapse;font-size:13px;table-layout:fixed}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top;word-break:break-word;overflow-wrap:anywhere}
th{color:var(--dim);font-weight:500;font-size:12px}
tr:hover td{background:#131922}
code,pre{font-family:"Cascadia Mono",Consolas,monospace}
code{background:#1b222c;padding:1px 6px;border-radius:4px;font-size:12.5px;word-break:break-all}
pre{background:#0b0f14;border:1px solid var(--line);border-radius:8px;padding:12px;overflow:auto;font-size:12.5px;line-height:1.65}
.cmd{display:flex;align-items:center;gap:10px;justify-content:space-between;background:#0b0f14;border:1px solid var(--line);border-radius:8px;padding:8px 12px;margin:6px 0}
.cmd code{background:none;padding:0}
button.cp{background:#1b222c;border:1px solid var(--line);color:var(--dim);border-radius:6px;padding:3px 9px;cursor:pointer;font-size:12px;white-space:nowrap}
button.cp:hover{color:var(--acc);border-color:#1f3a5f}
h2{font-size:16px;margin:26px 0 10px;padding-bottom:6px;border-bottom:1px solid var(--line)}
h2:first-child{margin-top:0}
h3.sec{font-size:13px;color:var(--acc);margin:20px 0 6px;letter-spacing:.5px}
ul{margin:6px 0 6px 20px;padding:0}li{margin:3px 0}
.sel{background:var(--panel);border:1px solid var(--line);color:var(--fg);border-radius:6px;padding:6px 10px}
input[type=text]{background:#0b0f14;border:1px solid var(--line);color:var(--fg);border-radius:6px;padding:8px 12px;width:100%;max-width:420px}
.hint{font-size:12px;color:var(--dim);margin-top:6px}
.md h1{font-size:18px}.md h2{font-size:15px;border:none}.md h3{font-size:14px;color:var(--acc)}
.md p{margin:8px 0}.md table{margin:10px 0}
.md blockquote{border-left:3px solid #2a3547;margin:10px 0;padding:4px 12px;color:var(--dim)}
.tag{font-size:11px;padding:1px 7px;border-radius:10px;background:#1b222c;color:var(--dim);margin-right:6px}
.flash{animation:f 1s}@keyframes f{from{background:#1f3a2a}to{background:transparent}}
</style></head><body>
<header>
  <h1>资产库控制台 <span class="dim" style="font-weight:400">AssetSystem</span></h1>
  <span class="sp"></span>
  <span class="badge" id="b-gate">门禁</span>
  <span class="badge" id="b-sched">调度器</span>
  <span class="badge" id="b-time">--:--</span>
</header>
<nav>
  <button class="on" data-t="ov">概览</button>
  <button data-t="fn">能做什么</button>
  <button data-t="log">日志</button>
  <button data-t="ask">查东西</button>
  <button data-t="doc">读文档</button>
  <button data-t="dec">决策链</button>
  <button data-t="tut">上手教程</button>
</nav>
<main>
  <section id="s_ov"></section>
  <section id="s_fn" hidden></section>
  <section id="s_log" hidden></section>
  <section id="s_ask" hidden></section>
  <section id="s_doc" hidden></section>
  <section id="s_dec" hidden></section>
  <section id="s_tut" hidden></section>
</main>
<script>
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function toast(t){const d=document.createElement('div');d.textContent=t;d.style.cssText='position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#1b222c;border:1px solid #2a3547;padding:8px 16px;border-radius:8px;z-index:99';document.body.appendChild(d);setTimeout(()=>d.remove(),1400)}
document.addEventListener('click',e=>{const b=e.target.closest('button.cp');if(!b)return;const t=b.parentElement.querySelector('code').textContent;navigator.clipboard.writeText(t).then(()=>toast('已复制'))});
function cmd(t){return `<div class="cmd"><code>${esc(t)}</code><button class="cp">复制</button></div>`}
function md(src){
  const lines=String(src).replace(/\r/g,'').split('\n');let out=[],i=0,inCode=false,tbuf=null;
  const inline=s=>esc(s).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<b>$1</b>');
  while(i<lines.length){let L=lines[i];
    if(L.trim().startsWith('```')){inCode=!inCode;out.push(inCode?'<pre>':'</pre>');i++;continue}
    if(inCode){out.push(esc(L));i++;continue}
    if(/^\s*\|/.test(L)&&lines[i+1]&&/^\s*\|[\s:|-]+\|/.test(lines[i+1])){
      const cell=r=>r.split('|').slice(1,-1).map(x=>inline(x.trim()));
      let head=cell(L);i+=2;let rows=[];
      while(i<lines.length&&/^\s*\|/.test(lines[i])){rows.push(cell(lines[i]));i++}
      out.push('<table><tr>'+head.map(h=>`<th>${h}</th>`).join('')+'</tr>'+rows.map(r=>'<tr>'+r.map(c=>`<td>${c}</td>`).join('')+'</tr>').join('')+'</table>');continue}
    if(/^#\s/.test(L)){out.push(`<h1>${inline(L.slice(2))}</h1>`)}
    else if(/^##\s/.test(L)){out.push(`<h2>${inline(L.slice(3))}</h2>`)}
    else if(/^###\s/.test(L)){out.push(`<h3>${inline(L.slice(4))}</h3>`)}
    else if(/^>\s?/.test(L)){out.push(`<blockquote>${inline(L.slice(1))}</blockquote>`)}
    else if(/^-{3,}$/.test(L.trim())){out.push('<hr>')}
    else if(/^\s*[-*]\s/.test(L)){out.push(`<div>· ${inline(L.replace(/^\s*[-*]\s/,''))}</div>`)}
    else if(L.trim()===''){out.push('')}
    else{out.push(`<p>${inline(L)}</p>`)}
    i++}
  return '<div class="md">'+out.join('\n')+'</div>';
}
let OV=null;
function tg(c){
  if(c.target) return c.target;
  const t=c.targets;
  if(!t) return '';
  if(Array.isArray(t)) return t.map(x=>typeof x==='string'?x:(x.target||x.path||JSON.stringify(x))).join(', ');
  return String(t);
}
async function loadOV(){
  const r=await fetch('/api/overview');const d=await r.json();OV=d;
  const okG=d.gate.mode==='enforce';
  $('#b-gate').textContent='门禁 '+ (d.gate.mode||'?');
  $('#b-gate').className='badge '+(okG?'ok':'bad');
  $('#b-sched').textContent=d.sched.alive?('调度器 在线 '+(d.sched.pid||'')):'调度器 离线';
  $('#b-sched').className='badge '+(d.sched.alive?'ok':'bad');
  $('#b-time').textContent=d.now.slice(11);
  const av=d.audit.age_min==null?'未跑':(d.audit.age_min<60?d.audit.age_min+' 分钟前':(d.audit.age_min/60).toFixed(1)+' 小时前');
  const clean=d.audit.violations===0;
  $('#s_ov').innerHTML=`
  <div class="grid">
    <div class="card"><h3>写入审计</h3><div class="v ${clean?'ok':'bad'}">${d.audit.violations==null?'—':d.audit.violations}</div>
      <div class="s">未走门写入 · ${av} · 扫 ${d.audit.scanned||'—'} 文件</div></div>
    <div class="card"><h3>文件索引</h3><div class="v">${d.index.files}</div>
      <div class="s">摘要 ${d.index.summarized==null?'—':d.index.summarized} · 仅名字 ${d.index.named==null?'—':d.index.named} · 单元 ${d.index.units}</div></div>
    <div class="card"><h3>索引自更新</h3><div class="v ${d.watch.age_min!=null&&d.watch.age_min<40?'ok':'warn'}">${d.watch.age_min==null?'未跑':d.watch.age_min+'′'}</div>
      <div class="s">上次重算 ${d.watch.need==null?'—':d.watch.need} 条 · 每 10 分钟</div></div>
    <div class="card"><h3>收件箱</h3><div class="v ${d.inbox>20?'warn':'ok'}">${d.inbox}</div>
      <div class="s">90_INBOX 待分诊，阈值 20</div></div>
    <div class="card"><h3>令牌</h3><div class="v">${d.gate.open_tokens}</div>
      <div class="s">已签发未消费 · 超 5 个要查</div></div>
    <div class="card"><h3>登记区</h3><div class="v">${d.gate.scopes}</div>
      <div class="s">规则指纹 ${esc((d.gate.rules_sha||'').slice(0,12))}…</div></div>
    <div class="card"><h3>正式验收</h3><div class="v ${d.e2e&&d.e2e.fail===0?'ok':'warn'}">${d.e2e&&d.e2e.total?((d.e2e.pass||0)+'/'+d.e2e.total):'未跑'}</div>
      <div class="s">${d.e2e&&d.e2e.at?esc(d.e2e.at.replace('T',' ').slice(5,16))+' · '+d.e2e.sec+'s':'asset.cmd e2e'}</div></div>
    <div class="card"><h3>弃置区</h3><div class="v ${(d.trash.oldest_days||0)>90?'warn':''}">${d.trash.files==null?'—':d.trash.files}</div>
      <div class="s">${d.trash.mb==null?'—':d.trash.mb+' MB'} · 最老 ${d.trash.oldest_days==null?'—':d.trash.oldest_days} 天 · 只移动不删除</div><div class="s">≥180 天 ${d.trash.over_180_files==null?'—':d.trash.over_180_files} 件 / ${d.trash.over_180_mb==null?'—':d.trash.over_180_mb} MB（只报不删）</div></div>
    <div class="card"><h3>后台任务</h3><div class="v ${(d.tasks||[]).every(t=>/成功|运行/.test(t.rc_text||''))?'ok':'warn'}">${(d.tasks||[]).filter(t=>/成功|运行/.test(t.rc_text||'')).length}/${(d.tasks||[]).length}</div>
      <div class="s">全部静默运行 · 结果见下表</div></div>
  </div>
  <h2>后台任务（静默，不弹窗）</h2>
  ${(d.tasks||[]).length?`<table><tr><th>任务</th><th>状态</th><th>最后执行</th><th>结果</th></tr>
   ${d.tasks.map(t=>`<tr><td><code>${esc(t.name)}</code></td><td>${esc(t.state)}</td><td class="dim">${esc(t.last||'—')}</td><td class="${/成功|运行/.test(t.rc_text||'')?'':'warn'}">${esc(t.rc_text||'')}</td></tr>`).join('')}</table>`
   :'<p class="dim">心跳还没写任务体检，跑一次 <code>asset.cmd heartbeat</code>。</p>'}
  <p class="hint">静默的代价是失败看不见，所以结果搬到这里。<code>已在运行（拒绝新实例）</code> 是正常态，不是错误。</p>
  <h2>两处根</h2>
  <table><tr><th>根</th><th>路径</th><th>是什么</th></tr>
   <tr><td>机制（控制面）</td><td><code>${esc(d.sys)}</code></td><td>宪法 / 门禁 / 索引 / 审计 / 调度器 / 决策链</td></tr>
   <tr><td>内容（被监督）</td><td><code>${esc(d.lib)}</code></td><td>来源 / 工作 / 产出 / 归档 / 收件箱</td></tr></table>
  <p class="hint">机制住在 C 盘、内容住在 E 盘，故障域分开：内容盘掉了，控制面和决策链还在。</p>
  <h2>最近走门记录</h2>
  ${d.changes_recent.length?`<table><tr><th>时间</th><th>事件</th><th>谁</th><th>目标</th><th>字节</th></tr>
   ${d.changes_recent.map(c=>`<tr><td class="dim">${esc(c.ts||'')}</td><td>${esc(c.event||c.decision||'')}</td><td>${esc(c.agent||'')}</td><td><code>${esc(tg(c))}</code></td><td class="dim">${esc(c.bytes||'')}</td></tr>`).join('')}</table>`
   :'<p class="dim">还没有记录。</p>'}
  <h2>最近决策链</h2>
  <table><tr><th>时间</th><th>文档</th></tr>${d.sessions.map(s=>`<tr><td class="dim">${s.mtime}</td><td>${esc(s.file)}</td></tr>`).join('')}</table>
  <p class="hint">共 ${d.sessions_total} 份。想读某一份，去「决策链」页点开。</p>
  <h2>磁盘</h2>
  <table><tr><th>盘</th><th>剩余</th><th>总容量</th></tr>
  ${Object.entries(d.disk).map(([k,v])=>`<tr><td>${k}:</td><td class="${v.free_gb<30?'warn':''}">${v.free_gb} GB</td><td class="dim">${v.total_gb} GB</td></tr>`).join('')}</table>`;
}
const FN=`
<h2>这套系统能做什么</h2>
<p>一句话：<b>任何 AI 想动文件，都得先拿令牌；任何动手，都会留下时间和操作者。</b>人通过这个面板和监督，AI 通过 CLI 和调度器干活。</p>
<h3 class="sec">四个角色，别混</h3>
<table><tr><th>角色</th><th>入口</th><th>能做什么</th></tr>
<tr><td>人（你）</td><td>本页面 <code>127.0.0.1:8899</code></td><td>看状态、看日志、查东西、读文档。只读——网页改不了任何文件。</td></tr>
<tr><td>AI Agent</td><td><code>assetcli</code> / 调度器 API</td><td>提提案 → 拿 ALLOW 令牌 → 落盘。写不了没登记的位置。</td></tr>
<tr><td>调度器</td><td><code>127.0.0.1:8898</code></td><td>唯一动手入口，串行执行，每次请求写 <code>sched.jsonl</code>。</td></tr>
<tr><td>定时任务</td><td>任务计划程序</td><td>心跳 08:30 / 周检周一 09:00 / 索引每 10 分钟 / 调度器保活每 10 分钟</td></tr></table>
<h3 class="sec">日常动作（点「复制」粘到终端）</h3>
<div class="cmd-group">
<p class="dim">开窗先看状态</p>${cmd('asset status')}
<p class="dim">体检（怀疑环境不对时）</p>${cmd('asset doctor')}
<p class="dim">周检（每周一次，FAIL 必须清零再干活）</p>${cmd('asset check')}
<p class="dim">查写入审计：谁绕过门改了东西</p>${cmd('asset audit')}
<p class="dim">确认是自己手改的 → 重立基线</p>${cmd('asset audit -Snapshot')}
</div>
<h3 class="sec">AI 干活的三步（CLI）</h3>
${cmd('python assetcli status')}
${cmd('python assetcli write --target "30_OUTPUT/31_交付/工程/说明.md" --file /tmp/说明.md --reason "写一份工程说明，属于阶段 AB 交付" --agent main-agent')}
${cmd('python assetcli log --type changes --n 20')}
<p class="hint"><code>write</code> 是 <code>propose</code> + <code>apply</code> 的一步版：仍然走门，判 DENY 就什么都不会落。</p>
<h3 class="sec">到哪儿找什么</h3>
<table><tr><th>想找</th><th>看这里</th></tr>
<tr><td>规则为什么这么定</td><td><code>@HOME@/02-polaris/docs/CONSTITUTION.md</code></td></tr>
<tr><td>现在做到哪了</td><td><code>@HOME@/02-polaris/docs/STATUS.md</code></td></tr>
<tr><td>上个窗口的决策与理由</td><td><code>@HOME@/00-canopus/00_ATLAS/sessions/</code></td></tr>
<tr><td>踩过的坑</td><td><code>@HOME@/02-polaris/docs/教训.md</code>（T1–T88）</td></tr>
<tr><td>某份文件的一句话摘要</td><td>本页「查东西」</td></tr>
</table>`;
const TUT=`
<h2>上手教程</h2>
<h3 class="sec">0　它现在在哪</h3>
<p>三层：工装（控制面）在 <code>@HOME@/02-polaris</code>，内容在 <code>@HOME@/00-canopus</code>，账在 <code>@HOME@/00-canopus/00_ATLAS</code>（随库同仓同提交）。都在本机 ext4，同一块盘，靠门禁而非物理隔离。</p>
<h3 class="sec">1　第一次用：确认它还活着</h3>
${cmd('asset status')}
<p>看到「门禁 enforce」+「调度器在线」+ 索引条数，就算活着。这三项任一不对，先别干活，去「日志」页看 <code>heartbeat</code>。</p>
<h3 class="sec">2　要写文件：先提案</h3>
${cmd('python assetcli propose --intent create --target "30_OUTPUT/32_复盘/某主题.md" --reason "复盘这份交付，属于阶段 AB 的收尾"')}
<p>返回 <code>ALLOW</code> 才继续；<code>DENY</code> 说明这个位置不许写（比如 <code>10_SOURCE</code> 只读），<code>OWNER</code> 说明要么人来做，要么换个位置。</p>
${cmd('python assetcli apply --token 20261213-xxxxxx-xxxx --target "30_OUTPUT/32_复盘/某主题.md" --file /tmp/某主题.md')}
<h3 class="sec">3　收工：写决策链</h3>
<p><code>00_ATLAS/sessions/YYYYMMDD-主题.md</code>，五段：一段话 / 时间线 / 决策与依据 / 否掉的与坑 / 留下的口子。<code>sessions</code> 是唯一免门区，但只允许新建自己那份、只追加。</p>
<h3 class="sec">4　每周一次体检</h3>
${cmd('asset check')}
<p>FAIL 非零 = 系统病了，先修再加东西。常见：某个脚本被改过（§16 机制代码指纹）、审计有未走门写入、索引停更。</p>
<h3 class="sec">5　面板起不来怎么办</h3>
${cmd('asset serve 8899')}
<p>计划任务 <code>AssetLibrary-Panel</code> 每 10 分钟保活；端口被占就先换一个，比如 <code>serve 8890</code>。</p>
<h3 class="sec">6　三条不许碰的红线</h3>
<ul><li>不许在内容根下自建 <code>service</code> 之类的工装目录（旧进程残留过一次，会误导后来人）；<code>00_ATLAS</code> 是账，只由 gate/heartbeat/工具写。</li>
<li>不许绕过门直接写文件——审计会抓，抓到就是一条 FAIL。</li>
<li>不许删，只能弃到 <code>TRASH\\日期-原因\\</code>。</li></ul>`;
async function renderLog(){
  const name=$('#logsel').value,n=$('#logn').value;
  const r=await fetch(`/api/logs?name=${name}&limit=${n}`);const d=await r.json();
  if(!d.ok){$('#logbox').innerHTML='<p class="dim">读不到。</p>';return}
  const rows=d.rows;
  if(!rows.length){$('#logbox').innerHTML='<p class="dim">还没有记录。</p>';return}
  const short=(v,m)=>{let t=typeof v==='object'?JSON.stringify(v):String(v==null?'':v);return t.length>m?t.slice(0,m)+'…':t};
  let head,body;
  if(name==='changes'){
    head=['时间','事件','谁','目标','字节','说明'];
    body=rows.map(o=>{const note=[o.intent,o.reason].filter(Boolean).join(' · ');
      const ver=(Array.isArray(o.targets)?o.targets.map(x=>x&&x.verdict).filter(Boolean).join('/'):'');
      return `<tr><td class="dim" style="white-space:nowrap">${esc(String(o.ts||'').slice(5,19).replace('T',' '))}</td>
      <td>${esc(o.event||o.decision||'')}${ver?' <span class="tag">'+esc(ver)+'</span>':''}</td>
      <td>${esc(o.agent||'')}</td><td><code>${esc(tg(o))}</code></td>
      <td class="dim">${esc(o.bytes||'')}</td><td class="dim">${esc(short(note,90))}</td></tr>`});
  }else if(name==='sched'){
    head=['时间','动作','对象','结果'];
    body=rows.map(o=>`<tr><td class="dim" style="white-space:nowrap">${esc(String(o.at||o.ts||'').slice(5,19).replace('T',' '))}</td>
      <td>${esc(o.cmd||o.action||o.op||'')}</td><td><code>${esc(short(o.target||o.q||o.path||'',60))}</code></td>
      <td>${esc(short(o.result||o.ok||o.decision||'',60))}</td></tr>`);
  }else{
    const keys=[...new Set(rows.flatMap(o=>Object.keys(o)))].slice(0,5);
    head=keys;body=rows.map(o=>`<tr>${keys.map(k=>`<td class="dim">${esc(short(o[k],80))}</td>`).join('')}</tr>`);
  }
  $('#logbox').innerHTML=`<p class="hint">共 ${rows.length} 条（最新在上）｜${name}</p>
   <table><tr>${head.map(h=>`<th>${esc(h)}</th>`).join('')}</tr>${body.join('')}</table>`;
}
async function renderSessions(){
  const r=await fetch('/api/sessions');const d=await r.json();
  $('#declist').innerHTML='<table><tr><th>时间</th><th>文档</th><th></th></tr>'+d.rows.map(s=>`<tr><td class="dim">${s.mtime}</td><td>${esc(s.file)}</td><td><button class="cp" onclick="openSess('${esc(s.file)}')">打开</button></td></tr>`).join('')+'</table>';
}
window.openSess=async f=>{const r=await fetch('/api/session?file='+encodeURIComponent(f));const d=await r.json();
  $('#decview').innerHTML=d.ok?md(d.text):'<p class="dim">读不到。</p>';$('#decview').scrollIntoView({behavior:'smooth'})};
async function renderDoc(){
  const name=$('#docsel').value;const r=await fetch('/api/doc?name='+name);const d=await r.json();
  $('#docbox').innerHTML=d.ok?md(d.text):'<p class="dim">没有这份文档。</p>';
}
async function doAsk(){
  const q=$('#q').value.trim();if(!q)return;
  const r=await fetch('/api/search?q='+encodeURIComponent(q));const d=await r.json();
  $('#askbox').innerHTML=d.hits.length?`<table><tr><th>摘要</th><th>路径</th></tr>${d.hits.map(h=>`<tr><td>${esc(h.summary)||'<span class=dim>—</span>'}</td><td><code>${esc(h.path)}</code></td></tr>`).join('')}</table>`:'<p class="dim">没搜到。换个更口语的词，或者去「读文档」看宪法/STATUS。</p>';
}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{
  document.querySelectorAll('nav button').forEach(x=>x.classList.toggle('on',x===b));
  ['s_ov','s_fn','s_log','s_ask','s_doc','s_dec','s_tut'].forEach(id=>$('#'+id).hidden=(id!=='s_'+b.dataset.t));
  window.scrollTo(0,0);
  if(b.dataset.t==='log')renderLog();if(b.dataset.t==='dec')renderSessions();if(b.dataset.t==='doc')renderDoc();
});
$('#s_fn').innerHTML=FN;$('#s_tut').innerHTML=TUT;
$('#s_log').innerHTML=`<h2>日志</h2>
<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
<select id="logsel" class="sel"><option value="changes">走门记录 changes.jsonl</option><option value="sched">调度器请求 sched.jsonl</option><option value="watch">索引自更新 watch.jsonl</option><option value="heartbeat">心跳 heartbeat.jsonl</option><option value="ocr">OCR 进度 ocr_drip.jsonl</option></select>
<select id="logn" class="sel"><option>40</option><option selected>80</option><option>200</option><option>500</option></select>
<button class="sel" onclick="renderLog()">刷新</button>
<span class="hint">每 15 秒自动刷新</span></div>
<div id="logbox" style="margin-top:12px"><p class="dim">选择一类日志。</p></div>`;
$('#logsel').onchange=renderLog;
$('#s_ask').innerHTML=`<h2>查东西</h2><p class="hint">搜的是路径、摘要和标签，不是全文。md/txt 有模型写的一句话摘要；pdf/epub/docx/代码只登记名字，按文件名搜得到。想搜书里的原话用 <code>content_search.py</code>。</p>
<div style="display:flex;gap:10px"><input id="q" type="text" placeholder="比如：守门模型、迁移记录、阶段 AA"><button class="sel" onclick="doAsk()">搜</button></div>
<div id="askbox" style="margin-top:14px"></div>`;
$('#q').addEventListener('keydown',e=>{if(e.key==='Enter')doAsk()});
$('#s_doc').innerHTML=`<h2>读文档</h2><div style="display:flex;gap:10px;align-items:center">
<select id="docsel" class="sel"><option value="constitution">宪法（最高约束）</option><option value="status">STATUS 进度</option><option value="entry">入口 _入口.md</option><option value="lessons">教训 T1–T88</option><option value="rules">RULES.md</option></select>
<button class="sel" onclick="renderDoc()">打开</button></div><div id="docbox" style="margin-top:14px"></div>`;
$('#docsel').onchange=renderDoc;
$('#s_dec').innerHTML=`<h2>决策链</h2><p class="hint">每个窗口收工写一份，写结论也写理由、写否掉了什么。这是"为什么这么定"的唯一来源。</p><div id="declist"></div><div id="decview" style="margin-top:16px"></div>`;
(function(){
  const map={ov:'ov',fn:'fn',log:'log',ask:'ask',doc:'doc',dec:'dec',tut:'tut'};
  const h=(location.hash||'').replace('#','');
  const btn=document.querySelector(`nav button[data-t="${map[h]||'ov'}"]`);
  if(btn) btn.click();
})();
loadOV();setInterval(()=>{loadOV();if(!$('#s_log').hidden)renderLog()},15000);
</script></body></html>
"""


class PanelServer(ThreadingHTTPServer):
    # Windows 下 SO_REUSEADDR 允许两个进程绑同一端口（都"成功"，请求随机落），必须关掉。
    # Linux 下相反：关掉它会撞上 TIME_WAIT，端口空着也绑不上；Linux 的 SO_REUSEADDR
    # 不允许两个活监听者，第二个实例照样 OSError。
    allow_reuse_address = os.name != "nt"
    daemon_threads = True


def main():
    if len(sys.argv) > 1 and sys.argv[1] in ("-h", "--help"):
        print("panel.py —— 资产库状态面板（只读，绑 127.0.0.1）\n"
              "用法：python3 panel.py [端口]   默认 8899\n"
              "页面：/  总览 ／ /gate 门禁 ／ /index 索引 ／ /moves 搬迁流水")
        return
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8899
    pidf = os.path.join(SVC, 'state', 'panel.pid')
    errf = os.path.join(SVC, 'state', 'panel.err.log')
    # 先绑端口再写 pid：绑不上就不能覆盖正在服务的那个实例的 pid 文件。
    try:
        srv = PanelServer(('127.0.0.1', port), H)
    except OSError as e:
        print('端口 %d 起不来：%s' % (port, e))
        try:
            with open(errf, 'a', encoding='utf-8') as f:
                f.write('%s  端口 %d 起不来（可能已有实例在服务）：%s\n'
                        % (time.strftime('%Y-%m-%dT%H:%M:%S'), port, e))
        except Exception:
            pass
        sys.exit(2)
    try:
        os.makedirs(os.path.dirname(pidf), exist_ok=True)
        open(pidf, 'w', encoding='utf-8').write(str(os.getpid()))
    except Exception:
        pass
    print('资产库控制台  http://127.0.0.1:%d  （pid %d）' % (port, os.getpid()))
    print('机制根 %s ｜ 内容根 %s' % (SYS, LIB()))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print('已停')


if __name__ == '__main__':
    main()