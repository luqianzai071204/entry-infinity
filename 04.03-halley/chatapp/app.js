/* Entry Chat 1.1 — /chatapp/ 前端
   契约：/api/session 返回 {authenticated, user:{username,uid,role}}
        /chatapp/api/models 返回 {models:[{id,name,desc,thinking,ready}]}
        /chatapp/api/messages 返回 SSE：{type:start|thinking|text|usage|done|error} */
(function () {
  'use strict';

  var API = '/chatapp/api';
  var MODELS = [
    { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', desc: '1M 上下文，推理与长文', ready: true },
    { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', desc: '低延迟，支持读图', ready: true },
    { id: 'doubao-cli', name: '豆包 CLI', desc: '服务器上的豆包 agent（桥未就绪）', ready: false }
  ];
  var SERVICES = [
    { id: 'chat', label: '对话', hint: 'Chat / Work', href: null, icon: '💬' },
    { id: 'dsh', label: 'DeepSeek Harness', hint: '长任务与项目上下文', href: '/harness/', icon: '🧠' },
    { id: 'calibre', label: '书库', hint: '电子书与阅读进度', href: '/calibre/', icon: '📚' },
    { id: 'memos', label: '随笔', hint: '碎片笔记', href: '/memos/', icon: '📝' },
    { id: 'library', label: '资料库', hint: '文档检索与标注', href: '/library', icon: '🗂' },
    { id: 'monitor', label: '监控', hint: '进程与端口', href: '/monitor/', icon: '📈' },
    { id: 'archive', label: '档案馆', hint: '只读检索 4331 条', href: null, icon: '▤' }
  ];

  var el = function (id) { return document.getElementById(id); };
  var S = {
    mode: 'chat',
    model: localStorage.getItem('ec.model') || 'deepseek-v4-pro',
    voice: localStorage.getItem('ec.voice') || 'baya',
    speed: parseFloat(localStorage.getItem('ec.speed') || '1') || 1,
    scanMode: localStorage.getItem('ec.scanMode') || 'ocr',
    autoRead: localStorage.getItem('ec.autoRead') === '1',
    effort: localStorage.getItem('ec.effort') || 'low',
    archiveInject: localStorage.getItem('ec.archiveInject') === '1',
    abort: null,
    convos: [],
    current: null,
    user: null,
    streaming: false
  };

  /* ---------------- 存储 ---------------- */
  function loadConvos() {
    try { S.convos = JSON.parse(localStorage.getItem('ec.convos') || '[]'); } catch (e) { S.convos = []; }
  }
  function saveConvos() {
    try { localStorage.setItem('ec.convos', JSON.stringify(S.convos.slice(0, 200))); } catch (e) {}
  }
  function newConvo() {
    var c = { id: 'c' + Date.now(), title: '新对话', mode: S.mode, model: S.model, at: Date.now(), messages: [] };
    S.convos.unshift(c); S.current = c; saveConvos(); renderHistory(); renderThread();
    return c;
  }

  /* ---------------- 侧边栏 ---------------- */
  function openDrawer(on) {
    el('drawer').classList.toggle('on', on);
    el('mask').classList.toggle('on', on);
  }

  function renderServices(states) {
    states = states || {};
    el('serviceList').innerHTML = SERVICES.map(function (s) {
      var on = s.id === 'chat';
      var st = states[s.id];
      var dot = st ? '<span class="dot' + (st === 'up' ? ' good' : ' off') + '"></span>' : '';
      return '<a class="svc' + (on ? ' on' : '') + (st === 'down' ? ' off' : '') + '" data-svc="' + s.id + '"' +
        (s.href ? ' href="' + s.href + '"' : '') + '>' +
        '<span class="ico">' + s.icon + '</span>' +
        '<span class="meta"><b>' + s.label + '</b><span>' + s.hint + '</span></span>' + dot +
        '</a>';
    }).join('');
  }

  function loadServiceStates() {
    fetch('/api/services', { credentials: 'include' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.services) { renderServices({}); return; }
        var map = {};
        d.services.forEach(function (s) {
          map[s.name] = (s.state === 'up' || s.portOpen || s.activeState === 'active') ? 'up' : 'down';
        });
        renderServices(map);
      })
      .catch(function () { renderServices({}); });
  }

  function renderHistory(keyword) {
    var list = S.convos;
    if (keyword) {
      var k = keyword.toLowerCase();
      list = list.filter(function (c) {
        if (c.title.toLowerCase().indexOf(k) >= 0) return true;
        return (c.messages || []).some(function (m) { return String(m.text || '').toLowerCase().indexOf(k) >= 0; });
      });
    }
    if (!list.length) {
      el('historyList').innerHTML = '<div class="h-empty">' + (keyword ? '没有匹配的对话' : '还没有对话') + '</div>';
      return;
    }
    el('historyList').innerHTML = list.slice(0, 60).map(function (c) {
      return '<div class="h-item' + (S.current && c.id === S.current.id ? ' on' : '') + '" data-id="' + c.id + '">' +
        '<div class="h-main"><b>' + esc(c.title) + '</b><span>' + esc((c.mode === 'work' ? 'Work' : 'Chat') + ' · ' + when(c.at)) + '</span></div></div>';
    }).join('');
  }

  function renderThread() {
    var t = el('thread');
    if (!S.current || !S.current.messages.length) {
      t.innerHTML = '<div class="hint"><h1>' + (S.mode === 'work' ? '工作模式' : '开始对话') + '</h1><p>' +
        (S.mode === 'work'
          ? 'Work：可以给出可执行改动与命令。删除、重启、改配置这类动作，会先列影响面再让你确认。'
          : 'Chat：只读。可以问、可以查，不会改服务器上的任何东西。') + '</p></div>';
      return;
    }
    t.innerHTML = S.current.messages.map(function (m, i) {
      var isCyr = /[\u0400-\u04FF]/.test(String(m.text || ''));
      var speak = (m.role !== 'user' && isCyr)
        ? '<button class="speak" data-i="' + i + '" title="朗读">🔊</button>' : '';
      var last = i === S.current.messages.length - 1;
      var tools = (m.role !== 'user' && !S.streaming)
        ? '<span class="mtools"><button class="copy" data-i="' + i + '" title="复制">复制</button>' +
          (last ? '<button class="regen" title="重新生成">重生成</button>' : '') + '</span>'
        : '';
      return '<div class="msg ' + (m.role === 'user' ? 'me' : '') + '">' +
        '<div class="bubble">' +
        (m.thinking ? '<span class="think">' + esc(m.thinking.slice(0, 1200)) + '</span>' : '') +
        fmt(m.text) + (m.stopped ? '<span class="stopped">已停止</span>' : '') +
        speak + sourcesLine(m) + usageLine(m) + '</div>' +
        '<span class="role">' + (m.role === 'user' ? '你' : 'AI') + tools + '</span></div>';
    }).join('');
    window.scrollTo(0, document.body.scrollHeight);
  }

  /* ---------------- 账号 ---------------- */
  function loadUser() {
    fetch('/api/session', { credentials: 'include' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.authenticated || !d.user) throw new Error('unauth');
        var u = d.user;
        S.user = u;
        el('userName').textContent = u.username || '已登录';
        el('userRole').textContent = roleLabel(u.role) + (u.uid ? ' · ' + u.uid : '');
        el('avatar').textContent = String(u.username || 'E').slice(0, 1).toUpperCase();
      })
      .catch(function () {
        el('userName').textContent = '未登录';
        el('userRole').textContent = '点此登录';
        el('avatar').textContent = 'E';
        el('userName').parentElement.addEventListener('click', function () {
          location.href = '/login?next=%2Fchatapp%2F';
        });
      });
  }
  function roleLabel(r) {
    return ({ owner: '所有者', admin: '管理员', user: '成员', viewer: '访客' })[r] || (r || '成员');
  }

  /* ---------------- 模式与模型 ---------------- */
  function setMode(mode) {
    S.mode = mode;
    Array.prototype.forEach.call(document.querySelectorAll('.mode'), function (b) {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    var badge = el('routeBadge');
    badge.textContent = mode === 'work' ? '可写 · 需确认' : 'DSH · 只读';
    badge.classList.toggle('write', mode === 'work');
    if (S.current) { S.current.mode = mode; saveConvos(); }
    renderThread();
  }

  function setModel(id) {
    S.model = id; localStorage.setItem('ec.model', id);
    var m = MODELS.filter(function (x) { return x.id === id; })[0] || MODELS[0];
    el('modelName').textContent = m.name;
    if (S.current) { S.current.model = id; saveConvos(); }
  }

  function renderModelSheet() {
    el('modelOptions').innerHTML = MODELS.map(function (m) {
      return '<div class="m-opt' + (m.id === S.model ? ' on' : '') + (m.ready === false ? ' dim' : '') + '" data-m="' + m.id + '">' +
        '<div><b>' + m.name + '</b><span>' + m.desc + '</span></div>' +
        '<span class="tag">' + (m.ready === false ? '未接入' : '可用') + '</span></div>';
    }).join('');
  }

  function bootModels() {
    fetch(API + '/models').then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.models || !d.models.length) return;
      MODELS = d.models.map(function (m) {
        return { id: m.id, name: m.name || m.id, desc: m.desc || '', ready: m.ready !== false, thinking: !!m.thinking };
      });
      if (!MODELS.some(function (m) { return m.id === S.model; })) S.model = MODELS[0].id;
      setModel(S.model); renderModelSheet();
    }).catch(function () {});
  }

  /* ---------------- 发送 / 流式 ---------------- */
  function send(opts) {
    opts = opts || {};
    if (S.streaming) return;
    var c = S.current, text;
    if (opts.reuse) {
      if (!c) return;
      for (var j = c.messages.length - 1; j >= 0; j--) {
        if (c.messages[j].role === 'user') { text = c.messages[j].text; break; }
      }
      if (!text) return;
    } else {
      text = el('input').value.trim();
      if (!text) return;
      if (!c) c = newConvo();
      el('input').value = ''; el('input').style.height = 'auto';
      c.messages.push({ role: 'user', text: text, at: Date.now() });
      if (c.title === '新对话') c.title = text.slice(0, 24);
      saveConvos(); renderHistory(el('searchInput').value);
    }

    var assistant = { role: 'assistant', text: '', thinking: '', at: Date.now(), effort: S.effort };
    c.messages.push(assistant);
    renderThread();
    var last = el('thread').lastElementChild;
    var bubble = last.querySelector('.bubble');

    S.streaming = true; setSendEnabled(false);
    S.abort = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    streamChat({
      model: S.model, mode: S.mode, convo: c.id, cliSession: c.cliSession || '',
      effort: S.effort, archive: S.archiveInject,
      messages: c.messages.slice(0, -1)
    },
      function (ev) {
        if (ev.type === 'text') assistant.text += ev.text;
        else if (ev.type === 'thinking') assistant.thinking += ev.text;
        else if (ev.type === 'sources') assistant.sources = ev.sources || [];
        else if (ev.type === 'session') { c.cliSession = ev.sessionId || c.cliSession; }
        else if (ev.type === 'usage') { assistant.usage = ev.usage; }
        bubble.innerHTML = (assistant.thinking ? '<span class="think">' + esc(assistant.thinking.slice(0, 1200)) + '</span>' : '') +
          fmt(assistant.text) + sourcesLine(assistant) + usageLine(assistant);
        window.scrollTo(0, document.body.scrollHeight);
      },
      function (err) {
        if (err === 'aborted') assistant.stopped = true;
        else if (err) assistant.text += (assistant.text ? '\n\n' : '') + '⚠ ' + err;
        bubble.innerHTML = (assistant.thinking ? '<span class="think">' + esc(assistant.thinking.slice(0, 1200)) + '</span>' : '') +
          fmt(assistant.text || (err && err !== 'aborted' ? '' : '（没有内容）')) +
          (assistant.stopped ? '<span class="stopped">已停止</span>' : '') +
          usageLine(assistant);
        saveConvos();
        S.streaming = false; S.abort = null; setSendEnabled(true);
        renderThread();
        try { convoExport(); } catch (e) {}
        if (S.autoRead && !err && /[\u0400-\u04FF]/.test(assistant.text)) speak(assistant.text);
      }, S.abort ? S.abort.signal : null);
  }

  function sourcesLine(m) {
    if (!m.sources || !m.sources.length) return '';
    return '<div class="srcs">档案依据：' + m.sources.map(function (s) {
      return '<span data-doc="' + s.id + '">doc ' + s.id + '《' + esc(s.title) + '》</span>';
    }).join('') + '</div>';
  }

  function usageLine(m) {    var u = m.usage; if (!u) return '';
    var i = u.input_tokens || u.prompt_tokens || 0;
    var o = u.output_tokens || u.completion_tokens || 0;
    var eff = m.effort || S.effort;
    return '<span class="usage">' + i + ' in / ' + o + ' out' + (eff !== 'off' ? ' · 思考 ' + (EFFORT_LABEL[eff] || '') : '') + '</span>';
  }

  function streamChat(body, onEvent, done, signal) {
    fetch(API + '/messages', {
      method: 'POST', credentials: 'include', signal: signal || null,
      headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
      body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(statusHint(r.status, t)); });
      var ct = r.headers.get('Content-Type') || '';
      if (ct.indexOf('text/event-stream') < 0) throw new Error('后端返回的不是流（' + ct + '）');
      read(r.body, onEvent, done);
    }).catch(function (e) {
      if (e && (e.name === 'AbortError')) { done('aborted'); return; }
      done(e.message || String(e));
    });
  }

  function read(stream, onEvent, done) {
    var reader = stream.getReader(), buf = '', closed = false;
    function pump() {
      return reader.read().then(function (res) {
        if (res.done) { if (!closed) done(null); return; }
        buf += new TextDecoder().decode(res.value, { stream: true });
        var parts = buf.split('\n\n'); buf = parts.pop();
        parts.forEach(function (chunk) {
          chunk.split('\n').forEach(function (line) {
            if (line.indexOf('data:') !== 0) return;
            var raw = line.slice(5).trim();
            if (!raw || raw === '[DONE]') { closed = true; return; }
            var ev;
            try { ev = JSON.parse(raw); } catch (e) { return; }
            if (ev.type === 'error') { closed = true; done(ev.error || '上游中断'); return; }
            if (ev.type === 'session') { onEvent(ev); return; }
            if (ev.type === 'done') { closed = true; done(null); return; }
            if (ev.type === 'text' || ev.type === 'thinking' || ev.type === 'usage' || ev.type === 'sources') onEvent(ev);
          });
        });
        if (closed) return;
        return pump();
      });
    }
    pump().catch(function (e) {
      if (closed) return;
      if (e && e.name === 'AbortError') { done('aborted'); return; }
      done(e.message);
    });
  }

  function statusHint(code, bodyText) {
    var detail = '';
    try { detail = (JSON.parse(bodyText) || {}).error || ''; } catch (e) { detail = String(bodyText || '').slice(0, 120); }
    if (code === 401) return '登录态失效，重新登录后再发（点侧边栏账号）。';
    if (code === 403) return '当前账户没有这个权限。' + detail;
    if (code === 404) return '/chatapp/api 没接上后端（404）。';
    if (code === 503) return detail || '服务暂不可用。';
    if (code === 502) return detail || '上游模型报错。';
    return 'HTTP ' + code + (detail ? ' · ' + detail : '');
  }

  function setSendEnabled(on) {
    el('send').disabled = !on;
    el('send').textContent = on ? '↑' : '…';
    el('send').hidden = !on;
    el('stop').hidden = on;
  }

  var EFFORT_LABEL = { off: '关', low: '低', high: '高', max: '最高' };
  var EFFORT_ORDER = ['off', 'low', 'high', 'max'];
  function syncEffort() {
    el('effortBtn').textContent = '思考 ' + (EFFORT_LABEL[S.effort] || '低');
  }

  /* ---------------- 工具 ---------------- */
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function fmt(s) {
    var t = esc(s);
    t = t.replace(/```([\s\S]*?)```/g, function (_, code) { return '<pre><code>' + code + '</code></pre>'; });
    t = t.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    return t;
  }
  function when(ts) {
    var d = new Date(ts), diff = (Date.now() - ts) / 1000;
    if (diff < 60) return '刚刚';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    return (d.getMonth() + 1) + '/' + d.getDate();
  }

  /* ---------------- 手势 ---------------- */
  function bindGestures() {
    var x0 = 0, y0 = 0, fromEdge = false;
    document.addEventListener('touchstart', function (e) {
      var t = e.touches[0]; x0 = t.clientX; y0 = t.clientY;
      fromEdge = x0 < 26 && !el('drawer').classList.contains('on');
    }, { passive: true });
    document.addEventListener('touchmove', function (e) {
      var t = e.touches[0], dx = t.clientX - x0, dy = t.clientY - y0;
      if (fromEdge && dx > 30 && Math.abs(dy) < 40) openDrawer(true);
      if (el('drawer').classList.contains('on') && dx < -40 && Math.abs(dy) < 40) openDrawer(false);
    }, { passive: true });
    document.addEventListener('touchend', function () { fromEdge = false; }, { passive: true });
  }

  /* ---------------- 朗读（俄语优先，按句排队） ---------------- */
  var SPK = { token: null, audio: null, cache: {} };
  function stopSpeak() {
    SPK.token = null;
    if (SPK.audio) { try { SPK.audio.pause(); } catch (e) {} SPK.audio = null; }
  }
  function splitSpeech(t) {
    t = String(t).replace(/```[\s\S]*?```/g, ' ').replace(/[*_#>`]/g, '');
    var parts = t.split(/(?<=[.!?…])\s+|\n+/).filter(function (s) { return s.trim(); });
    var out = [], buf = '';
    parts.forEach(function (p) {
      p = p.trim();
      if ((buf + ' ' + p).trim().length <= 160) buf = (buf + ' ' + p).trim();
      else { if (buf) out.push(buf); buf = p; }
    });
    if (buf) out.push(buf);
    return out.slice(0, 90);
  }
  function fetchTts(text) {
    var key = S.voice + '|' + S.speed + '|' + text;
    if (SPK.cache[key]) return Promise.resolve(SPK.cache[key]);
    return fetch(API + '/tts', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text, voice: S.voice, speed: S.speed })
    }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (d) { throw new Error((d && d.error) || ('HTTP ' + r.status)); });
      return r.blob();
    }).then(function (b) {
      var url = URL.createObjectURL(b);
      if (Object.keys(SPK.cache).length > 40) { Object.keys(SPK.cache).forEach(function (k) { URL.revokeObjectURL(SPK.cache[k]); }); SPK.cache = {}; }
      SPK.cache[key] = url;
      return url;
    });
  }
  function speak(text) {
    stopSpeak();
    var q = splitSpeech(text);
    if (!q.length) return;
    var token = {};
    SPK.token = token;
    var i = 0;
    function next() {
      if (SPK.token !== token || i >= q.length) return;
      var line = q[i++];
      fetchTts(line).then(function (url) {
        if (SPK.token !== token) return;
        var a = new Audio(url);
        SPK.audio = a;
        a.onended = function () { SPK.audio = null; next(); };
        a.onerror = function () { next(); };
        a.play().catch(function () { next(); });
      }).catch(function (e) { alert('朗读失败：' + e.message); });
    }
    next();
  }

  /* ---------------- 扫描（OCR / Files 两档） ---------------- */
  function scanModeLabel() { return S.scanMode === 'files' ? 'Files 落盘' : 'OCR 直读'; }
  function syncScanMode() {
    el('scanModeBtn').textContent = scanModeLabel();
    if (el('scanModeSel')) el('scanModeSel').value = S.scanMode;
  }
  function scan(file) {
    var badge = el('routeBadge'); var old = badge.textContent;
    badge.textContent = S.scanMode === 'files' ? '上传 Files…' : 'OCR 识别…';
    var reader = new FileReader();
    reader.onload = function () {
      var dataUrl = String(reader.result || '');
      var mime = (dataUrl.match(/^data:([^;]+)/) || [])[1] || 'image/jpeg';
      var b64 = dataUrl.replace(/^data:[^,]*,/, '');
      fetch(API + '/ocr', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: b64, mime: mime, mode: S.scanMode, filename: file.name })
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok || !d.ok) {
            var err = d && d.error;
            throw new Error((err && (err.message || err)) || ('HTTP ' + r.status));
          }
          return d;
        });
      }).then(function (d) {
        var box = el('input');
        box.value = (box.value ? box.value + '\n\n' : '') + (d.text || '');
        box.dispatchEvent(new Event('input'));
        box.focus();
        badge.textContent = old;
        if (d.fileId) badge.textContent = '已存 ' + String(d.fileId).slice(0, 12);
      }).catch(function (e) { alert('扫描失败：' + e.message); badge.textContent = old; });
    };
    reader.readAsDataURL(file);
  }

  /* ---------------- 档案馆（只读） ---------------- */
  function openArchive() {
    el('archiveSheet').classList.add('on');
    el('archStats').textContent = '加载中…';
    fetch(API + '/archive/stats', { credentials: 'include' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.ok) throw new Error((d && d.error) || '档案不可用');
        el('archStats').textContent = d.docs + ' 条 · ' + d.conversations + ' 段 · 截至 ' + (d.latest || '-');
        el('arcResults').innerHTML = '<div class="muted small">输入关键词检索，点结果读原文。</div>';
        el('arcDoc').innerHTML = '';
      })
      .catch(function (e) {
        el('archStats').textContent = '';
        el('arcResults').innerHTML = '<div class="muted small">' + esc(e.message) + '</div>';
      });
  }

  function arcSearch() {
    var q = el('arcQ').value.trim();
    if (!q) return;
    el('arcResults').innerHTML = '<div class="muted small">检索中…</div>';
    el('arcDoc').innerHTML = '';
    fetch(API + '/archive/search?q=' + encodeURIComponent(q) + '&limit=12', { credentials: 'include' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.ok) throw new Error((d && d.error) || '检索失败');
        if (!d.results.length) { el('arcResults').innerHTML = '<div class="muted small">没有命中。</div>'; return; }
        el('arcResults').innerHTML = d.results.map(function (x) {
          return '<div class="arc-item" data-id="' + x.id + '">' +
            '<b>' + esc(x.title || '未命名') + '</b>' +
            '<span class="muted small">' + esc((x.zone || '') + ' · ' + (x.date || '') + ' · ' + (x.role === 'user' ? '我说' : 'AI')) + '</span>' +
            '<p>' + esc(x.snippet || '') + '</p></div>';
        }).join('');
      })
      .catch(function (e) { el('arcResults').innerHTML = '<div class="muted small">' + esc(e.message) + '</div>'; });
  }

  function arcOpen(id) {
    el('arcDoc').innerHTML = '<div class="muted small">读取中…</div>';
    fetch(API + '/archive/doc?id=' + encodeURIComponent(id), { credentials: 'include' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.ok) throw new Error((d && d.error) || '读取失败');
        var doc = d.doc;
        el('arcDoc').innerHTML = '<div class="arc-doc-head"><b>' + esc(doc.title || '') + '</b>' +
          '<span class="muted small">' + esc((doc.zone || '') + ' · ' + (doc.date || '') + ' · doc ' + doc.id) + '</span></div>' +
          '<pre class="arc-pre">' + esc(doc.text || '') + '</pre>';
      })
      .catch(function (e) { el('arcDoc').innerHTML = '<div class="muted small">' + esc(e.message) + '</div>'; });
  }

  /* ---------------- 本地存档 / 手动上传 ---------------- */
  function convoExport() {
    if (!S.current) return '';
    var c = S.current;
    var data = {
      title: c.title, mode: c.mode, model: c.model, effort: S.effort,
      create_time: c.at, update_time: Date.now(),
      messages: (c.messages || []).map(function (m, i) {
        var o = { role: m.role, content: m.text, seq: i + 1, at: m.at };
        if (m.thinking) o.thinking = m.thinking;
        if (m.sources && m.sources.length) o.sources = m.sources;
        return o;
      })
    };
    var json = JSON.stringify({ schema: 'entry-chat-export/1', exported_at: new Date().toISOString(), conversations: [data] }, null, 2);
    try {
      var list = JSON.parse(localStorage.getItem('ec.archives') || '[]');
      // 单条过大（长对话）就跳过自动快照，别把 localStorage 挤爆；手动导出仍可用
      if (json.length <= 200000) {
        list.unshift({ at: Date.now(), title: c.title, json: json });
        localStorage.setItem('ec.archives', JSON.stringify(list.slice(0, 20)));
      }
    } catch (e) {}
    return json;
  }

  function convoDownload() {
    var j = convoExport();
    if (!j) return;
    var name = 'entry-chat-' + Date.now() + '.json';
    // APK 壳里 WebView 不认 blob: 下载，走原生桥直接落盘
    if (window.EntryChat && window.EntryChat.saveJson) {
      try {
        var p = window.EntryChat.saveJson(name, j);
        if (p) return;
      } catch (e) {}
    }
    var blob = new Blob([j], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }

  function convoUpload() {
    var j = convoExport();
    if (!j) return;
    fetch(API + '/archive/upload', {
      method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-filename': 'entry-chat-' + Date.now() + '.json' },
      body: j
    }).then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.ok) throw new Error((d && d.error) || '上传失败');
        alert('已进邮袋：' + d.staged + '\n等 desk 用 archive-write 手工入库（AI 不会改库）。');
      })
      .catch(function (e) { alert('上传失败：' + e.message); });
  }

  /* ---------------- 复制 / 重新生成 ---------------- */
  function copyText(t, btn) {
    function ok() {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = '已复制';
      setTimeout(function () { btn.textContent = old; }, 1200);
    }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e) {}
      ta.remove(); ok();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(ok).catch(fallback);
    } else fallback();
  }

  function regen() {
    if (!S.current || S.streaming) return;
    var m = S.current.messages;
    if (!m.length || m[m.length - 1].role !== 'assistant') return;
    m.pop(); saveConvos(); renderThread();
    send({ reuse: true });
  }

  /* ---------------- 绑定 ---------------- */
  function boot() {
    loadConvos(); renderServices(); renderHistory(); renderThread();
    loadUser(); loadServiceStates();
    setModel(S.model); setMode(S.mode); renderModelSheet(); bootModels();

    el('mask').addEventListener('click', function () { openDrawer(false); });
    el('openDrawer').addEventListener('click', function () { openDrawer(true); });
    el('newChat').addEventListener('click', function () { newConvo(); openDrawer(false); el('input').focus(); });
    el('settingsBtn').addEventListener('click', function () {
      el('voiceSel').value = S.voice;
      el('speedRange').value = S.speed;
      el('autoRead').checked = !!S.autoRead;
      el('archiveInject').checked = !!S.archiveInject;
      el('speedVal').textContent = Number(S.speed).toFixed(2);
      if (el('scanModeSel')) el('scanModeSel').value = S.scanMode;
      if (el('archCount')) {
        var n = 0;
        try { n = JSON.parse(localStorage.getItem('ec.archives') || '[]').length; } catch (e) {}
        el('archCount').textContent = n ? '本地已存 ' + n + ' 份' : '还没有本地快照';
      }
      el('settingsSheet').classList.add('on');
    });
    el('closeSettings').addEventListener('click', function () { el('settingsSheet').classList.remove('on'); });
    el('settingsSheet').addEventListener('click', function (e) { if (e.target === el('settingsSheet')) el('settingsSheet').classList.remove('on'); });
    el('voiceSel').addEventListener('change', function (e) { S.voice = e.target.value; localStorage.setItem('ec.voice', S.voice); });
    el('autoRead').addEventListener('change', function (e) {
      S.autoRead = !!e.target.checked;
      localStorage.setItem('ec.autoRead', S.autoRead ? '1' : '0');
    });
    el('speedRange').addEventListener('input', function (e) {
      S.speed = parseFloat(e.target.value) || 1;
      el('speedVal').textContent = Number(S.speed).toFixed(2);
      localStorage.setItem('ec.speed', String(S.speed));
    });
    if (el('scanModeSel')) el('scanModeSel').addEventListener('change', function (e) {
      S.scanMode = e.target.value; localStorage.setItem('ec.scanMode', S.scanMode); syncScanMode();
    });
    el('scanBtn').addEventListener('click', function () { el('scanFile').click(); });
    el('scanModeBtn').addEventListener('click', function () {
      S.scanMode = S.scanMode === 'ocr' ? 'files' : 'ocr';
      localStorage.setItem('ec.scanMode', S.scanMode); syncScanMode();
    });
    el('scanFile').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) scan(f);
      e.target.value = '';
    });
    el('thread').addEventListener('click', function (e) {
      var sp = e.target.closest('.speak');
      if (sp) {
        var i = parseInt(sp.dataset.i, 10);
        var m = S.current && S.current.messages[i];
        if (m) speak(m.text);
        return;
      }
      var cp = e.target.closest('.copy');
      if (cp) {
        var j = parseInt(cp.dataset.i, 10);
        var mm = S.current && S.current.messages[j];
        if (mm) copyText(mm.text, cp);
        return;
      }
      var src = e.target.closest('.srcs span');
      if (src && src.dataset.doc) {
        openArchive();
        setTimeout(function () { arcOpen(src.dataset.doc); }, 350);
        return;
      }
      if (e.target.closest('.regen')) regen();
    });
    syncScanMode();
    syncEffort();
    el('effortBtn').addEventListener('click', function () {
      var i = EFFORT_ORDER.indexOf(S.effort);
      S.effort = EFFORT_ORDER[(i + 1) % EFFORT_ORDER.length];
      localStorage.setItem('ec.effort', S.effort);
      syncEffort();
    });
    el('stop').addEventListener('click', function () {
      if (S.abort) { try { S.abort.abort(); } catch (e) {} }
    });
    el('archiveInject').addEventListener('change', function (e) {
      S.archiveInject = !!e.target.checked;
      localStorage.setItem('ec.archiveInject', S.archiveInject ? '1' : '0');
    });
    el('archiveBtn').addEventListener('click', openArchive);
    el('closeArchive').addEventListener('click', function () { el('archiveSheet').classList.remove('on'); });
    el('archiveSheet').addEventListener('click', function (e) { if (e.target === el('archiveSheet')) el('archiveSheet').classList.remove('on'); });
    el('arcGo').addEventListener('click', arcSearch);
    el('arcQ').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); arcSearch(); } });
    el('arcResults').addEventListener('click', function (e) {
      var it = e.target.closest('.arc-item'); if (it) arcOpen(it.dataset.id);
    });
    el('exportConvo').addEventListener('click', convoDownload);
    el('uploadConvo').addEventListener('click', convoUpload);
    el('refreshServices').addEventListener('click', loadServiceStates);
    el('searchInput').addEventListener('input', function (e) { renderHistory(e.target.value); });
    el('historyList').addEventListener('click', function (e) {
      var it = e.target.closest('.h-item'); if (!it) return;
      var c = S.convos.filter(function (x) { return x.id === it.dataset.id; })[0];
      if (!c) return;
      S.current = c; setMode(c.mode || 'chat'); setModel(c.model || 'deepseek-v4-pro');
      renderHistory(el('searchInput').value); renderThread(); openDrawer(false);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.mode'), function (b) {
      b.addEventListener('click', function () { setMode(b.dataset.mode); });
    });
    el('modelBtn').addEventListener('click', function () { el('modelSheet').classList.add('on'); });
    el('modelSheet').addEventListener('click', function (e) {
      if (e.target === el('modelSheet')) { el('modelSheet').classList.remove('on'); return; }
      var o = e.target.closest('.m-opt'); if (!o) return;
      var m = MODELS.filter(function (x) { return x.id === o.dataset.m; })[0];
      if (m && m.ready === false) { o.classList.remove('shake'); void o.offsetWidth; o.classList.add('shake'); return; }
      setModel(o.dataset.m); renderModelSheet(); el('modelSheet').classList.remove('on');
    });
    el('send').addEventListener('click', send);
    el('input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    });
    el('input').addEventListener('input', function () {
      var t = el('input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 132) + 'px';
    });
    document.addEventListener('click', function (e) {
      var svc = e.target.closest('.svc');
      if (!svc) return;
      if (svc.dataset.svc === 'archive') { e.preventDefault(); openDrawer(false); openArchive(); return; }
      if (!svc.getAttribute('href')) { e.preventDefault(); openDrawer(false); el('input').focus(); }
    });
    bindGestures();
    if (S.convos.length) { S.current = S.convos[0]; setMode(S.current.mode || 'chat'); renderThread(); }
  }

  document.addEventListener('DOMContentLoaded', boot);
  try {
    var archiveParam = new URLSearchParams(window.location.search).get('archive');
    if (archiveParam) {
      document.addEventListener('DOMContentLoaded', function () {
        openArchive();
        setTimeout(function () { arcOpen(archiveParam); }, 350);
      });
    }
  } catch (e) {}
})();

