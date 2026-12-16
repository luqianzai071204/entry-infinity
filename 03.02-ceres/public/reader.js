/* Entry Infinity · reader.js — 阅读器：PDF（pdf.js 本地渲染）、文本/Office（markdown 渲染）、电子书（书库阅读器） */
(function () {
  'use strict';
  var EI = window.EI;
  var root, body, titleEl, metaEl, modesEl, progressEl, downloadEl, openEl, backEl, aiEl, notesEl, noteCountEl;
  var current = null;   // {id, file, kind, page, percent, total, notes}
  var pdfDoc = null;
  var pdfjs = null;
  var scale = 1;
  var saveTimer = 0;
  var observer = null;
  var pdfPages = [];
  var renderQueue = [];
  var rendering = false;
  var textLabel = '';

  function ensurePdfjs() {
    if (pdfjs) return Promise.resolve(pdfjs);
    return import('/vendor/pdfjs/pdf.min.mjs').then(function (mod) {
      var lib = mod.default || mod;
      lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
      pdfjs = lib;
      return lib;
    });
  }

  function setMeta(text) { metaEl.textContent = text; }

  function setProgress(percent) {
    progressEl.style.width = Math.max(0, Math.min(100, percent || 0)) + '%';
  }

  function save(force) {
    if (!current || !current.id || current.kind === 'book') return;
    if (current.dirty === false && !force) return;
    var payload = { position: { page: current.page || null, percent: Number((current.percent || 0).toFixed(4)), anchor: null } };
    current.dirty = false;
    EI.api('/api/library/reading/' + current.id, { method: 'PUT', body: payload }).catch(function () { current.dirty = true; });
  }

  function scheduleSave() {
    current.dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { save(); }, 1200);
  }

  function close() {
    if (!root.classList.contains('open')) return;
    save(true);
    root.classList.remove('open');
    document.body.classList.remove('reading');
    body.innerHTML = '';
    if (observer) { observer.disconnect(); observer = null; }
    if (pdfDoc) { try { pdfDoc.destroy(); } catch (e) {} pdfDoc = null; }
    pdfPages = [];
    restoring = null;
    clearTimeout(restoreTimer);
    current = null;
    if (location.hash.indexOf('#read=') === 0) history.replaceState(null, '', location.pathname + location.search);
    if (EI.pages.overview && EI.pages.overview.refresh) EI.pages.overview.refresh();
  }
  EI.reader = EI.reader || {};
  EI.reader.close = close;

  function openShell(title, meta) {
    root.classList.add('open');
    document.body.classList.add('reading');
    titleEl.textContent = title;
    setMeta(meta || '');
    setProgress(0);
    modesEl.innerHTML = '';
    body.innerHTML = '<div class="reader-loading">正在打开…</div>';
    body.scrollTop = 0;
  }

  function fail(message) {
    body.innerHTML = '<div class="empty"><b>打不开这个文件</b><span>' + EI.esc(message) + '</span></div>';
  }

  /* ---------- PDF ---------- */
  function pageFromScroll() {
    if (!pdfPages.length) return current.page || 1;
    var center = body.scrollTop + body.clientHeight * 0.45;
    for (var i = 0; i < pdfPages.length; i++) {
      var node = pdfPages[i].node;
      if (node.offsetTop + node.offsetHeight > center) return pdfPages[i].number;
    }
    return pdfPages[pdfPages.length - 1].number;
  }

  // Page nodes start as 320px placeholders and grow once rendered, so a single
  // scrollTop assignment lands on the wrong page. Keep re-anchoring until layout settles,
  // and ignore scroll events meanwhile so they do not overwrite the saved position.
  var restoring = null;
  var restoreTimer = 0;

  function endRestore() {
    if (!restoring) return;
    restoring = null;
    clearTimeout(restoreTimer);
    body.removeEventListener('touchstart', endRestore);
    body.removeEventListener('wheel', endRestore);
    scrollHandler();
  }

  function anchorRestore() {
    if (!restoring) return;
    var want = Math.max(0, restoring.offsetTop - 8);
    if (Math.abs(body.scrollTop - want) > 2) body.scrollTop = want;
    requestAnimationFrame(anchorRestore);
  }

  function beginRestore(node) {
    restoring = node;
    clearTimeout(restoreTimer);
    body.addEventListener('touchstart', endRestore, { passive: true });
    body.addEventListener('wheel', endRestore, { passive: true });
    restoreTimer = setTimeout(endRestore, 5000);
    anchorRestore();
  }

  function scrollHandler() {
    if (!current) return;
    var max = body.scrollHeight - body.clientHeight;
    if (current.kind === 'pdf') {
      if (restoring) return;
      current.percent = max > 0 ? body.scrollTop / max : 0;
      setProgress(current.percent * 100);
      if (current.total) {
        current.page = pageFromScroll();
        setMeta('第 ' + current.page + ' / ' + current.total + ' 页 · ' + Math.round(current.percent * 100) + '% · 位置已自动记忆');
      }
      scheduleSave();
      return;
    }
    if (current.kind === 'text') {
      current.percent = max > 0 ? body.scrollTop / max : 0;
      setProgress(current.percent * 100);
      setMeta((textLabel || '文本') + ' · ' + Math.round(current.percent * 100) + '% · 位置已自动记忆');
      scheduleSave();
    }
  }

  function applyScrollListener() {
    body.removeEventListener('scroll', scrollHandler);
    body.addEventListener('scroll', scrollHandler, { passive: true });
  }

  function renderPdfPage(entry) {
    if (entry.rendered) return Promise.resolve();
    entry.rendered = true;
    return pdfDoc.getPage(entry.number).then(function (page) {
      var viewport = page.getViewport({ scale: 1 });
      var width = Math.min(body.clientWidth - 32, 900);
      var ratio = Math.min(2, window.devicePixelRatio || 1);
      var fit = (width * scale) / viewport.width;
      var scaled = page.getViewport({ scale: fit });
      var canvas = document.createElement('canvas');
      canvas.width = Math.floor(scaled.width * ratio);
      canvas.height = Math.floor(scaled.height * ratio);
      canvas.style.width = Math.floor(scaled.width) + 'px';
      canvas.style.height = Math.floor(scaled.height) + 'px';
      entry.node.innerHTML = '';
      entry.node.appendChild(canvas);
      var context = canvas.getContext('2d');
      context.scale(ratio, ratio);
      return page.render({ canvasContext: context, viewport: scaled }).promise;
    }).catch(function (error) {
      entry.node.innerHTML = '<div class="empty small">第 ' + entry.number + ' 页渲染失败：' + EI.esc(error.message) + '</div>';
    });
  }

  function pumpQueue() {
    if (rendering || !renderQueue.length) return;
    rendering = true;
    var entry = renderQueue.shift();
    renderPdfPage(entry).then(function () { rendering = false; pumpQueue(); }, function () { rendering = false; pumpQueue(); });
  }

  function openPdf(file, state) {
    return ensurePdfjs().then(function (lib) {
      return lib.getDocument({ url: '/api/library/files/' + file.id + '/raw', cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/' }).promise;
    }).then(function (doc) {
      pdfDoc = doc;
      current.total = doc.numPages;
      body.innerHTML = '';
      var pages = [];
      for (var i = 1; i <= doc.numPages; i++) {
        var node = document.createElement('div');
        node.className = 'rpage';
        node.dataset.page = String(i);
        node.style.minHeight = '320px';
        body.appendChild(node);
        pages.push({ number: i, node: node });
      }
      pdfPages = pages;
      observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (item) {
          if (!item.isIntersecting) return;
          renderQueue.push(pages[Number(item.target.dataset.page) - 1]);
          pumpQueue();
        });
      }, { root: body, rootMargin: '300px 0px' });
      pages.forEach(function (entry, index) {
        observer.observe(entry.node);
        return index;
      });
      applyScrollListener();
      modesEl.innerHTML = '<button class="btn btn-sm" data-zoom="-">−</button><span class="small muted" id="zoomLabel">100%</span><button class="btn btn-sm" data-zoom="+">＋</button>';
      modesEl.querySelectorAll('[data-zoom]').forEach(function (node) {
        node.addEventListener('click', function () {
          scale = Math.max(0.5, Math.min(2.5, scale + (node.dataset.zoom === '+' ? 0.15 : -0.15)));
          document.getElementById('zoomLabel').textContent = Math.round(scale * 100) + '%';
          var keep = current.percent;
          pages.forEach(function (entry) { entry.rendered = false; });
          renderQueue = pages.slice();
          pumpQueue();
          setTimeout(function () { body.scrollTop = keep * (body.scrollHeight - body.clientHeight); }, 120);
        });
      });
      var target = state && state.page ? Math.min(doc.numPages, Math.max(1, Number(state.page))) : 1;
      current.page = target;
      setTimeout(function () {
        if (state && (state.page || state.percent)) {
          renderQueue.push(pages[target - 1]);
          pumpQueue();
          beginRestore(pages[target - 1].node);
        }
        scrollHandler();
      }, 80);
      setMeta((state && state.page ? '回到第 ' + target + ' 页' : '共 ' + doc.numPages + ' 页') + ' · 位置已自动记忆');
    }).catch(function (error) {
      body.innerHTML = '<div class="empty"><b>PDF 渲染失败</b><span>' + EI.esc(error.message) + '</span>' +
        '<a class="btn" href="/api/library/files/' + file.id + '/download">下载后本地阅读</a></div>';
    });
  }

  /* ---------- 文本 / Office ---------- */
  function setFontModes(node) {
    if (!node) return;
    var fontSize = Number(EI.prefs.all().readerFont) || 17;
    node.style.fontSize = fontSize + 'px';
    modesEl.innerHTML = '<button class="btn btn-sm" data-font="-">A−</button><span class="small muted" id="fontLabel">' + fontSize + '</span><button class="btn btn-sm" data-font="+">A＋</button>';
    modesEl.querySelectorAll('[data-font]').forEach(function (button) {
      button.addEventListener('click', function () {
        fontSize = Math.max(13, Math.min(28, fontSize + (button.dataset.font === '+' ? 1 : -1)));
        node.style.fontSize = fontSize + 'px';
        document.getElementById('fontLabel').textContent = fontSize + 'px';
        EI.prefs.set({ readerFont: fontSize });
      });
    });
  }

  function openText(file, state) {
    var textUrl = '/api/library/files/' + file.id + '/text';
    return fetch(textUrl, { credentials: 'same-origin' }).then(function (response) {
      if (!response.ok) throw new Error(response.status === 409 ? '这个文件还没有解析完成，稍后重试' : '读取失败 ' + response.status);
      return response.text();
    }).then(function (text) {
      var plain = /^\.(txt|log|ini|conf)$/i.test(file.ext || '');
      var html = plain ? '<div class="plain">' + EI.esc(text) + '</div>' : EI.md(text);
      body.innerHTML = '<article class="rtext">' + html + '</article>';
      setFontModes(body.querySelector('.rtext'));
      applyScrollListener();
      current.percent = state && state.percent ? Number(state.percent) : 0;
      var max = body.scrollHeight - body.clientHeight;
      if (max > 0) body.scrollTop = current.percent * max;
      setProgress(current.percent * 100);
      textLabel = file.parse_state === 'ready' ? '文本已就绪' : '纯文本';
      setMeta(textLabel + ' · ' + Math.round(current.percent * 100) + '% · 位置已自动记忆');
      scrollHandler();
    }).catch(function (error) { openRawText(file, state, error); });
  }

  var RAW_TEXT_EXT = /^\.(txt|log|md|markdown|csv|json|ini|conf|html|htm|ya?ml)$/i;

  /* 解析未完成或失败时，纯文本类文件直接读原文，不让用户卡在“打不开”。 */
  function openRawText(file, state, cause) {
    if (!RAW_TEXT_EXT.test(file.ext || '')) { fail(cause && cause.message ? cause.message : '这个文件暂时打不开'); return; }
    fetch('/api/library/files/' + file.id + '/raw', { credentials: 'same-origin' }).then(function (response) {
      if (!response.ok) throw new Error((cause && cause.message) || ('读取失败 ' + response.status));
      return response.text();
    }).then(function (text) {
      body.innerHTML = '<div class="plain">' + EI.esc(text) + '</div>';
      setFontModes(body.querySelector('.plain'));
      applyScrollListener();
      current.percent = state && state.percent ? Number(state.percent) : 0;
      var max = body.scrollHeight - body.clientHeight;
      if (max > 0) body.scrollTop = current.percent * max;
      textLabel = '原文直读' + (file.parse_state === 'failed' ? '（解析失败，未做全文索引）' : '');
      setMeta(textLabel + ' · ' + Math.round(current.percent * 100) + '% · 位置已自动记忆');
      scrollHandler();
    }).catch(function (error) { fail(error.message); });
  }

  /* ---------- 入口 ---------- */
  function open(id) {
    if (!id) return;
    openShell('读取中…', '');
    EI.api('/api/library/files/' + id).then(function (data) {
      var file = data.file;
      if (!file) throw new Error('文件不存在');
      if (file.size > 60 * 1024 * 1024 && /^\.[a-z]+$/.test(file.ext || '')) { /* 大文件仍尝试，PDF 用范围请求 */ }
      current = { id: id, file: file, kind: '', page: null, percent: 0, total: 0 };
      openShell(file.name, '正在读取位置…');
      downloadEl.href = '/api/library/files/' + id + '/download';
      openEl.href = file.ext === '.pdf' ? '/api/library/files/' + id + '/raw' : '/api/library/files/' + id + '/text';
      openEl.hidden = false;
      if (aiEl) aiEl.hidden = false;
      if (notesEl) notesEl.hidden = false;
      loadNotes(id);
      return EI.api('/api/library/reading/' + id).then(function (pos) {
        var state = pos && pos.state ? pos.state : null;
        var ext = String(file.ext || '').toLowerCase();
        var textable = ['.md', '.markdown', '.txt', '.log', '.csv', '.json', '.html', '.htm', '.docx', '.pptx', '.xlsx', '.xls', '.epub'];
        if (ext === '.pdf') {
          current.kind = 'pdf';
          setMeta('正在载入 PDF…');
          return openPdf(file, state);
        }
        if (textable.indexOf(ext) >= 0 || file.parse_state === 'ready') {
          current.kind = 'text';
          setMeta('正在载入文本…');
          return openText(file, state);
        }
        body.innerHTML = '<div class="empty"><b>这种格式暂不支持在线阅读</b><span>可以下载后本地打开，或联系管理员加入解析支持。</span>' +
          '<a class="btn btn-primary" href="/api/library/files/' + id + '/download">下载原文件</a></div>';
      });
    }).catch(function (error) {
      fail(error.message);
    });
  }

  function openBook(url, title, author) {
    openShell(title || '电子书', author || '书库阅读器');
    current = { kind: 'book', id: null };
    downloadEl.hidden = true;
    openEl.hidden = true;
    modesEl.innerHTML = '';
    if (aiEl) aiEl.hidden = true;
    if (notesEl) notesEl.hidden = true;
    setNoteCount(0);
    body.innerHTML = '<iframe class="rbook" src="' + EI.esc(url) + '" title="' + EI.esc(title || '电子书') + '"></iframe>';
    setMeta('由书库阅读器提供 · 阅读进度由书库保存');
  }

  /* ---------- 批注：摘录 + 文字，锚定当前页码与进度 ---------- */
  function noteAnchor() {
    return { page: current && current.page ? current.page : null, percent: current ? Number(current.percent) || 0 : 0 };
  }

  function selectionQuote() {
    var selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return '';
    var range = selection.getRangeAt(0);
    if (!body.contains(range.commonAncestorContainer)) return '';
    return String(selection.toString() || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  }

  function setNoteCount(total) {
    if (noteCountEl) noteCountEl.textContent = total > 0 ? String(total) : '';
  }

  function loadNotes(id) {
    if (current) current.notes = [];
    setNoteCount(0);
    return EI.api('/api/library/annotations/' + id).then(function (data) {
      if (current && current.id === id) current.notes = data.items || [];
      setNoteCount((current && current.notes ? current.notes.length : 0));
    }).catch(function () { /* 批注不可用不影响阅读 */ });
  }

  function noteWhere(item) {
    var parts = [];
    if (item.page) parts.push('第 ' + item.page + ' 页');
    if (Number(item.percent) > 0) parts.push(Math.round(Number(item.percent) * 100) + '%');
    return parts.join(' · ') || '位置未记录';
  }

  function jumpToPage(page) {
    var no = Number(page) || 0;
    if (!pdfPages || !pdfPages[no - 1]) { EI.toast('没有第 ' + no + ' 页', 'warn'); return; }
    var entry = pdfPages[no - 1];
    renderQueue.push(entry);
    pumpQueue();
    beginRestore(entry.node);
  }

  function resolveDestPage(dest) {
    var resolved = typeof dest === 'string' ? pdfDoc.getDestination(dest) : Promise.resolve(dest);
    return Promise.resolve(resolved).then(function (arr) {
      if (!arr || !arr.length) return 1;
      var ref = arr[0];
      if (typeof ref === 'number') return ref + 1;
      return pdfDoc.getPageIndex(ref).then(function (index) { return index + 1; });
    }).catch(function () { return 1; });
  }

  /* 阅读工具：目录、文内查找、批注导出。集中在一个入口，避免移动端头部按钮溢出。 */
  function openTools() {
    if (!current || !current.id || current.kind === 'book') { EI.toast('图书请用书库阅读器的工具', 'warn'); return; }
    var isPdf = current.file && current.file.ext === '.pdf';
    var row = function (key, title, desc, label) {
      return '<div class="row" style="align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)">' +
        '<span class="grow"><b>' + title + '</b><span class="small muted" style="display:block">' + desc + '</span></span>' +
        '<button class="btn btn-sm" data-tool="' + key + '">' + label + '</button></div>';
    };
    EI.sheet({
      title: '阅读工具',
      desc: isPdf ? 'PDF：目录、文内查找、批注导出。' : '当前文件：文内查找（近似定位）与批注导出。',
      body: '<div class="rows">' +
        row('toc', '目录', isPdf ? '按 PDF 书签跳转' : '仅 PDF 支持目录', '打开') +
        row('find', '文内查找', isPdf ? '在前 120 页正文里查找' : '在当前文本里查找', '查找') +
        row('export', '导出批注', '导出为 Markdown 文件', '导出') + '</div>',
      actions: [{ label: '关闭' }],
      onMount: function (el) {
        el.querySelectorAll('[data-tool]').forEach(function (node) {
          node.addEventListener('click', function () {
            var key = node.dataset.tool;
            EI.closeSheet();
            if (key === 'toc') openToc();
            else if (key === 'find') openFind();
            else exportNotes();
          });
        });
      }
    });
  }

  function openToc() {
    if (!current.file || current.file.ext !== '.pdf' || !pdfDoc) { EI.toast('这个文件没有可用的 PDF 目录', 'warn'); return; }
    pdfDoc.getOutline().then(function (outline) {
      if (!outline || !outline.length) { EI.toast('这个 PDF 没有目录书签', 'warn'); return; }
      var flat = [];
      (function walk(items, depth) {
        (items || []).forEach(function (item) {
          flat.push({ title: item.title || '（无标题）', dest: item.dest, depth: depth });
          if (item.items && item.items.length) walk(item.items, depth + 1);
        });
      })(outline, 0);
      var rows = flat.map(function (item, index) {
        return '<div class="row" data-toc="' + index + '" style="cursor:pointer;padding:8px 0;border-bottom:1px solid var(--line)">' +
          '<span class="grow" style="padding-left:' + (item.depth * 14) + 'px">' + EI.esc(item.title) + '</span></div>';
      }).join('');
      EI.sheet({
        title: '目录 · ' + flat.length + ' 项',
        body: '<div class="rows">' + rows + '</div>',
        actions: [{ label: '关闭' }],
        onMount: function (el) {
          el.querySelectorAll('[data-toc]').forEach(function (node) {
            node.addEventListener('click', function () {
              var item = flat[Number(node.dataset.toc)];
              resolveDestPage(item.dest).then(function (page) { EI.closeSheet(); jumpToPage(page); }).catch(function () { EI.closeSheet(); });
            });
          });
        }
      });
    }).catch(function () { EI.toast('读取目录失败', 'bad'); });
  }

  function openFind() {
    if (!current || !current.id) return;
    EI.sheet({
      title: '文内查找',
      desc: current.file && current.file.ext === '.pdf' ? '在前 120 页正文里查找关键词。' : '在当前文本里查找关键词。',
      fields: [{ name: 'q', label: '关键词', placeholder: '例如：备份、接口' }],
      okText: '查找',
      onOk: function (values) {
        var q = String(values.q || '').trim();
        if (!q) { EI.toast('请输入关键词', 'warn'); return false; }
        runFind(q);
        return true;
      }
    });
  }

  function findInPages(q, limitPages) {
    var needle = q.toLowerCase();
    var total = Math.min(limitPages, current.total || (pdfPages ? pdfPages.length : 0));
    var hits = [];
    var chain = Promise.resolve();
    for (var page = 1; page <= total; page++) {
      (function (no) {
        chain = chain.then(function () {
          return pdfDoc.getPage(no).then(function (p) { return p.getTextContent(); }).then(function (content) {
            var text = (content.items || []).map(function (item) { return item.str || ''; }).join(' ');
            var lower = text.toLowerCase();
            var at = lower.indexOf(needle);
            if (at >= 0) hits.push({ page: no, snippet: text.slice(Math.max(0, at - 30), at + needle.length + 40).replace(/\s+/g, ' ') });
          }).catch(function () { /* 单页失败不影响其它页 */ });
        });
      })(page);
    }
    return chain.then(function () { return hits; });
  }

  function runFind(q) {
    if (current.file && current.file.ext === '.pdf' && pdfDoc) {
      EI.toast('正在查找…', 'ok');
      findInPages(q, 120).then(function (hits) {
        if (!hits.length) { EI.toast('前 120 页里没有找到「' + q + '」', 'warn'); return; }
        var rows = hits.slice(0, 50).map(function (hit, index) {
          return '<div class="row" data-find="' + index + '" style="cursor:pointer;align-items:flex-start;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)">' +
            '<span class="grow"><b>第 ' + hit.page + ' 页</b><span class="small muted" style="display:block">' + EI.esc(hit.snippet) + '</span></span></div>';
        }).join('');
        EI.sheet({
          title: '找到 ' + hits.length + ' 处',
          body: '<div class="rows">' + rows + '</div>',
          actions: [{ label: '关闭' }],
          onMount: function (el) {
            el.querySelectorAll('[data-find]').forEach(function (node) {
              node.addEventListener('click', function () {
                var hit = hits[Number(node.dataset.find)];
                EI.closeSheet();
                jumpToPage(hit.page);
                EI.toast('已跳到第 ' + hit.page + ' 页', 'ok');
              });
            });
          }
        });
      });
      return;
    }
    var text = body.textContent || '';
    var at = text.toLowerCase().indexOf(q.toLowerCase());
    if (at < 0) { EI.toast('没有找到「' + q + '」', 'warn'); return; }
    var percent = text.length ? at / text.length : 0;
    var max = body.scrollHeight - body.clientHeight;
    if (max > 0) body.scrollTop = percent * max;
    EI.toast('已定位到约 ' + Math.round(percent * 100) + '% 处（文本为近似定位）', 'ok');
  }

  function exportNotes() {
    var notes = (current && current.notes) || [];
    if (!notes.length) { EI.toast('还没有批注可以导出', 'warn'); return; }
    var name = (current.file && current.file.name) || 'document';
    var lines = ['# 批注 · ' + name, '', '导出时间：' + new Date().toISOString(), ''];
    notes.slice().reverse().forEach(function (item) {
      var where = [];
      if (item.page) where.push('第 ' + item.page + ' 页');
      if (Number(item.percent) > 0) where.push(Math.round(Number(item.percent) * 100) + '%');
      lines.push('## ' + (where.join(' · ') || '位置未记录') + ' · ' + (item.created || ''));
      if (item.quote) lines.push('', '> ' + String(item.quote).replace(/\n/g, '\n> '));
      if (item.note) lines.push('', String(item.note));
      lines.push('', '---', '');
    });
    var text = lines.join('\n');
    try {
      var blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
      var link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = name.replace(/\.[^.]+$/, '') + '-annotations.md';
      document.body.appendChild(link);
      link.click();
      setTimeout(function () { URL.revokeObjectURL(link.href); link.remove(); }, 1500);
      EI.toast('已导出 ' + notes.length + ' 条批注', 'ok');
    } catch (error) {
      copyText(text).then(function () { EI.toast('下载不可用，已复制批注到剪贴板', 'ok'); }, function () { EI.toast('导出失败', 'bad'); });
    }
  }

  /* 点批注回到原位：PDF 优先按页码定位，其余按进度百分比定位。 */
  function jumpToNote(page, percent) {
    var p = Math.max(0, Math.min(1, Number(percent) || 0));
    var pageNo = Number(page) || 0;
    if (pageNo && current && current.file && current.file.ext === '.pdf' && pdfPages && pdfPages[pageNo - 1]) {
      var entry = pdfPages[pageNo - 1];
      renderQueue.push(entry);
      pumpQueue();
      beginRestore(entry.node);
      EI.toast('已回到第 ' + pageNo + ' 页', 'ok');
      return;
    }
    var max = body.scrollHeight - body.clientHeight;
    if (max > 0) body.scrollTop = p * max;
    EI.toast(p > 0 ? '已回到 ' + Math.round(p * 100) + '% 位置' : '已回到文首', 'ok');
  }

  function addNote(id, values) {
    var anchor = noteAnchor();
    var payload = { quote: values.quote || '', note: values.note || '', page: anchor.page, percent: anchor.percent };
    if (!payload.quote && !payload.note) { EI.toast('摘录或批注至少写一项', 'warn'); return Promise.resolve(true); }
    return EI.api('/api/library/annotations/' + id, { method: 'POST', body: payload }).then(function () {
      return loadNotes(id);
    }).then(function () { EI.toast('已添加批注', 'ok'); });
  }

  function deleteNote(fileId, noteId) {
    return EI.api('/api/library/annotations/note/' + noteId, { method: 'DELETE' }).then(function () {
      return loadNotes(fileId);
    }).then(function () { EI.toast('已删除批注', 'ok'); });
  }

  function openNotes() {
    if (!current || !current.id || current.kind === 'book') { EI.toast('图书的批注请在书库阅读器里写', 'warn'); return; }
    var id = current.id;
    var quote = selectionQuote();
    var list = current.notes || [];
    var rows = list.map(function (item) {
      return '<div class="row" style="align-items:flex-start;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)">' +
        '<div class="grow" data-note-jump="1" data-page="' + (item.page || '') + '" data-percent="' + (Number(item.percent) || 0) + '" style="cursor:pointer" title="点击回到摘录位置"><div class="small muted">' + EI.esc(noteWhere(item)) + ' · ' + EI.esc(EI.fmt.when(item.created)) + '</div>' +
        (item.quote ? '<div style="margin-top:4px">' + EI.esc(item.quote) + '</div>' : '') +
        (item.note ? '<div class="small" style="margin-top:4px">' + EI.esc(item.note) + '</div>' : '') + '</div>' +
        '<button class="btn btn-sm btn-ghost" data-del-note="' + EI.esc(item.id) + '">删除</button></div>';
    }).join('');
    EI.sheet({
      title: list.length ? '批注 · ' + list.length + ' 条' : '批注',
      desc: '摘录会带上当前页码与进度；图书请用书库阅读器批注。',
      body: rows ? '<div class="rows">' + rows + '</div>' : '<p class="small muted">还没有批注。选中正文再打开这里，摘录会自动填入。</p>',
      fields: [
        { name: 'quote', label: '摘录（可选）', type: 'textarea', rows: 3, value: quote, placeholder: '选中正文会自动填入，也可以手写' },
        { name: 'note', label: '批注', type: 'textarea', rows: 3, placeholder: '写下你的想法' }
      ],
      okText: '添加批注',
      onMount: function (el) {
        el.querySelectorAll('[data-note-jump]').forEach(function (node) {
          node.addEventListener('click', function () {
            EI.closeSheet();
            jumpToNote(node.dataset.page, node.dataset.percent);
          });
        });
        el.querySelectorAll('[data-del-note]').forEach(function (node) {
          node.addEventListener('click', function () {
            deleteNote(id, node.dataset.delNote).then(function () { EI.closeSheet(); openNotes(); });
          });
        });
      },
      onOk: function (values) { return addNote(id, values); }
    });
  }

  /* ---------- DSH context handoff ---------- */
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); resolve(); } catch (error) { reject(error); }
      document.body.removeChild(area);
    });
  }

  function collectExcerpt(limit) {
    if (!current) return Promise.resolve('');
    if (current.kind === 'text') {
      var node = body.querySelector('.rtext') || body.querySelector('.plain');
      return Promise.resolve(node ? String(node.innerText || '').slice(0, limit) : '');
    }
    var file = current.file;
    if (!file) return Promise.resolve('');
    if (current.kind === 'pdf' && pdfDoc) {
      var parts = [];
      var chain = Promise.resolve();
      var last = Math.min(3, pdfDoc.numPages || 1);
      for (var n = 1; n <= last; n += 1) {
        (function (pageNo) {
          chain = chain.then(function () {
            return pdfDoc.getPage(pageNo).then(function (page) { return page.getTextContent(); }).then(function (content) {
              parts.push(content.items.map(function (item) { return item.str; }).join(' '));
            });
          });
        })(n);
      }
      return chain.then(function () { return parts.join('\n\n').slice(0, limit); }).catch(function () { return ''; });
    }
    return fetch('/api/library/files/' + file.id + '/text').then(function (res) {
      if (!res.ok) throw new Error('no text');
      return res.text();
    }).catch(function () {
      return fetch('/api/library/files/' + file.id + '/raw').then(function (res) { return res.text(); });
    }).then(function (text) { return String(text || '').slice(0, limit); }).catch(function () { return ''; });
  }

  function buildPrompt(excerpt) {
    var file = (current && current.file) || {};
    var name = file.name || titleEl.textContent || '文档';
    var lines = ['我在 Web Infinity 里正在读这份文档，请基于它帮我分析。', ''];
    lines.push('标题：' + name);
    if (file.ext) lines.push('类型：' + String(file.ext).replace('.', '').toUpperCase());
    if (file.size) lines.push('大小：' + (file.size / 1024).toFixed(1) + ' KB');
    if (current && current.page) lines.push('当前页：第 ' + current.page + ' 页，约 ' + Math.round((current.percent || 0) * 100) + '%');
    if (file.id) lines.push('系统内原文链接：' + location.origin + '/api/library/files/' + file.id + '/text');
    lines.push('');
    lines.push(excerpt ? '正文节选：\n' + excerpt : '（未能取到正文，可让管理员导出文本后再分析）');
    return lines.join('\n');
  }

  function askAi() {
    if (!current || current.kind === 'book') return;
    var limit = 6000;
    EI.toast('正在整理文档内容…');
    collectExcerpt(limit).then(function (excerpt) {
      var prompt = buildPrompt(excerpt);
      EI.sheet({
        title: '交给 DSH 分析',
        desc: '提示词已带上标题、类型、位置和正文节选。复制后在 DSH 对话里粘贴即可，也可以在这里直接改。',
        fields: [{ name: 'prompt', type: 'textarea', label: '提示词', value: prompt }],
        okText: '复制提示词',
        cancelText: '关闭',
        onOk: function (values) {
          return copyText(values.prompt || prompt).then(function () {
            EI.toast('已复制，可在 DSH 中粘贴');
          }).catch(function () {
            EI.toast('复制失败，请长按文本框手动复制', 'bad');
          });
        }
      });
    }).catch(function () {
      EI.toast('整理失败，请重试', 'bad');
    });
  }

  EI.reader.open = open;
  EI.reader.openBook = openBook;
  EI.reader.askAi = askAi;

  // 分享：生成一条不依赖登录态的限期只读链接；正文/图片在服务端就已脱敏。
  function shareCurrent() {
    if (!current || !current.id) { EI.toast('先打开一个文件', 'bad'); return; }
    EI.api('/api/library/files/' + current.id + '/share', { method: 'POST', body: { days: 7 } })
      .then(function (data) {
        EI.sheet({
          title: '分享链接（' + data.days + ' 天有效）',
          desc: '拿到链接的人不用登录也能看；手机号、邮箱、证件号已在服务端打码。',
          fields: [{ name: 'url', label: '链接', value: data.url }],
          actions: [
            { label: '关闭' },
            {
              label: '复制链接',
              primary: true,
              keep: true,
              onClick: function () {
                var input = document.getElementById('f-url');
                var url = input ? input.value : data.url;
                if (navigator.clipboard) navigator.clipboard.writeText(url).catch(function () { /* 忽略 */ });
                EI.toast('已复制', 'good');
              }
            }
          ]
        });
      })
      .catch(function (error) { EI.toast(error.message, 'bad'); });
  }

  function mount() {
    root = document.getElementById('reader');
    body = document.getElementById('readerBody');
    titleEl = document.getElementById('readerTitle');
    metaEl = document.getElementById('readerMeta');
    modesEl = document.getElementById('readerModes');
    progressEl = document.getElementById('rProgress');
    downloadEl = document.getElementById('readerDownload');
    openEl = document.getElementById('readerOpen');
    backEl = document.getElementById('readerBack');
    aiEl = document.getElementById('readerAi');
    notesEl = document.getElementById('readerNotes');
    noteCountEl = document.getElementById('readerNoteCount');
    backEl.addEventListener('click', close);
    if (aiEl) aiEl.addEventListener('click', askAi);
    var toolsEl = document.getElementById('readerTools');
    if (toolsEl) toolsEl.addEventListener('click', openTools);
    if (notesEl) notesEl.addEventListener('click', openNotes);
    var shareEl = document.getElementById('readerShare');
    if (shareEl) shareEl.addEventListener('click', shareCurrent);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && root.classList.contains('open')) close();
    });
    window.addEventListener('beforeunload', function () { save(true); });
    document.addEventListener('visibilitychange', function () { if (document.hidden) save(true); });
    var raw = (location.hash.match(/^#read=([a-f0-9-]{36})$/) || [])[1];
    if (raw) open(raw);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
