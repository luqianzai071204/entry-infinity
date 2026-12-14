/* Entry Infinity · chat.js — 对话：DSH 入口 + 真实会话列表 */
(function () {
  'use strict';
  var EI = window.EI;
  EI.pages = EI.pages || {};

  // The card used to freeze on the first snapshot: once the ops sample went
  // stale it kept saying "状态未知或已过期" even after DSH came back. Poll while
  // the bridge is down (5s, then 15s after a minute) and stop as soon as it is
  // up again, so the card heals without a manual refresh.
  var dshTimer = null;
  var dshRetries = 0;
  var dshWasUp = null;

  function scheduleDshRetry() {
    // A hidden tab does not need to poll the bridge; visibilitychange resumes
    // the card immediately when the user comes back.
    if (dshTimer || document.hidden) return;
    var wait = dshRetries < 12 ? 5000 : 15000;
    dshTimer = window.setTimeout(function () {
      dshTimer = null;
      dshRetries += 1;
      renderDsh();
    }, wait);
  }

  function dshView(data) {
    if (!data) return { up: false, transient: true, label: '状态暂时不可读', detail: '网络异常，正在自动重试' };
    if (data.ok) return { up: true, label: '运行中' };
    // A non-monitor role gets 403 with no bridge fields; do not poll for that.
    if (!data.bridge) return { up: false, label: '状态不可读', detail: String(data.error || '需要运维或管理员角色') };
    var code = data.bridge && data.bridge.code ? String(data.bridge.code) : '';
    if (data.serviceActive === false) return { up: false, label: '服务已停止', detail: 'dsh-web 没有运行，需要管理员启动后才会恢复' };
    if (code === 'BRIDGE_DOWN') return { up: false, label: '正在启动或暂不可用', detail: '还没有恢复监听，每 5 秒自动重试' };
    if (code === 'BRIDGE_AUTH' || code === 'BRIDGE_CONFIG') return { up: false, label: '只读桥需要重新配对', detail: '需要管理员更新只读令牌' };
    if (code === 'BRIDGE_URL') return { up: false, label: 'DSH 地址配置不可用', detail: '需要管理员检查 DSH 地址' };
    if (code === 'BRIDGE_HTTP') return { up: false, label: 'DSH 暂时返回错误', detail: '稍后会自动重试' };
    return { up: false, label: '状态未知', detail: '暂时无法确认 DSH 状态' };
  }

  function quotaBits(data) {
    var bits = [];
    if (!data) return bits;
    if (typeof data.percent === 'number') bits.push('已用 ' + Math.round(data.percent) + '%');
    if (typeof data.used === 'number' && typeof data.limit === 'number') bits.push(data.used + ' / ' + data.limit);
    if (typeof data.remaining === 'number') bits.push('剩余 ' + data.remaining);
    if (!bits.length && data.ok === false) {
      var detail = String(data.detail || '');
      // The quota route can fail inside a DSH extension and answer with a raw
      // Node message ("cannot get property \"credentials\" without inject").
      // That is not actionable for a reader; say what it means instead.
      if (data.code === 'BRIDGE_HTTP' && /credentials/.test(detail)) {
        bits.push('配额暂不可读（DSH 扩展尚未就绪）');
      } else {
        bits.push(String(data.error || '额度不可读'));
      }
    }
    return bits;
  }

  function renderDsh() {
    var card = document.getElementById('dshCard');
    if (!card) return;
    var role = EI.state.user ? EI.state.user.role : 'user';
    var canOpen = role === 'owner' || role === 'admin';
    // EI.api rejects on HTTP errors *and* on {ok:false} bodies; the status route
    // deliberately answers 200 {ok:false} while the bridge is down, so recover
    // the payload from the rejection instead of losing the reason.
    var keepData = function (error) { return (error && error.data) || null; };
    Promise.all([
      EI.api('/api/dsh/status').catch(keepData),
    ]).then(function (results) {
      var data = results[0];
      var view = dshView(data);
      var stamp = data && (data.checkedAt || data.at);
      var html = '<div class="mode-head"><span class="mode-icon"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="m5 7 5 5-5 5"/><path d="M13 17h6"/></svg></span>' +
        '<span class="mode-kicker">WORK MODE</span></div>' +
        '<b>DeepSeek Harness</b>' +
        '<p class="mode-desc"><span class="dot ' + (view.up ? 'good' : 'warn') + '"></span>' + EI.esc(view.label) +
        (stamp ? '<span class="mode-stamp">检查 ' + EI.esc(EI.fmt.when(stamp)) + '</span>' : '') + '</p>' +
        (view.detail ? '<p class="mode-note">' + EI.esc(view.detail) + '</p>' : '') +
        (canOpen
          ? '<a class="mode-link" href="/dsh">打开工作台 <span class="arrow">→</span></a>'
          : '<span class="mode-link is-disabled">当前角色无入口</span>');
      card.innerHTML = html;
      card.classList.toggle('is-down', !view.up);
      if (view.up) {
        dshRetries = 0;
        if (dshTimer) { window.clearTimeout(dshTimer); dshTimer = null; }
        // A bridge outage also freezes the session list; reload it once the
        // bridge answers again instead of waiting for a manual refresh.
        if (dshWasUp === false && role !== 'user') renderSessions();
        dshWasUp = true;
      } else {
        dshWasUp = false;
        // Poll for a classified outage *and* for a plain network failure
        // (data === null); a 403/no-bridge payload is not transient.
        if (!data || data.bridge) scheduleDshRetry();
      }
    });
  }

  function sessionTime(chat) {
    return chat.updated || chat.updatedAt || chat.modifiedAt || chat.at || chat.created || '';
  }

  function renderSessions() {
    var box = document.getElementById('chatSessions');
    var meta = document.getElementById('chatMeta');
    EI.api('/api/dsh/sessions').then(function (data) {
      var list = (data.sessions || []).slice(0, 40);
      meta.textContent = data.ok ? (data.stale ? '采样已过期 · ' + list.length + ' 个会话' : list.length + ' 个会话') : '会话数据暂不可读';
      if (!list.length) {
        box.innerHTML = '<div class="empty"><b>没有可显示的会话</b><span>会话列表来自本机采样；DSH 有新对话后会自动出现。</span></div>';
        return;
      }
      box.innerHTML = list.map(function (chat) {
        return '<div class="item"><span class="icon">' + EI.icon('chat') + '</span>' +
          '<span class="meta"><a class="name" href="/dsh" target="_blank" rel="noopener noreferrer">' + EI.esc(String(chat.title || '未命名会话')) + '</a>' +
          '<span>' + EI.esc(String(chat.project || '默认项目')) + ' · ' + EI.esc(EI.fmt.when(sessionTime(chat))) + '</span></span>' +
          '<span class="tail"><a class="btn btn-sm" href="/dsh" target="_blank" rel="noopener noreferrer">继续</a></span></div>';
      }).join('');
    }).catch(function (error) {
      meta.textContent = '会话列表需要运维或管理员角色';
      box.innerHTML = '<div class="empty"><b>当前账户看不到会话列表</b><span>' + EI.esc(error.message) + '</span><span class="small muted">日常对话可以直接打开 DSH；会话列表属于运维视角。</span></div>';
    });
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        if (dshTimer) { window.clearTimeout(dshTimer); dshTimer = null; }
        return;
      }
      renderDsh();
    });
  }

  EI.pages.chat = {
    mount: function () { renderDsh(); renderSessions(); },
    refresh: function () { renderDsh(); renderSessions(); }
  };
})();
