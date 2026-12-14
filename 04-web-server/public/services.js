(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, text) => { const n = document.createElement(tag); if (text != null) n.textContent = text; return n; };
  const mode = location.pathname.startsWith('/memos') ? 'memos' : 'search';
  let query = (new URL(location.href).searchParams.get('q') || '').slice(0,100), generation = 0, timer, nextPage = '';
  function status(text) { $('status').textContent = text; }
  async function api(path, options = {}) {
    const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...options });
    if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); throw Error('请重新登录'); }
    const d = await r.json(); if (!r.ok) throw Error(d.error || '请求未完成'); return d;
  }
  function button(text, action, primary) { const b = el('button', text); b.type = 'button'; if (primary) b.className = 'primary'; b.onclick = async () => { b.disabled = true; try { await action(); } catch(e) { status(e.message); } finally { b.disabled = false; } }; return b; }
  function editor(memo) {
    const d = el('dialog'); const form = el('form'); const label = el('label', memo ? '编辑随笔' : '写一条随笔');
    const area = el('textarea'); area.id = 'memo-editor'; label.htmlFor = area.id; area.maxLength = 30000; area.required = true; area.value = memo?.content || ''; area.placeholder = '记录想法，支持 Markdown 文本与 #标签…';
    const actions = el('div'); actions.className = 'actions'; const save = el('button', '保存私人随笔'); save.type = 'submit'; save.className = 'primary';
    actions.append(save, button('取消', () => d.close())); form.append(label, area, el('small', '仅当前账户可见'), actions); d.append(form); document.body.append(d);
    d.addEventListener('close', () => d.remove(), { once: true });
    form.onsubmit = async e => { e.preventDefault(); save.disabled = true; try { await api('/api/memos' + (memo ? '/' + memo.name.split('/')[1] : ''), { method: memo ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: area.value }) }); d.close(); await load(); status('已保存'); } catch (error) { save.disabled = false; status(error.message); } };
    d.showModal(); area.focus();
  }
  async function load(append = false) {
    const ticket = ++generation; status('正在读取…');
    try {
      let data;
      if (mode === 'search') {
        if (!query.trim()) { $('results').replaceChildren(); status('输入关键词，搜索文档正文、书库资料与聊天标题。'); return; }
        data = await api('/api/search?q=' + encodeURIComponent(query));
      } else data = await api('/api/memos?q=' + encodeURIComponent(query) + (append && nextPage ? '&page=' + encodeURIComponent(nextPage) : ''));
      if (ticket !== generation) return;
      const list = $('results'); if (!append) list.replaceChildren();
      $('more')?.remove(); nextPage = data.nextPageToken || '';
      if (mode === 'memos') {
        for (const memo of data.memos) {
          const card = el('article'), meta = el('p', new Date(memo.displayTime || memo.createTime).toLocaleString('zh-CN')); meta.className = 'meta';
          const actions = el('div'); actions.className = 'actions'; actions.append(button('编辑', () => editor(memo)), button('删除', async () => { if (!confirm('删除这条随笔？')) return; await api('/api/memos/' + memo.name.split('/')[1], { method: 'DELETE' }); await load(); }));
          card.append(meta, el('pre', memo.content), actions); list.append(card);
        }
        if (nextPage) { const more = button('加载更多', () => load(true)); more.id = 'more'; list.append(more); }
        status(list.children.length ? '随笔已加载 · 内容存储在 Memos' : '还没有随笔，写下第一条想法。');
      } else {
        for (const item of data.results) {
          const card = el('article'), a = el('a', item.title); a.href = item.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
          card.append(el('span', ({document:'文档',book:'书库',chat:'聊天标题'})[item.type] || item.type), el('h2')); card.querySelector('h2').append(a); card.append(el('p', item.excerpt || '')); list.append(card);
        }
        status(data.results.length + ' 条结果' + (data.partial?.length ? ' · 部分数据源暂不可用：' + data.partial.join('、') : ''));
      }
    } catch(e) { if (ticket === generation) status(e.message); }
  }
  async function start() {
    try { const session = await api('/api/session'); if (!session.authenticated) { location.href = '/login?next=' + encodeURIComponent(location.pathname); return; } $('identity').textContent = session.user.username; } catch(e) { status(e.message); return; }
    
    const title = { memos:'随笔 Memos', search:'统一搜索' }[mode]; $('title').textContent = title; document.title = title + ' · Web Infinity';
    $('description').textContent = { memos:'随手记录、编辑和检索私人随笔。与主站共用登录，跨设备保存。', search:'在同一处检索文档全文、书名与作者、当前账户有权查看的聊天标题。' }[mode];
    const form = el('form'), label = el('label', mode === 'memos' ? '搜索随笔内容' : '搜索关键词'), input = el('input'); input.id = 'query'; input.value = query; label.htmlFor = input.id; input.type = 'search'; input.maxLength = 100;
    input.placeholder = mode === 'memos' ? '内容或 #标签' : '输入关键词…'; form.append(label, input); form.onsubmit = e => { e.preventDefault(); query = input.value; load(); };
    input.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { query = input.value; load(); }, 350); }; $('controls').append(form);
    if (mode === 'memos') $('controls').append(button('＋ 写随笔', () => editor(), true));
    await load();
  }
  start();
})();
