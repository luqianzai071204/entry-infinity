// Entry Infinity overview. Endpoints are optional same-origin gateway routes.
// Tokens and provider credentials belong on the server, never in this file.
(()=>{
const $=s=>document.querySelector(s);
const key='entry-infinity-connections-v2';
const DSH_ENTRY='/dsh';
let config={overviewUrl:'/api/overview',actionsUrl:''};
if(!config.overviewUrl||String(config.overviewUrl).startsWith('/entry-infinity/'))config.overviewUrl='api/overview';
function readConfig(){try{return JSON.parse(localStorage.getItem(key)||'{}')}catch{return {}}}
const panel=(cls,title,source,body,foot='')=>`<section class="panel ${cls}"><header class="panel-head"><h2>${title}</h2><span class="source">${source}</span></header><div class="panel-body">${body}</div>${foot?`<footer class="panel-foot">${foot}</footer>`:''}</section>`;
const empty=t=>`<div class="empty-state"><strong>等待数据接入</strong><span>${t}</span></div>`;
const metric=(label,id,note)=>`<div class="metric"><label>${label}</label><strong id="${id}">—</strong><small>${note}</small></div>`;
const tool=(id,icon,title,desc,danger='')=>`<button class="tool-btn ${danger}" data-tool="${id}"><span class="tool-icon">${icon}</span><span>${title}<small>${desc}</small></span></button>`;
$('#page-overview').innerHTML=`<div class="console-heading"><div><h1>工作空间总览</h1><p>服务器、AI 与今日活动 · Asia/Shanghai</p></div><div><span class="status-tag" id="dataState">尚未连接数据源</span> <button class="text-btn" id="connections">连接设置</button> <button class="text-btn" id="ei-ops-console">安全命令台</button></div></div><div class="console-grid">${panel('health','服务器运行状态','本机采样',metric('连续运行时间','uptime','自最近一次系统启动')+metric('CPU 使用率','cpu','最近采样 · %')+metric('网络速率 ↑ / ↓','speed','上行 / 下行 · 实时采样')+metric('网络往返延迟','latency','由服务端探测目标决定')+metric('内存使用','memory','已用 / 总量')+metric('存储使用','disk','已用 / 总量'),'数据时间：<span id="updated">尚无采样</span>')}${panel('processes','进程与资源占用','本机采样',`<table class="console-table"><thead><tr><th>进程名称</th><th>PID</th><th>CPU ↓</th><th>内存</th><th>磁盘 I/O</th><th>网络</th></tr></thead><tbody id="processRows"><tr class="placeholder"><td colspan="6">等待进程采样 · 按 CPU 占用降序</td></tr></tbody></table>`)}${panel('traffic','今日流量与网站访问','00:00 至当前',`<div class="traffic-top"><div><strong id="trafficGb">— GB</strong><small>今日交换量</small></div><div><strong id="trafficCost">¥ —</strong><small>云厂商实际账单为准</small></div><div><strong id="visits">—</strong><small>网站请求数</small></div></div><p class="connection-note" id="trafficState">仅显示按日聚合的响应字节与请求量；不保存访客 IP 或归属地。</p>`,'每日北京时间 00:00 重置；流量估算不等于云厂商实际账单。')}${panel('tasks','AI 任务状态','DSH',`<div id="runningTasks">${empty('连接后显示任务、阶段与执行进度')}</div><button class="tool-btn" data-tool="dsh">↗ 打开 Harness 主界面</button><button class="tool-btn" data-tool="codex">↗ 打开 Codex</button>`,'无数据时不会判断为“无任务”。')}${panel('balances','AI 可用额度与余额','DeepSeek / Codex',`<div class="split-two"><div><span class="source">DeepSeek 余额</span><div class="balance-value" id="dshBalance">—</div><small class="pending">供应商余额</small></div><div><span class="source">Codex 可用额度</span><div class="balance-value" id="codexQuota">—</div><small class="pending">保留原始单位与重置时间</small></div></div><div style="border-top:1px solid var(--line);margin-top:14px;padding-top:10px" id="models"><span class="pending">调用最多的模型 · 等待统计</span></div>`)}${panel('automations','自动化与最近聊天','DSH',`<div class="split-two"><div><span class="source">自动化任务</span><div id="automationList">${empty('等待任务列表')}</div></div><div><span class="source">最近聊天</span><div id="recentChats">${empty('等待历史会话')}</div></div></div>`)}${panel('commands','快捷指令','SERVER ACTIONS',tool('restart','↻','重启操作指引','通过 SSH 或阿里云控制台完成','danger')+tool('network','⇄','网络连通性测试','运行服务端探测')+tool('aliyun','↗','打开阿里云','前往云控制台')+tool('refresh','⟳','刷新全部数据','重新获取当前状态')+tool('connect','⚙','管理数据连接','Beszel · DSH'))}${panel('terminal-tools','命令行与运行日志','TERMINAL',tool('terminal','>_','SSH 连接入口','在本机终端连接服务器')+tool('root','♯','管理员连接指引','SSH 登录后使用 sudo','danger')+tool('desk','›','desk 连接指引','普通维护会话')+tool('logs','≡','打开运行日志','读取最近日志')+tool('export','↓','快速导出日志','下载服务端日志文件'),'终端由后端创建授权会话；网页不保存 SSH 密码。')}</div>`;
$('.prototype-notice')?.remove();$('.quota-mini')?.remove();
$('.brand').innerHTML='<div class="brandmark">∞</div>Entry Infinity';
$('.workspace').innerHTML='<div class="avatar">EI</div><div>个人工作空间<small>服务器与 AI 控制台</small></div>';
$('#sideNav').innerHTML='<button class="active" data-page="overview"><span class="ico">◫</span>总览</button><div class="group-label" style="padding-top:25px">工作空间</div><button data-external="dsh"><span class="ico">✧</span>DeepSeek Harness ↗</button><button data-external="codex"><span class="ico">⌘</span>打开 Codex ↗</button><button data-external="calibre"><span class="ico">▥</span>打开 Calibre ↗</button><button class="monitor-nav" data-external="ops" style="display:none"><span class="ico">◈</span>查看运维状态 ↗</button><a class="service-nav" href="/memos/" target="_blank" rel="noopener noreferrer"><span class="ico">✎</span>随笔 Memos ↗</a><a class="service-nav" href="/wbos/" target="_blank" rel="noopener noreferrer"><span class="ico">✦</span>WBOS 世界观 ↗</a><button data-page="files"><span class="ico">▤</span>文件与知识库</button><button data-page="projects"><span class="ico">▦</span>项目与作品</button><button class="admin-nav" data-page="admin" style="display:none"><span class="ico">♙</span>管理后台</button><button data-page="account"><span class="ico">◉</span>账户信息</button>';
$('.profile').innerHTML='<div class="avatar">D</div><div>个人用户<small>服务器工作空间</small></div><button class="text-btn" id="userMore" style="margin-left:auto" aria-label="更多用户选项">···</button>';
$('.crumb').innerHTML='<nav class="tab-strip" aria-label="工作空间标签"><button class="selected" data-page="overview">总览</button><button data-page="files">文件与知识库</button><button data-page="projects">项目与作品</button></nav>';
$('.top-actions').innerHTML='<span class="source" id="clock"></span><button class="top-avatar notification-avatar" id="notification" aria-label="消息通知">D</button>';
const globalSearch=document.createElement('form');globalSearch.className='global-search';globalSearch.setAttribute('role','search');globalSearch.action='/search/';globalSearch.method='GET';globalSearch.innerHTML='<label class="sr-only" for="globalSearchInput">统一搜索</label><input id="globalSearchInput" name="q" type="search" maxlength="100" placeholder="搜索文档、书库、聊天…" required><button type="submit" aria-label="执行统一搜索">⌕</button>';document.querySelector('.topbar').insertBefore(globalSearch,document.querySelector('.top-actions'));

document.querySelectorAll('#sideNav [data-page],.tab-strip [data-page]').forEach(b=>b.onclick=()=>{go(b.dataset.page);document.querySelectorAll('.tab-strip button').forEach(t=>t.classList.toggle('selected',t.dataset.page===b.dataset.page));$('.sidebar').classList.remove('mobile-open')});
// go() from the original file expects a breadcrumb text node. Restore the tabs after navigation.
$('.crumb').insertAdjacentHTML('afterbegin','<span id="crumb" hidden></span>');
const navHTML=$('.crumb').innerHTML;
document.querySelectorAll('#sideNav [data-page],.tab-strip [data-page]').forEach(b=>b.onclick=()=>navigate(b.dataset.page));
function navigate(page){go(page);$('.crumb').innerHTML=navHTML;document.querySelectorAll('.tab-strip [data-page]').forEach(t=>{t.classList.toggle('selected',t.dataset.page===page);t.onclick=()=>navigate(t.dataset.page)});$('.sidebar').classList.remove('mobile-open')}
$('#menuBtn').onclick=()=>$('.sidebar').classList.toggle('mobile-open');
function openDsh(){window.open(DSH_ENTRY,'_blank','noopener,noreferrer')}
$('[data-external="dsh"]').onclick=openDsh;
function openCodex(){window.open('/codex/','_blank','noopener,noreferrer')}
$('[data-external="codex"]').onclick=openCodex;$('[data-external="ops"]').onclick=()=>{window.open('/operations','_blank','noopener');};$('[data-external="calibre"]').onclick=()=>{window.open('/calibre/','_blank','noopener');};
const dialog=document.createElement('dialog');dialog.className='console-dialog';document.body.append(dialog);
function show(title,body){dialog.replaceChildren();const h=document.createElement('h2');h.textContent=title;dialog.append(h);const content=document.createElement('div');content.innerHTML=body;dialog.append(content);const close=document.createElement('button');close.className='btn btn-light';close.textContent='关闭';close.onclick=()=>dialog.close();dialog.append(close);dialog.showModal()}
function settings(){show('工作台连接设置','<p class="connection-note">监控与命令台使用本站固定只读接口和白名单；不支持任意操作 API。设置只保存在当前浏览器；请勿填写 API key 或认证 token。</p><p class="connection-note">DSH 跳转固定使用本站 /dsh，由服务器每次获取当前登录入口。</p><label>总览数据接口（同源路径）</label><input id="cfgOverview" placeholder="/api/overview"><button class="btn btn-primary" id="saveConnections">保存连接</button>');$('#cfgOverview').value=config.overviewUrl;$('#saveConnections').onclick=()=>{try{const s=$('#cfgOverview').value;if(s&&(!s.startsWith('/')||s.startsWith('//')))throw Error('总览接口请填写同源 /api/ 路径');config={overviewUrl:s,actionsUrl:''};localStorage.setItem(key,JSON.stringify(config));dialog.close();refresh()}catch(e){toast(e.message)}}}
$('#connections').onclick=settings;$('#userMore').onclick=()=>{show('个人用户','<p class="connection-note">身份与权限：尚未连接账户服务。</p><button class="tool-btn" id="userConnection">连接设置</button><button class="tool-btn" id="userPreferences">外观偏好</button>');$('#userConnection').onclick=()=>{dialog.close();settings()};$('#userPreferences').onclick=()=>{dialog.close();navigate('websettings')}};
$('#notification').onclick=()=>show('消息与通知','<p class="connection-note">红色圆环表示 AI 消息；黄色表示系统通知。同时存在时显示双环。</p><div id="noticeList"></div>');
function setText(id,v){$('#'+id).textContent=v==null?'—':String(v)}
function rows(id,data,fields){const body=$('#'+id);body.replaceChildren();for(const item of data){const tr=document.createElement('tr');for(const f of fields){const td=document.createElement('td');td.textContent=item[f]??'—';tr.append(td)}body.append(tr)}if(!data.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=fields.length;td.textContent='当前没有记录';tr.append(td);body.append(tr)}}
function list(id,data,label){const el=$('#'+id);el.replaceChildren();for(const item of data){const d=document.createElement('div');d.className='activity-row';d.textContent=item[label]||item.title||'未命名';if(item.url){try{const u=new URL(item.url,DSH_ENTRY),base=new URL(DSH_ENTRY,location.href);if(u.origin===base.origin){const b=document.createElement('button');b.className='text-btn';b.textContent='打开 ↗';b.onclick=()=>window.open(u.href,'_blank','noopener,noreferrer');d.append(b)}}catch{}}el.append(d)}if(!data.length)el.textContent='当前没有记录'}
async function refresh(){if(!config.overviewUrl)return;setText('dataState','正在获取数据…');try{const r=await fetch(config.overviewUrl,{credentials:'same-origin',headers:{Accept:'application/json'},signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('HTTP '+r.status);const d=await r.json();setText('uptime',Number.isFinite(d.uptimeSeconds)?Math.floor(d.uptimeSeconds/86400)+'天 '+Math.floor(d.uptimeSeconds%86400/3600)+'小时':null);setText('cpu',Number.isFinite(d.cpu?.percent)?d.cpu.percent.toFixed(1)+'%':null);setText('speed',d.network?(((Number(d.network.txBps)||0)/1024).toFixed(1)+' KB/s ↑ / '+((Number(d.network.rxBps)||0)/1024).toFixed(1)+' KB/s ↓'):null);setText('latency',Array.isArray(d.latency?.results)&&Number.isFinite(d.latency.results.find(x=>Number.isFinite(x.ms))?.ms)?d.latency.results.find(x=>Number.isFinite(x.ms)).ms+' ms':null);setText('memory',d.memory?((d.memory.usedBytes/1073741824).toFixed(1)+' / '+(d.memory.totalBytes/1073741824).toFixed(1)+' GB'):null);setText('disk',d.disk?((d.disk.usedBytes/1073741824).toFixed(1)+' / '+(d.disk.totalBytes/1073741824).toFixed(1)+' GB'):null);setText('updated',d.sampledAt?new Date(d.sampledAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'接口未提供时间');if(Array.isArray(d.processes)){const processRows=[...d.processes].sort((a,b)=>(Number(b.cpu)||0)-(Number(a.cpu)||0)).map(p=>({...p,cpu:Number.isFinite(p.cpu)?p.cpu.toFixed(1)+'%':null,rssBytes:Number.isFinite(p.rssBytes)?(p.rssBytes/1048576).toFixed(1)+' MB':null}));rows('processRows',processRows,['name','pid','cpu','rssBytes','diskIO','network'])};const bytes=d.traffic?.bytes;if(d.traffic?.ok&&Number.isFinite(bytes)&&bytes>=0){setText('trafficGb',(bytes/1e9).toFixed(3)+' GB');setText('trafficCost','以云账单为准');setText('visits',d.traffic.visits);setText('trafficState','统计日期 '+d.traffic.date+' · 更新于 '+new Date(d.traffic.sampledAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' · 仅聚合数据')}else{setText('trafficGb','尚未接入');setText('trafficCost','—');setText('visits','—');setText('trafficState','网站日志汇总尚未配置；未展示主机网卡总流量来冒充网站流量')}if(d.ai?.dshBalance)setText('dshBalance',d.ai.dshBalance);if(d.ai?.codexQuota!=null)setText('codexQuota',d.ai.codexQuota);for(const [id,items] of [['runningTasks',d.ai?.tasks],['automationList',d.automations],['recentChats',d.recentChats],['models',d.ai?.models]])if(Array.isArray(items))list(id,items,'title');const n=d.notifications||{};$('#notification').className='top-avatar notification-avatar '+(n.ai&&n.system?'both':n.ai?'ai':n.system?'system':'');setText('dataState','已连接 · 数据来自服务器');window.dispatchEvent(new CustomEvent('ei:overview-updated',{detail:d}))}catch(e){console.error('entry-infinity refresh failed',e);setText('dataState','数据获取失败');if(String(e.message).includes('401')){location.href='/login';return}toast('无法刷新：'+e.message)}}
async function action(name){
 if(['terminal','root','desk','restart'].includes(name)){
  const command='ssh <user>@<server-host>'+(name==='root'?'\nsudo -i':name==='restart'?'\nsudo systemctl reboot':'');
  show(name==='restart'?'通过 SSH 重启服务器':'SSH 连接入口','<p>在本机终端执行以下命令。网站不保存 SSH 密码；整机重启会中断所有服务。</p><pre id="sshCommand"></pre>');$('#sshCommand').textContent=command;return;
 }
 if(name==='export'){
  location.assign('/api/ops/logs?download=1');
  return;
 }
 if(name==='logs'){
  try{const r=await fetch('/api/ops/logs',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(8000)});
   if(r.status===401){location.href='/login';return}if(!r.ok)throw Error('日志快照暂不可用');
   const data=await r.json();show('服务器运行日志','<pre id="actionResult"></pre>');$('#actionResult').textContent=(data.stale?'快照已过期\n':'')+JSON.stringify(data,null,2);
  }catch(e){toast('操作未完成：'+e.message)}return;
 }
 toast('请使用网络诊断、日志或 SSH 连接入口');
}

document.querySelectorAll('[data-tool]').forEach(b=>b.onclick=()=>{const t=b.dataset.tool;if(t==='dsh')openDsh();else if(t==='codex')openCodex();else if(t==='aliyun')window.open('https://ecs.console.aliyun.com/','_blank','noopener');else if(t==='connect')settings();else if(t==='refresh')refresh();else action(t)});
setInterval(()=>setText('clock',new Date().toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'})),1000);
const BALANCE_THRESHOLD=10;let balanceAlerted=false;
async function refreshBalance(force=false){try{const r=await fetch('api/balance'+(force?'?refresh=1':''),{credentials:'same-origin',headers:{Accept:'application/json'},signal:AbortSignal.timeout(9000)});if(!r.ok)throw Error('HTTP '+r.status);const b=await r.json();const el=$('#dshBalance');if(!el)return;if(b.ok){const symbol=b.currency==='USD'?'$':'¥';el.textContent=symbol+' '+Number(b.total).toFixed(2);el.style.color=b.low?'#c65151':'';el.title='余额更新于 '+new Date(b.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' · 阈值 ¥'+b.threshold;if(b.low)showBalanceAlert(b);else{const n=$('#balanceAlert');if(n)n.remove()}}else{el.textContent='—';el.title=b.code==='NO_KEY'?'未配置 DEEPSEEK_API_KEY':'余额查询失败'}}catch(e){console.warn('entry-infinity balance failed',e);if(String(e.message).includes('401'))location.href='/login'}}
function showBalanceAlert(b){if(balanceAlerted)return;balanceAlerted=true;const heading=document.querySelector('.console-heading');if(!heading)return;const n=document.createElement('p');n.id='balanceAlert';n.className='connection-note';n.style.cssText='border-color:#efc9a2;background:#fff8ef;color:#925f25;margin:0 0 14px';n.textContent='DeepSeek 余额 '+b.currency+' '+Number(b.total).toFixed(2)+'，低于提醒阈值 ¥'+b.threshold+'。';const a=document.createElement('a');a.href='https://platform.deepseek.com/top_up';a.target='_blank';a.rel='noopener noreferrer';a.textContent=' 前往充值 ↗';a.style.cssText='color:#9a6426;font-weight:600;margin-left:6px';n.append(a);heading.parentNode.insertBefore(n,heading.nextSibling);toast('DeepSeek 余额偏低：¥'+Number(b.total).toFixed(2))}
const logoutBtn=document.createElement('button');logoutBtn.type='button';logoutBtn.className='text-btn';logoutBtn.textContent='退出';logoutBtn.style.marginLeft='4px';logoutBtn.onclick=async()=>{try{await fetch('api/logout',{method:'POST',credentials:'same-origin',headers:{'X-Requested-With':'EntryInfinity'}})}finally{location.href='/login'}};document.querySelector('.top-actions')?.append(logoutBtn);

let refreshBusy=false;
async function refreshOnce(){if(refreshBusy)return;refreshBusy=true;try{await refresh()}finally{refreshBusy=false}}
let overviewTimer=null, balanceTimer=null, refreshSeconds=30, activeOverview=false;
function scheduleOverview(event) {
  clearInterval(overviewTimer);
  clearInterval(balanceTimer);
  const next = event?.detail?.refreshSeconds;
  if ([0, 30, 60, 300].includes(next)) refreshSeconds = next;
  if (activeOverview && refreshSeconds > 0) {
    overviewTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshOnce(); }, refreshSeconds * 1000);
    balanceTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshBalance(); }, Math.max(refreshSeconds, 60) * 1000);
  }
}
window.addEventListener('ei:page', (event) => {
  if (event.detail?.page === 'chat' && document.visibilityState === 'visible') refreshOnce();
  const next = event.detail?.page === 'overview';
  if (next === activeOverview) return;
  activeOverview = next;
  scheduleOverview();
  if (activeOverview && document.visibilityState === 'visible') {
    refreshOnce();
    refreshBalance();
  }
});
window.addEventListener('ei:preferences-saved', scheduleOverview);
document.addEventListener('visibilitychange',()=>{if(activeOverview&&refreshSeconds>0&&document.visibilityState==='visible')refreshOnce()});
const manualRefresh=document.createElement('button');manualRefresh.type='button';manualRefresh.className='text-btn';manualRefresh.textContent='刷新';manualRefresh.onclick=()=>{if(activeOverview){refreshOnce();refreshBalance(true)}window.dispatchEvent(new Event('ei:refresh'));toast('正在刷新数据…')};document.querySelector('.top-actions')?.prepend(manualRefresh);

})();

/* Server-enforced account administration. User management is visible only to
   admin/owner sessions; the API repeats every permission check. */
(() => {
  'use strict';

  const roleLabels = { user: '普通用户', viewer: '后台监看', admin: '管理员', owner: '所有者' };
  const page = document.querySelector('#page-admin');
  const nav = document.querySelector('[data-page="admin"]');
  if (!page || !nav) return;

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function notify(message) {
    const toast = document.querySelector('#toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    window.clearTimeout(notify.timer);
    notify.timer = window.setTimeout(() => toast.classList.remove('show'), 2600);
  }

  async function request(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      ...options,
      signal: AbortSignal.timeout(12000),
    });
    if (response.status === 401) {
      location.assign('/login');
      throw new Error('登录已失效');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  function formatTime(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? '—'
      : date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  }

  function modal(title, content) {
    const dialog = node('dialog', 'console-dialog');
    const heading = node('h2', null, title);
    const close = node('button', 'btn btn-light', '关闭');
    close.type = 'button';
    close.onclick = () => dialog.close();
    dialog.append(heading, content, close);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
    return dialog;
  }

  async function resetPassword(username) {
    const form = node('form');
    const label = node('label', null, `为 ${username} 设置新密码`);
    const input = node('input', 'input');
    input.type = 'password';
    input.autocomplete = 'new-password';
    input.minLength = 6;
    input.maxLength = 256;
    input.required = true;
    const submit = node('button', 'btn btn-primary', '更新密码');
    submit.type = 'submit';
    form.append(label, input, submit);
    const dialog = modal('重置密码', form);
    input.focus();
    form.onsubmit = async (event) => {
      event.preventDefault();
      submit.disabled = true;
      try {
        await request(`/api/admin/accounts/${encodeURIComponent(username)}`, {
          method: 'PATCH',
          body: JSON.stringify({ password: input.value }),
        });
        dialog.close();
        notify(`已更新 ${username} 的密码，旧会话已失效`);
        await refreshAdmin();
      } catch (error) {
        notify(`密码更新失败：${error.message}`);
      } finally {
        submit.disabled = false;
      }
    };
  }

  async function toggleAccount(account) {
    try {
      await request(`/api/admin/accounts/${encodeURIComponent(account.username)}`, {
        method: 'PATCH',
        body: JSON.stringify({ disabled: !account.disabled }),
      });
      notify(`${account.username} 已${account.disabled ? '恢复' : '暂停'}，现有会话已失效`);
      await refreshAdmin();
    } catch (error) {
      notify(`账户状态更新失败：${error.message}`);
    }
  }

  let currentSession = null;
  let currentData = null;
  let adminBody = null;

  function canManage(actor, target) {
    if (actor.uid === target.uid || target.role === 'owner') return false;
    return actor.role === 'owner' || (actor.role === 'admin' && (target.role === 'user' || target.role === 'viewer'));
  }

  function renderRoster(accounts) {
    const table = node('table', 'table');
    const head = node('thead');
    const headRow = node('tr');
    for (const label of ['账户', '角色', '状态', 'UID', '创建时间', '控制']) headRow.append(node('th', null, label));
    head.append(headRow);
    const body = node('tbody');
    for (const account of accounts) {
      const row = node('tr');
      const name = node('td');
      name.append(node('b', null, account.username), node('div', 'sub', account.disabled ? '登录已暂停' : '允许登录'));
      const role = node('td', null, roleLabels[account.role] || account.role);
      const status = node('td');
      status.append(node('span', `pill${account.disabled ? ' warn' : ''}`, account.disabled ? '已暂停' : '正常'));
      const uid = node('td', null, account.uid);
      const created = node('td', null, formatTime(account.createdAt));
      const controls = node('td');
      if (canManage(currentSession, account)) {
        const toggle = node('button', 'text-btn', account.disabled ? '恢复' : '暂停');
        toggle.type = 'button';
        toggle.onclick = () => toggleAccount(account);
        const password = node('button', 'text-btn', '重置密码');
        password.type = 'button';
        password.onclick = () => resetPassword(account.username);
        controls.append(toggle, password);
      } else {
        controls.textContent = '—';
      }
      row.append(name, role, status, uid, created, controls);
      body.append(row);
    }
    table.append(head, body);
    return table;
  }

  function renderCreate(createAllowed) {
    if (!createAllowed) {
      return node('p', 'connection-note', '当前后台账户可监看、暂停普通用户并重置其密码；只有 owner 可以创建或调整管理员账户。');
    }
    const form = node('form', 'filterbar');
    const username = node('input', 'input');
    username.name = 'username';
    username.placeholder = '新账户名';
    username.pattern = '[A-Za-z0-9_.-]{2,32}';
    username.autocomplete = 'off';
    username.required = true;
    const password = node('input', 'input');
    password.name = 'password';
    password.type = 'password';
    password.placeholder = '至少 6 位密码';
    password.autocomplete = 'new-password';
    password.minLength = 6;
    password.required = true;
    const role = node('select', 'select');
    role.name = 'role';
    for (const [value, label] of [['user', '普通用户'], ['viewer', '后台监看'], ['admin', '管理员']]) {
      if (value === 'admin' && currentSession.role !== 'owner') continue;
      const option = node('option', null, label);
      option.value = value;
      role.append(option);
    }
    const submit = node('button', 'btn btn-primary', '创建账户');
    submit.type = 'submit';
    form.append(username, password, role, submit);
    form.onsubmit = async (event) => {
      event.preventDefault();
      submit.disabled = true;
      try {
        await request('/api/admin/accounts', {
          method: 'POST',
          body: JSON.stringify({ username: username.value.trim(), password: password.value, role: role.value }),
        });
        form.reset();
        notify('账户已创建，可以立即登录');
        await refreshAdmin();
      } catch (error) {
        notify(`创建失败：${error.message}`);
      } finally {
        submit.disabled = false;
      }
    };
    return form;
  }

  function renderMonitor(logs, sessions) {
    const wrapper = node('div', 'grid stats');
    for (const service of (logs.services || []).slice(0, 8)) {
      const card = node('div', 'card');
      card.append(
        node('div', 'stat-top', service.unit || service.name || '服务'),
        node('div', 'stat-num', service.state?.ActiveState || service.state || '未知'),
        node('div', 'sub', service.state?.SubState || service.status || '后台采样'),
      );
      wrapper.append(card);
    }
    if (!wrapper.childElementCount) wrapper.append(node('div', 'card', logs.stale ? '后台快照已过期' : '暂无服务快照'));
    const sessionsCard = node('div', 'card');
    sessionsCard.append(node('h2', 'section-title', `监控会话 · ${sessions.count ?? sessions.sessions?.length ?? 0}`));
    const pre = node('pre');
    pre.textContent = JSON.stringify((sessions.sessions || []).slice(0, 12), null, 2);
    sessionsCard.append(pre);
    return [wrapper, sessionsCard];
  }

  function renderShell() {
    page.replaceChildren();
    const heading = node('div', 'heading');
    const copy = node('div');
    copy.append(
      node('div', 'eyebrow', 'SERVER-ENFORCED ADMIN'),
      node('h1', null, currentSession.role === 'owner' ? '账户与后台控制' : '账户管理'),
      node('p', null, '账户权限由服务端校验；网页不提供 shell、sudo、任意命令或发布操作。'),
    );
    const refresh = node('button', 'btn btn-primary', '刷新后台');
    refresh.type = 'button';
    refresh.onclick = () => refreshAdmin();
    heading.append(copy, refresh);
    page.append(heading);
    adminBody = node('div');
    page.append(adminBody);
  }

  async function refreshAdmin() {
    if (!adminBody) return;
    const rosterSlot = node('div');
    const monitorSlot = node('div');
    rosterSlot.append(node('p', 'connection-note', '正在读取账户…'));
    monitorSlot.append(node('p', 'connection-note', '正在读取后台监控…'));
    adminBody.replaceChildren(rosterSlot, monitorSlot);
    try {
      const accountData = await request('/api/admin/accounts');
      currentData = accountData;
      const rosterCard = node('div', 'card list-card');
      rosterCard.style.marginBottom = '18px';
      const rosterHead = node('div');
      rosterHead.style.padding = '18px';
      rosterHead.append(node('h2', 'section-title', `账户 · ${accountData.accounts.length}`));
      rosterHead.append(renderCreate(accountData.capabilities?.create));
      rosterCard.append(rosterHead, renderRoster(accountData.accounts));
      rosterSlot.replaceChildren(rosterCard);
    } catch (error) {
      rosterSlot.replaceChildren(node('p', 'connection-note', `账户读取失败：${error.message}`));
    }
    try {
      const [logs, sessions] = await Promise.all([
        request('/api/ops/logs'),
        request('/api/dsh/sessions'),
      ]);
      monitorSlot.replaceChildren(...renderMonitor(logs, sessions));
    } catch (error) {
      monitorSlot.replaceChildren(node('p', 'connection-note', `后台监控暂不可用：${error.message}；账户管理仍可使用。`));
    }
  }

  let adminRendered = false;
  function openAdmin() {
    if (!['admin', 'owner'].includes(currentSession?.role)) return;
    if (!adminRendered) {
      renderShell();
      adminRendered = true;
    }
    refreshAdmin();
  }
  window.addEventListener('ei:page', event => {
    if (event.detail?.page === 'admin') openAdmin();
  });

  async function start() {
    try {
      const session = await request('/api/session');
      if (!session.user) return;
      currentSession = session.user;
      const elevated = currentSession.role === 'admin' || currentSession.role === 'owner';
      const monitor = elevated || currentSession.role === 'viewer';
      nav.style.display = elevated ? 'flex' : 'none';
      const opsNav = document.querySelector('[data-external="ops"]');
      if (opsNav) opsNav.style.display = monitor ? 'flex' : 'none';
      if (!elevated && page.classList.contains('active')) {
        document.querySelector('#sideNav [data-page="overview"]')?.click();
      }
      const profile = document.querySelector('.profile small');
      if (profile) profile.textContent = `${currentSession.username} · ${roleLabels[currentSession.role] || currentSession.role}`;
      const avatar = document.querySelector('.profile .avatar');
      if (avatar) avatar.textContent = currentSession.username.slice(0, 1).toUpperCase();
      const accountNav = document.querySelector('[data-page="account"]');
      if (accountNav) accountNav.lastChild.textContent = '账户信息';
      const accountPage = document.querySelector('#page-account');
      if (accountPage) {
        accountPage.replaceChildren();
        const heading = node('div', 'heading');
        const copy = node('div');
        copy.append(node('div', 'eyebrow', 'ACCOUNT'), node('h1', null, '账户信息'));
        heading.append(copy);
        const card = node('div', 'card');
        card.append(
          node('div', 'form-row', `账户：${currentSession.username}`),
          node('div', 'form-row', `角色：${roleLabels[currentSession.role] || currentSession.role}`),
          node('div', 'form-row', '密码只在登录时验证，服务端不向网页返回密码摘要。'),
        );
        accountPage.append(heading, card);
      }
      if (elevated && page.classList.contains('active')) openAdmin();
    } catch (error) {
      console.warn('entry-infinity account console unavailable', error);
    }
  }

  start();
})();
