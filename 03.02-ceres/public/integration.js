// Safe same-origin integrations for data sources already available on the server.
// This client never stores or handles provider credentials, tokens, or launch URLs.
(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const setText = (element, value) => { if (element) element.textContent = value; };
  let refreshSeconds = 30;
  let overviewActive = false;
  window.addEventListener('ei:preferences-saved', event => {
    const next = event.detail?.refreshSeconds;
    if (![0, 30, 60, 300].includes(next)) return;
    refreshSeconds = next;
    scheduleReads();
  });

  async function getJson(path, timeoutMs = 9000) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401) {
      location.assign('/login');
      throw new Error('需要重新登录');
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  function showQuota(value) {
    const node = $('#codexQuota');
    if (!node) return;
    if (!value?.ok || value.quota == null) {
      setText(node, '暂不可用');
      node.title = 'Codex 配额读取失败或尚未配置';
      return;
    }
    // Quota is rendered as text only; no remote HTML is ever interpreted.
    const quota = value.quota;
    const summary = typeof quota === 'string' ? quota : JSON.stringify(quota);
    setText(node, summary.length > 180 ? `${summary.slice(0, 177)}…` : summary);
    node.title = `更新于 ${new Date(value.at || Date.now()).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`;
  }

  async function refreshQuota() {
    try { showQuota(await getJson('/api/dsh/codex-quota')); }
    catch (error) {
      setText($('#codexQuota'), '暂不可用');
      if ($('#codexQuota')) $('#codexQuota').title = String(error.message || error);
    }
  }

  let timer = null;
  let busy = false;
  async function refreshConnectedData(force = false) {
    if (!overviewActive || busy || document.visibilityState !== 'visible' || (!force && refreshSeconds === 0)) return;
    busy = true;
    try { await refreshQuota(); }
    finally { busy = false; }
  }
  function scheduleReads() {
    if (timer) clearInterval(timer);
    timer = null;
    if (overviewActive && refreshSeconds > 0) timer = setInterval(refreshConnectedData, refreshSeconds * 1000);
  }

  function bindOpsConsole() {
    const trigger = $('#ei-ops-console');
    if (!trigger) return;
    trigger.addEventListener('click', () => {
      const dialog = document.createElement('dialog');
      dialog.className = 'console-dialog';
      const title = document.createElement('h2');
      title.textContent = '服务器只读命令台';
      const note = document.createElement('p');
      note.textContent = '仅允许固定诊断项；不执行 shell、文件写入或 root 命令。';
      const select = document.createElement('select');
      select.className = 'select';
      for (const [value, label] of [['status', '系统状态'], ['processes', '进程摘要'], ['memory', '内存'], ['disk', '磁盘'], ['network', '固定网络探测']]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        select.append(option);
      }
      const output = document.createElement('pre');
      output.textContent = '请选择一个只读诊断项。';
      const run = document.createElement('button');
      run.className = 'btn btn-primary';
      run.textContent = '运行诊断';
      run.onclick = async () => {
        run.disabled = true;
        try {
          const response = await fetch('/api/ops/command', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'EntryInfinity' },
            cache: 'no-store',
            body: JSON.stringify({ command: select.value }),
            signal: AbortSignal.timeout(10000),
          });
          if (response.status === 401) { location.assign('/login'); return; }
          const result = await response.json();
          if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
          output.textContent = JSON.stringify(result.output, null, 2);
        } catch (error) { output.textContent = `诊断失败：${error.message || error}`; }
        finally { run.disabled = false; }
      };
      const restart = document.createElement('button');
      restart.className = 'btn btn-light';
      restart.textContent = '查看网站重启命令';
      restart.onclick = () => {
        output.textContent = '出于安全限制，网站不会远程执行 root 命令。由服务器管理员在服务器终端手动执行：\\nsudo systemctl restart entry-infinity.service';
      };
      const close = document.createElement('button');
      close.className = 'btn btn-light';
      close.textContent = '关闭';
      close.onclick = () => dialog.close();
      dialog.append(title, note, select, run, restart, output, close);
      document.body.append(dialog);
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
      dialog.showModal();
    });
  }

  function bindNetworkProbe() {
    document.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-tool="network"]');
      if (!button) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      button.disabled = true;
      try {
        const response = await fetch('/api/network', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { Accept: 'application/json', 'X-Requested-With': 'EntryInfinity' },
          cache: 'no-store',
          signal: AbortSignal.timeout(7000),
        });
        if (response.status === 401) { location.assign('/login'); return; }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        const probes = (data.results || []).map((item) => `${item.label || item.id}: ${item.ms == null ? '不可达' : `${item.ms} ms`}`);
        const dialog = document.createElement('dialog');
        dialog.className = 'console-dialog';
        const title = document.createElement('h2');
        title.textContent = '网络延迟探测';
        const output = document.createElement('pre');
        output.textContent = probes.join('\n') || '没有探测结果';
        const close = document.createElement('button');
        close.className = 'btn btn-light';
        close.textContent = '关闭';
        close.onclick = () => dialog.close();
        dialog.append(title, output, close);
        document.body.append(dialog);
        dialog.addEventListener('close', () => dialog.remove(), { once: true });
        dialog.showModal();
      } catch (error) {
        window.alert(`网络探测未完成：${error.message || error}`);
      } finally { button.disabled = false; }
    }, true);
  }

  function start() {
    bindOpsConsole();
    bindNetworkProbe();
    window.addEventListener('ei:refresh', () => refreshConnectedData(true));
    scheduleReads();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshConnectedData(); });
  }

  window.addEventListener('ei:page', (event) => {
    const next = event.detail?.page === 'overview';
    if (next === overviewActive) return;
    overviewActive = next;
    scheduleReads();
    if (overviewActive) refreshConnectedData(true);
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
