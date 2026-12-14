/* wi-console.js — 右栏控制台的轻量数据层
   只读 /api/overview，补充 overview.js 没有暴露到右栏的读数。
   不写业务逻辑，不碰左侧档案区。 */
(function () {
  var LINK_ID = 'wiUptime';
  function el(id) { return document.getElementById(id); }

  function paintUptime(text) {
    var node = el(LINK_ID);
    if (node && text) node.innerHTML = text;
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function clock(v) {
    if (v === undefined || v === null || v === '') return '--:--';
    var d = new Date(v);
    if (isNaN(d.getTime())) return '--:--';
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }

  function renderLog(rows) {
    var box = el('wiLog');
    if (!box || !rows || rows.length < 3) return;
    var html = '<div class="wi-log-head"><span>SESSION LOG</span><b>' + rows.length + ' 条</b></div><div class="wi-log-list">';
    rows.slice(0, 8).forEach(function (r) {
      html += '<div class="wi-log-row"><span class="t">' + esc(r.t) + '</span>' +
        '<span class="d">' + esc(r.text) + '</span>' +
        '<span class="s ' + (r.state || '') + '">' + esc(r.stateText || '') + '</span></div>';
    });
    html += '</div>';
    box.innerHTML = html;
    box.hidden = false;
  }

  function buildLog(data) {
    var chats = data.recentChats || [];
    if (!chats.length) return;
    renderLog(chats.slice(0, 6).map(function (c) {
      return {
        t: clock(c.updatedAt),
        text: c.title || c.name || c.id || '未命名会话',
        state: c.running ? 'ok' : '',
        stateText: c.running ? 'RUN' : 'ARC'
      };
    }));
  }

  function load() {
    if (!window.EI || !EI.api) return;
    EI.api('/api/overview').then(function (data) {
      if (!data) return;
      var sec = Number(data.uptimeSeconds || 0);
      if (sec > 0) paintUptime(Math.floor(sec / 86400) + '<i>D</i>');
      buildLog(data);
    }).catch(function () { /* 右栏读数失败不阻塞页面 */ });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load);
  } else {
    load();
  }
})();
