/* Entry Infinity · library.js — 资料库：文件、项目、回收站三标签 */
(function () {
  'use strict';
  var EI = window.EI;
  EI.pages = EI.pages || {};

  var state = { files: [], projects: [], trash: [], books: [], meta: {}, tab: 'files', q: '', project: '', folder: '', searchTimer: 0, loading: false };

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    var input = document.createElement('textarea');
    input.value = text; input.style.position = 'fixed'; input.style.opacity = '0';
    document.body.appendChild(input); input.select();
    var ok = document.execCommand('copy');
    input.remove();
    return ok ? Promise.resolve() : Promise.reject(new Error('复制失败'));
  }

  function fmtState(file) {
    if (file.parse_state === 'ready') return '已解析';
    if (file.parse_state === 'running') return '解析中…';
    if (file.parse_state === 'queued') return '排队中';
    if (file.parse_state === 'failed') return '解析失败';
    return '未解析';
  }

  function projectName(id) {
    var found = state.projects.filter(function (item) { return item.id === id; })[0];
    return found ? found.name : '';
  }

  function contextLabel(file) {
    if (file.project) return projectName(file.project) || '项目';
    return file.folder || '根目录';
  }

  function visibleFiles() {
    var q = state.q.trim().toLowerCase();
    return state.files.filter(function (file) {
      if (state.project && file.project !== state.project) return false;
      if (state.folder && (file.folder || '') !== state.folder) return false;
      if (q && file.name.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  function badge(file) {
    var klass = 'chip' + (file.parse_state === 'failed' ? ' bad' : file.parse_state === 'ready' ? '' : ' muted');
    return '<span class="' + klass + '">' + fmtState(file) + '</span>';
  }

  function fileRow(file, trash) {
    var ext = (file.ext || '').toUpperCase().replace('.', '') || 'FILE';
    return '<div class="item" data-id="' + file.id + '">' +
      '<span class="icon">' + EI.icon(EI.iconFor(file.ext)) + '</span>' +
      '<span class="meta"><a class="name" href="#" data-open>' + EI.esc(file.name) + '</a>' +
      '<span>' + EI.esc(contextLabel(file)) + ' · ' + EI.fmt.bytes(file.size) + ' · ' + EI.esc(EI.fmt.when(file.created)) + '</span></span>' +
      '<span class="tail">' + (trash ? '' : badge(file)) +
      (trash ? '' : (file.parse_state === 'failed' ? '<button class="btn btn-sm btn-ghost" data-retry="' + file.id + '">重试</button>' : '')) +
      '<button class="btn btn-sm" data-act="' + (trash ? 'restore' : 'more') + '">' + (trash ? '恢复' : '管理') + '</button></span></div>';
  }

  function renderList() {
    var box = document.getElementById('libList');
    var count = document.getElementById('libCount');
    if (state.tab === 'projects') { renderProjects(); return; }
    var list = state.tab === 'trash' ? state.trash : state.tab === 'inbox' ? state.files.filter(function (file) { return !file.project; }) : visibleFiles();
    var indexInfo = state.meta.index && state.meta.index.ready
      ? ' · 索引 ' + state.meta.index.indexed + '/' + state.meta.index.ready +
        (state.meta.index.pending ? ' · 待建 ' + state.meta.index.pending : '')
      : '';
    count.textContent = state.tab === 'trash' ? (list.length ? list.length + ' 个已删除文件' : '回收站是空的') :
      state.tab === 'inbox' ? (list.length ? list.length + ' 个待归档文件' : '收件箱是空的') :
      (list.length ? '共 ' + list.length + ' 个文件 · 已用 ' + EI.fmt.bytes(state.meta.used) + ' / ' + EI.fmt.bytes(state.meta.quota) + indexInfo : '还没有文件');
    if (!list.length) {
      box.innerHTML = '<div class="empty"><b>' + (state.tab === 'trash' ? '回收站是空的' : state.tab === 'inbox' ? '收件箱是空的' : state.q ? '没有匹配的文件' : '还没有文件') + '</b>' +
        '<span>' + (state.tab === 'trash' ? '删除的文件会保留在这里，随时可以恢复' : state.tab === 'inbox' ? '从手机分享、网页上传进来且尚未归入项目的文件会出现在这里' : '支持 PDF、Word、Excel、PPT、Markdown、纯文本与电子书，单文件最大 ' + EI.fmt.bytes(state.meta.maxUpload || 104857600)) + '</span>' +
        (state.tab === 'trash' ? '' : '<button class="btn btn-primary" data-empty-upload>上传文件</button>') + '</div>';
      return;
    }
    var head = state.tab === 'trash'
      ? '<div class="row wrap" style="gap:8px;align-items:center;padding:2px 0 8px"><span class="small muted">回收站保留 ' + (Number(state.meta.trashDays) || 30) + ' 天，到期自动彻底删除</span>' +
        '<button class="btn btn-sm btn-ghost" style="margin-left:auto" data-purge-trash>清空回收站</button></div>'
      : state.tab === 'inbox'
        ? '<div class="row wrap" style="gap:8px;align-items:center;padding:2px 0 8px"><span class="small muted">手机分享的文件自动落到这里；打开「管理」即可归入项目</span></div>'
        : '';
    box.innerHTML = head + list.map(function (file) { return fileRow(file, state.tab === 'trash'); }).join('');
  }

  function renderProjects() {
    var box = document.getElementById('libList');
    var grid = document.getElementById('libProjectGrid');
    document.getElementById('libCount').textContent = state.projects.length ? state.projects.length + ' 个项目' : '还没有项目';
    box.innerHTML = '';
    if (!state.projects.length) {
      grid.innerHTML = '<div class="empty"><b>用项目把相关文件放在一起</b><span>项目和文件夹可以并存：项目是主题，文件夹是目录。</span><button class="btn btn-primary" data-new-project>新建项目</button></div>';
      return;
    }
    grid.innerHTML = state.projects.map(function (project) {
      return '<div class="card project" data-project="' + project.id + '">' +
        '<div class="row"><span class="icon">' + EI.icon('library') + '</span><b>' + EI.esc(project.name) + '</b></div>' +
        '<p>' + EI.esc(project.description || '暂无说明') + '</p>' +
        '<div class="row foot"><span class="small muted">' + project.fileCount + ' 个文件</span>' +
        '<button class="btn btn-sm btn-ghost" data-edit-project="' + project.id + '">改名</button>' +
        '<button class="btn btn-sm btn-ghost" data-del-project="' + project.id + '">删除</button>' +
        '<button class="btn btn-sm" data-open-project="' + project.id + '">查看文件</button></div></div>';
    }).join('');
  }

  function loadFiles() {
    return Promise.all([
      EI.api('/api/library/files'),
      EI.api('/api/library/files?trash=1').catch(function () { return { files: [] }; }),
      EI.api('/api/library/index/stats').catch(function () { return null; })
    ]).then(function (out) {
      state.meta = { used: out[0].used, quota: out[0].quota, maxUpload: out[0].maxUpload, parseLimit: out[0].parseLimit, trashDays: out[0].trashDays, index: out[2] };
      state.files = out[0].files || [];
      state.trash = out[1].files || [];
      renderList();
      if (EI.reloadQuota && state.tab === 'files') EI.reloadQuota();
    }).catch(function (error) {
      document.getElementById('libList').innerHTML = '<div class="empty">资料库读取失败：' + EI.esc(error.message) + '</div>';
    });
  }

  function loadBooks() {
    return EI.api('/api/reading/recent?limit=12').then(function (data) {
      var books = (data.items || []).map(function (book) {
        return {
          kind: 'book', title: book.title, by: book.author || '书库',
          percent: book.readStatus === 2 ? 100 : book.readStatus === 1 ? 50 : 0,
          updated: book.statusUpdatedAt,
          open: function () { EI.reader.openBook(book.url, book.title, book.author); }
        };
      }).filter(function (book) { return book.title; });
      state.books = books;
      renderBooks();
    }).catch(function () { state.books = []; renderBooks(); });
  }

  function renderBooks() {
    var wrap = document.getElementById('libBooks');
    var cards = document.getElementById('libBooksCards');
    if (!wrap || !cards) return;
    var show = state.tab === 'files' && !state.q && (state.books || []).length > 0;
    wrap.hidden = !show;
    if (!show) { cards.innerHTML = ''; return; }
    EI.renderReadingCards(cards, state.books, {
      limit: 6,
      onOpen: function (item) { item.open(); }
    });
  }

  function loadProjects() {
    return EI.api('/api/library/projects').then(function (data) {
      state.projects = data.projects || [];
      renderList();
      if (state.tab === 'files') renderList();
    });
  }

  function refresh() {
    document.getElementById('libSearch').value = state.q;
    return Promise.all([loadFiles(), loadProjects(), loadBooks()]);
  }

  function openMore(file) {
    EI.sheet({
      title: file.name,
      body: '<div class="rows">' +
        '<button class="row" data-more="read">阅读</button>' +
        '<button class="row" data-more="download">下载原文件</button>' +
        '<button class="row" data-more="share">复制分享链接</button>' +
        '<button class="row" data-more="move">移动到…</button>' +
        '<button class="row danger" data-more="delete">移入回收站</button></div>',
      onMount: function (root) {
        root.querySelectorAll('[data-more]').forEach(function (node) {
          node.addEventListener('click', function () {
            var action = node.dataset.more;
            if (action === 'read') { EI.closeSheet(); EI.reader.open(file.id); }
            if (action === 'download') { location.href = '/api/library/files/' + file.id + '/download'; EI.closeSheet(); }
            if (action === 'share') {
              EI.api('/api/library/files/' + file.id + '/share')
                .then(function (data) {
                  return copyText(location.origin + data.url).then(function () {
                    EI.closeSheet(); EI.toast('分享链接已复制', 'good');
                  });
                })
                .catch(function (error) { EI.toast('复制失败：' + error.message, 'bad'); });
            }
            if (action === 'move') { EI.closeSheet(); openMove(file); }
            if (action === 'delete') { EI.closeSheet(); removeFile(file); }
          });
        });
      }
    });
  }

  function openMove(file) {
    EI.sheet({
      title: '移动文件',
      body: '<label class="field"><span>项目</span><select id="mvProject"><option value="">（不归项目）</option>' +
        state.projects.map(function (project) { return '<option value="' + project.id + '"' + (file.project === project.id ? ' selected' : '') + '>' + EI.esc(project.name) + '</option>'; }).join('') +
        '</select></label>' +
        '<label class="field"><span>文件夹</span><input id="mvFolder" value="' + EI.esc(file.folder || '') + '" placeholder="例如 合同/2026"></label>',
      actions: [{ label: '取消' }, { label: '移动', primary: true, keep: true, onClick: function (root) {
        var project = root.querySelector('#mvProject').value || null;
        var folder = root.querySelector('#mvFolder').value.trim();
        EI.api('/api/library/files/' + file.id + '/move', { method: 'POST', body: { project: project, folder: folder } })
          .then(function () { EI.closeSheet(); EI.toast('已移动', 'good'); refresh(); })
          .catch(function (error) { EI.toast(error.message, 'bad'); });
        return false;
      } }]
    });
  }

  function removeFile(file) {
    EI.confirm({ title: '移入回收站', text: '「' + file.name + '」会移到回收站，仍占用空间，可随时恢复。', danger: true, ok: '移入回收站' }).then(function () {
      EI.api('/api/library/files/' + file.id, { method: 'DELETE' })
        .then(function () { EI.toast('已移入回收站', 'good'); refresh(); })
        .catch(function (error) { EI.toast(error.message, 'bad'); });
    });
  }

  function restoreFile(file) {
    EI.api('/api/library/files/' + file.id + '/restore', { method: 'POST' })
      .then(function () { EI.toast('已恢复', 'good'); refresh(); })
      .catch(function (error) { EI.toast(error.message, 'bad'); });
  }

  function purgeFile(file) {
    EI.confirm({ title: '彻底删除', text: '「' + file.name + '」及其解析结果会被永久删除，无法恢复。', danger: true, ok: '永久删除' }).then(function () {
      EI.api('/api/library/files/' + file.id + '/purge', { method: 'DELETE' })
        .then(function () { EI.toast('已永久删除', 'good'); refresh(); })
        .catch(function (error) { EI.toast(error.message, 'bad'); });
    });
  }

  function trashActions(file) {
    EI.sheet({
      title: file.name,
      body: '<div class="rows"><button class="row" data-t="restore">恢复到资料库</button><button class="row danger" data-t="purge">彻底删除</button></div>',
      onMount: function (root) {
        root.querySelectorAll('[data-t]').forEach(function (node) {
          node.addEventListener('click', function () {
            var action = node.dataset.t;
            EI.closeSheet();
            if (action === 'restore') restoreFile(file);
            else purgeFile(file);
          });
        });
      }
    });
  }

  function uploadOne(file, target) {
    var row = document.createElement('div');
    row.className = 'item uploading';
    row.innerHTML = '<span class="icon">' + EI.icon(EI.iconFor('.' + (file.name.split('.').pop() || '').toLowerCase())) + '</span>' +
      '<span class="meta"><b class="name">' + EI.esc(file.name) + '</b><span>等待上传 · ' + EI.fmt.bytes(file.size) + '</span></span>' +
      '<span class="tail"><span class="bar"><i style="width:0"></i></span></span>';
    var box = document.getElementById('libList');
    box.insertBefore(row, box.firstChild);
    var label = row.querySelector('.meta span');
    var bar = row.querySelector('.bar i');
    return new Promise(function (resolve) {
      var query = '?name=' + encodeURIComponent(file.name) + '&folder=' + encodeURIComponent(target.folder || '') + (target.project ? '&project=' + encodeURIComponent(target.project) : '');
      var xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/library/upload' + query);
      xhr.upload.addEventListener('progress', function (event) {
        if (!event.lengthComputable) return;
        var percent = Math.round(event.loaded / event.total * 100);
        bar.style.width = percent + '%';
        label.textContent = '上传中 ' + percent + '% · ' + EI.fmt.bytes(event.total);
      });
      xhr.addEventListener('load', function () {
        var data = {};
        try { data = JSON.parse(xhr.responseText); } catch (error) { data = {}; }
        if (xhr.status >= 200 && xhr.status < 300 && data.ok) {
          row.classList.remove('uploading');
          bar.style.width = '100%';
          label.textContent = '上传完成，开始解析';
          EI.api('/api/library/files/' + data.id + '/parse', { method: 'POST' }).catch(function () {});
          resolve(true);
        } else {
          row.remove();
          EI.toast(file.name + '：' + (data.error || ('上传失败 ' + xhr.status)), 'bad');
          resolve(false);
        }
      });
      xhr.addEventListener('error', function () { row.remove(); EI.toast(file.name + '：网络中断', 'bad'); resolve(false); });
      xhr.send(file);
    });
  }

  function handleFiles(fileList) {
    var items = Array.prototype.slice.call(fileList || []);
    if (!items.length) return;
    var target = { project: state.tab === 'files' ? state.project : '', folder: state.tab === 'files' ? state.folder : '' };
    var chain = Promise.resolve();
    items.forEach(function (file) {
      chain = chain.then(function () { return uploadOne(file, target); });
    });
    chain.then(function () { refresh(); });
  }

  function projectById(id) {
    return state.projects.filter(function (project) { return project.id === id; })[0] || null;
  }

  function openEditProject(project) {
    if (!project) return;
    EI.sheet({
      title: '改名与说明',
      body: '<label class="field"><span>项目名称</span><input id="epName" maxlength="80" value="' + EI.esc(project.name) + '"></label>' +
        '<label class="field"><span>说明</span><textarea id="epDesc" rows="3" maxlength="1000">' + EI.esc(project.description || '') + '</textarea></label>',
      actions: [{ label: '取消' }, { label: '保存', primary: true, keep: true, onClick: function (root) {
        var name = root.querySelector('#epName').value.trim();
        if (!name) { EI.toast('请填写项目名称', 'bad'); return false; }
        var description = root.querySelector('#epDesc').value.trim();
        EI.api('/api/library/projects/' + project.id, { method: 'POST', body: { name: name, description: description } })
          .then(function () { EI.closeSheet(); EI.toast('项目已更新', 'good'); refresh(); })
          .catch(function (error) { EI.toast(error.message, 'bad'); });
        return false;
      } }]
    });
  }

  function deleteProject(project) {
    if (!project) return;
    EI.confirm({ title: '删除项目', text: '「' + project.name + '」会被删除，里面的 ' + project.fileCount + ' 个文件只是移出项目，不会从资料库删除。', danger: true, ok: '删除项目' }).then(function (ok) {
      if (!ok) return;
      EI.api('/api/library/projects/' + project.id, { method: 'DELETE' })
        .then(function () {
          if (state.project === project.id) { state.project = null; state.folder = ''; }
          EI.toast('项目已删除', 'good');
          refresh();
        })
        .catch(function (error) { EI.toast(error.message, 'bad'); });
    });
  }

  function retryParse(id) {
    EI.api('/api/library/files/' + id + '/parse', { method: 'POST' })
      .then(function () { EI.toast('已重新排队解析', 'ok'); refresh(); })
      .catch(function (error) { EI.toast(error.message, 'bad'); });
  }

  function purgeTrash() {
    EI.confirm({ title: '清空回收站', text: '回收站里的文件会连同解析结果与批注一起永久删除，无法恢复。', danger: true, ok: '清空' }).then(function (ok) {
      if (!ok) return;
      EI.api('/api/library/trash', { method: 'DELETE' })
        .then(function (data) { EI.toast('已清空 ' + (data.purged || 0) + ' 个文件', 'ok'); refresh(); })
        .catch(function (error) { EI.toast(error.message, 'bad'); });
    });
  }

  function openNewProject() {
    EI.sheet({
      title: '新建项目',
      body: '<label class="field"><span>项目名称</span><input id="npName" maxlength="80" placeholder="例如 家庭资料"></label>' +
        '<label class="field"><span>说明（可选）</span><textarea id="npDesc" rows="3" maxlength="1000" placeholder="这个项目放什么"></textarea></label>',
      actions: [{ label: '取消' }, { label: '创建', primary: true, keep: true, onClick: function (root) {
        var name = root.querySelector('#npName').value.trim();
        if (!name) { EI.toast('请填写项目名称', 'bad'); return false; }
        var description = root.querySelector('#npDesc').value.trim();
        EI.api('/api/library/projects', { method: 'POST', body: { name: name, description: description } })
          .then(function () { EI.closeSheet(); setTab('projects'); EI.toast('项目已创建', 'good'); refresh(); })
          .catch(function (error) { EI.toast(error.message, 'bad'); });
        return false;
      } }]
    });
  }

  function setTab(tab) {
    state.tab = tab;
    if (tab === 'inbox') { state.project = ''; state.folder = ''; }
    document.querySelectorAll('#libTabs button').forEach(function (node) {
      node.classList.toggle('active', node.dataset.tab === tab);
    });
    var grid = document.getElementById('libProjectGrid');
    if (tab === 'projects') { grid.hidden = false; } else { grid.hidden = true; grid.innerHTML = ''; }
    renderBooks();
    renderList();
  }

  function showAI(q) {
    EI.toast('正在检索并生成只读分析…', 'ok');
    EI.api('/api/ai/analyze', { method: 'POST', body: { q: q } })
      .then(function (data) {
        if (!data || !data.ok) throw new Error((data && data.error) || 'AI 分析失败');
        var cites = (data.citations || []).map(function (c) {
          return '<li><b>[' + c.n + ']</b> ' + EI.esc(c.title) + ' <span class="small muted">' + EI.esc(c.type === 'archive' ? '归档' : '书库') + '</span></li>';
        }).join('');
        EI.sheet({
          title: '✦ AI 只读分析',
          body: '<div style="max-height:60vh;overflow:auto;padding-right:4px">' +
            '<p class="small muted" style="margin:0 0 10px">基于 ' + (data.docCount || 0) + ' 篇命中资料 · ' + EI.esc(data.model || 'DeepSeek') + ' · 只给分析与建议，不写归档库</p>' +
            '<pre style="white-space:pre-wrap;word-break:break-word;font:inherit;line-height:1.75;margin:0">' + EI.esc(data.answer || '') + '</pre>' +
            (cites ? '<div style="margin-top:16px"><div class="small muted" style="margin-bottom:6px">引用资料</div><ul style="margin:0;padding-left:18px;line-height:1.7">' + cites + '</ul></div>' : '') +
            '</div>',
          onMount: function (root) {
            var bar = document.createElement('div');
            bar.style.cssText = 'display:flex;gap:8px;margin-top:16px';
            bar.innerHTML = '<button class="btn btn-sm" data-copy-ai>复制分析</button>';
            root.appendChild(bar);
            bar.querySelector('[data-copy-ai]').addEventListener('click', function () {
              copyText(data.answer || '').then(function () { EI.toast('已复制分析', 'good'); })
                .catch(function (error) { EI.toast(error.message, 'bad'); });
            });
          }
        });
      })
      .catch(function (error) { EI.toast(error.message || 'AI 分析失败', 'bad'); });
  }

  function searchContent(q) {
    var panel = document.getElementById('libSearchPanel');
    renderBooks();
    if (!q) { panel.hidden = true; panel.innerHTML = ''; return; }
    var scoped = !!(state.project || state.folder);
    var url = scoped
      ? '/api/library/search?q=' + encodeURIComponent(q) + (state.project ? '&project=' + encodeURIComponent(state.project) : '') + (state.folder ? '&folder=' + encodeURIComponent(state.folder) : '')
      : '/api/search?q=' + encodeURIComponent(q);
    EI.api(url)
      .then(function (data) {
        var items = (data.results || []).slice(0, 30);
        panel.hidden = false;
        if (!items.length) { panel.innerHTML = '<div class="empty small">' + (scoped ? '正文中' : '全库中') + '没有匹配「' + EI.esc(q) + '」的内容</div>'; return; }
        var labels = { document: '文件', archive: '档案', book: '书', chat: '会话' };
        var exportButton = scoped ? '' : '<button class="btn btn-sm btn-ghost" data-export-search>导出</button>';
        var aiButton = scoped ? '' : '<button class="btn btn-sm btn-primary" data-ai-search>✦ AI 分析</button>';
        panel.innerHTML = '<div class="panel-head"><b>' + (scoped ? '正文命中' : '全库命中') + ' ' + items.length + ' 处</b><span class="small muted">' + (scoped ? '来自已解析文档' : '文件 + 档案 + 书库') + '</span>' + aiButton + exportButton + '</div>' +
          items.map(function (item) {
            var title = EI.esc(item.title || '未命名') + ' <span class="small muted">' + (labels[item.type] || '结果') + '</span>';
            var body = '<p>' + EI.esc(item.excerpt || '') + '</p>';
            if (item.type === 'document' && item.id) {
              return '<div class="hit"><a href="#" data-hit="' + EI.esc(item.id) + '">' + title + '</a>' + body + '</div>';
            }
            return '<div class="hit"><a href="' + EI.esc(item.url || '#') + '" target="_blank" rel="noopener">' + title + '</a>' + body + '</div>';
          }).join('');
        var exportNode = panel.querySelector('[data-export-search]');
        if (exportNode) exportNode.addEventListener('click', function () {
          location.href = '/api/search/export?q=' + encodeURIComponent(q) + '&format=md';
        });
        var aiNode = panel.querySelector('[data-ai-search]');
        if (aiNode) aiNode.addEventListener('click', function () { showAI(q); });
      })
      .catch(function (error) { panel.hidden = false; panel.innerHTML = '<div class="empty small">' + EI.esc(error.message) + '</div>'; });
  }

  EI.pages.library = {
    mount: function () {
      document.getElementById('libTabs').addEventListener('click', function (event) {
        var node = event.target.closest('[data-tab]');
        if (node) setTab(node.dataset.tab);
      });
      var input = document.getElementById('libSearch');
      input.addEventListener('input', function () {
        state.q = input.value;
        renderList();
        clearTimeout(state.searchTimer);
        state.searchTimer = setTimeout(function () { searchContent(state.q.trim()); }, 320);
      });
      document.getElementById('libUpload').addEventListener('click', function () {
        document.getElementById('fileInput').click();
      });
      document.getElementById('fileInput').addEventListener('change', function (event) {
        handleFiles(event.target.files);
        event.target.value = '';
      });
      document.getElementById('libNewProject').addEventListener('click', openNewProject);
      document.getElementById('libList').addEventListener('click', function (event) {
        var row = event.target.closest('[data-id]');
        var file = row ? (state.files.concat(state.trash)).filter(function (item) { return item.id === row.dataset.id; })[0] : null;
        if (event.target.closest('[data-empty-upload]')) { document.getElementById('fileInput').click(); return; }
        if (event.target.closest('[data-purge-trash]')) { purgeTrash(); return; }
        var retry = event.target.closest('[data-retry]');
        if (retry) { retryParse(retry.dataset.retry); return; }
        if (event.target.closest('[data-new-project]')) { openNewProject(); return; }
        if (!file) return;
        var act = event.target.closest('[data-act]');
        if (event.target.closest('[data-open]')) { event.preventDefault(); if (state.tab === 'trash') trashActions(file); else EI.reader.open(file.id); return; }
        if (act) {
          event.preventDefault();
          if (act.dataset.act === 'more') openMore(file);
          else trashActions(file);
        }
      });
      document.getElementById('libProjectGrid').addEventListener('click', function (event) {
        var edit = event.target.closest('[data-edit-project]');
        var del = event.target.closest('[data-del-project]');
        if (edit) { event.preventDefault(); openEditProject(projectById(edit.dataset.editProject)); return; }
        if (del) { event.preventDefault(); deleteProject(projectById(del.dataset.delProject)); return; }
        var open = event.target.closest('[data-open-project]');
        var card = event.target.closest('[data-project]');
        if (open) {
          state.project = open.dataset.openProject;
          state.folder = '';
          setTab('files');
          renderList();
          return;
        }
        if (card && !event.target.closest('button')) {
          state.project = card.dataset.project;
          state.folder = '';
          setTab('files');
          renderList();
        }
      });
      document.getElementById('libSearchPanel').addEventListener('click', function (event) {
        var hit = event.target.closest('[data-hit]');
        if (hit) { event.preventDefault(); EI.reader.open(hit.dataset.hit); }
      });
      var drop = document.getElementById('page-library');
      ['dragover', 'dragenter'].forEach(function (type) {
        drop.addEventListener(type, function (event) { event.preventDefault(); drop.classList.add('dragging'); });
      });
      ['dragleave', 'drop'].forEach(function (type) {
        drop.addEventListener(type, function (event) { event.preventDefault(); if (type === 'dragleave' && event.target !== drop) return; drop.classList.remove('dragging'); });
      });
      drop.addEventListener('drop', function (event) {
        if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length) {
          setTab('files');
          handleFiles(event.dataTransfer.files);
        }
      });
      refresh();
      var sharedFile = '';
      try { sharedFile = new URLSearchParams(location.search).get('file') || ''; } catch (e) {}
      if (sharedFile) setTimeout(function () { EI.reader.open(sharedFile); }, 150);
      if (state.project) renderList();
    },
    openProject: function (id) { state.project = id; setTab('files'); renderList(); },
    refresh: refresh
  };
})();
