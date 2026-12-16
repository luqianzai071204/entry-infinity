// Entry Infinity · DSH read-only bridge helpers.
//
// The site reaches DSH through a loopback HTTP bridge. "systemd says active"
// is not the same as "DSH answers": for ~30s after a restart the unit is
// active while the HTTP listener is still missing. This module owns the
// readiness probe, the failure classification shared by JSON APIs and /dsh,
// and the page that retries itself instead of leaking "fetch failed".

export const DSH_WAIT_SECONDS = 5;

export function createDshBridge({ queryDsh, tokenFile, securityHeaders, sendJson, env = process.env }) {
  // Env overrides exist for tests only; production uses these defaults.
  function envNumber(name, fallback) {
    const value = Number(env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }
  const probeTtlMs = envNumber('EI_BRIDGE_PROBE_TTL_MS', 5000);
  const probeTimeoutMs = envNumber('EI_BRIDGE_PROBE_TIMEOUT_MS', 1500);
  let bridgeProbe = { at: 0, result: null, pending: null };

  // The overview dot must reflect the bridge, so probe it (cached briefly and
  // single-flight so page polling cannot stampede the bridge).
  function probeBridge() {
    if (bridgeProbe.result && Date.now() - bridgeProbe.at < probeTtlMs) return Promise.resolve(bridgeProbe.result);
    if (bridgeProbe.pending) return bridgeProbe.pending;
    const pending = queryDsh('/status', tokenFile, { attempts: 1, timeoutMs: probeTimeoutMs })
      .then(() => ({ ok: true, at: new Date().toISOString() }))
      .catch((error) => ({
        ok: false,
        at: new Date().toISOString(),
        code: error?.bridgeCode ?? 'BRIDGE_ERROR',
        status: error?.bridgeStatus ?? null,
      }))
      .then((result) => {
        bridgeProbe = { at: Date.now(), result, pending: null };
        return result;
      });
    bridgeProbe.pending = pending;
    return pending;
  }

  // One place that turns a bridge failure into something a page can render.
  function bridgeFailureSummary(error) {
    const code = error?.bridgeCode;
    if (code === 'BRIDGE_DOWN') return { code, retry: true, error: 'DSH 正在启动或暂时不可用，请稍后重试。' };
    if (code === 'BRIDGE_HTTP') return { code, retry: true, error: 'DSH 服务暂时不可用，请稍后重试。', upstreamStatus: error?.bridgeStatus ?? null };
    if (code === 'BRIDGE_AUTH') return { code, retry: false, error: 'DSH 只读凭据已失效，需要管理员重新配对令牌。' };
    if (code === 'BRIDGE_CONFIG') return { code, retry: false, error: 'DSH 只读桥令牌未配置。' };
    if (code === 'BRIDGE_URL') return { code, retry: false, error: 'DSH 地址配置不可用。' };
    return { code: code ?? 'BRIDGE_ERROR', retry: false, error: 'DSH 数据暂不可读。' };
  }

  function sendBridgeApiError(res, error, what) {
    const summary = bridgeFailureSummary(error);
    const detail = typeof error?.detail === 'string' ? error.detail.slice(0, 160) : null;
    console.error('entry-infinity: DSH bridge call failed:', what, summary.code, String(error?.message ?? error));
    sendJson(res, summary.code === 'BRIDGE_URL' ? 502 : 503, { ok: false, ...summary, ...(detail ? { detail } : {}) }, summary.retry ? { 'Retry-After': '5' } : {});
  }

  function dshFailureView(error, attempt = 1) {
    const code = String(error?.bridgeCode ?? '');
    const message = String(error?.message ?? error);
    const upstream = Number(error?.bridgeStatus) || null;
    const tryNo = Math.max(1, Math.min(20, Number(attempt) || 1));
    const auth = code === 'BRIDGE_AUTH' || (!code && /DSH bridge HTTP (?:401|403)/.test(message));
    if (auth) {
      return {
        status: 503, retry: false, auto: false, attempt: tryNo, code: code || 'BRIDGE_AUTH',
        upstreamStatus: upstream, step: 4, title: 'DSH 凭据失效', heading: 'DSH 只读凭据需要更新',
        body: '只读桥拒绝了本站的令牌。这需要管理员在服务器上重新配对令牌后再试。',
        stepNote: '只读桥令牌被拒绝', hint: '编号：bridge-credentials',
      };
    }
    const config = code === 'BRIDGE_CONFIG' || (!code && /DSH read-only token (?:is not configured|is empty)/.test(message));
    if (config) {
      return {
        status: 503, retry: false, auto: false, attempt: tryNo, code: code || 'BRIDGE_CONFIG',
        upstreamStatus: upstream, step: 4, title: 'DSH 只读桥未配置', heading: 'DSH 只读桥尚未配置',
        body: '服务器上缺少只读桥令牌文件，本站无法代替你打开 DSH。',
        stepNote: '只读桥令牌缺失', hint: '编号：bridge-config',
      };
    }
    // BRIDGE_URL covers both a malformed DSH_URL (used to self-refresh forever)
    // and a launch URL that does not match it; neither heals by retrying.
    const badUrl = code === 'BRIDGE_URL' || (!code && /invalid DSH URL|Failed to parse URL|Invalid URL/.test(message));
    if (badUrl) {
      return {
        status: 502, retry: false, auto: false, attempt: tryNo, code: code || 'BRIDGE_URL',
        upstreamStatus: upstream, step: 4, title: 'DSH 地址不一致', heading: '已阻止一次不安全的跳转',
        body: 'DSH 返回的地址与站点配置不匹配，本站没有执行跳转。这需要管理员检查 DSH 地址配置。',
        stepNote: 'DSH 地址校验失败', hint: '编号：bridge-url',
      };
    }
    // A 5xx from the bridge itself is upstream trouble (DSH restarting, an
    // extension failing); it usually clears, so let the page retry. 4xx is not
    // a transient condition and must not loop.
    if (code === 'BRIDGE_HTTP' && upstream && upstream < 500) {
      return {
        status: 502, retry: false, auto: false, attempt: tryNo, code: code || 'BRIDGE_HTTP',
        upstreamStatus: upstream, step: 3, title: 'DSH 返回了错误', heading: 'DSH 拒绝了这次请求',
        body: '只读桥返回 HTTP ' + upstream + '，重试不会改变结果。请把编号告诉管理员。',
        stepNote: '只读桥返回 HTTP ' + upstream, hint: '编号：bridge-http-' + upstream,
      };
    }
    const isHttp = code === 'BRIDGE_HTTP';
    const auto = tryNo < 20;
    const label = isHttp ? 'bridge-http' : 'bridge-down';
    const baseBody = isHttp
      ? 'DSH 本次返回了 ' + upstream + '，可能是刚重启或扩展尚未就绪。'
      : 'DSH 服务刚刚重启，还没有恢复监听。';
    return {
      status: 503, retry: auto, auto, attempt: tryNo, code: code || 'BRIDGE_ERROR',
      upstreamStatus: upstream, step: isHttp ? 3 : 2,
      title: auto ? 'DSH 正在启动' : 'DSH 暂未恢复',
      heading: auto ? '正在连接 DSH 工作台' : 'DSH 尚未恢复监听',
      body: auto
        ? baseBody + '本页每 ' + DSH_WAIT_SECONDS + ' 秒自动重试，恢复后会直接跳转。'
        : '已经自动重连 ' + tryNo + ' 次（约 ' + (tryNo * DSH_WAIT_SECONDS) + ' 秒），仍未恢复。你可以继续手动重试，或检查服务器上的 dsh-web 服务。',
      stepNote: isHttp ? '只读桥返回 HTTP ' + upstream : '等待 127.0.0.1:3000 监听',
      hint: '编号：' + label + ' · 诊断：' + (upstream ? 'HTTP ' + upstream : (code || 'BRIDGE_ERROR')),
    };
  }

  // DSH restarts take a while to become reachable again. Instead of surfacing
  // the raw bridge error, answer with a page that retries itself, so the next
  // visit succeeds as soon as DSH is back.
  function sendDshFailure(res, error, attempt = 1) {
    const view = dshFailureView(error, attempt);
    const retry = Boolean(view.retry);
    const refresh = retry
      ? '<meta http-equiv="refresh" content="' + DSH_WAIT_SECONDS + '">'
      : '';
    const steps = [
      ['站点登录', '主站鉴权已通过'],
      ['DSH 服务', '等待 dsh-web 监听 127.0.0.1:3000'],
      ['只读桥', '等待 /dsh-readonly-v4/status 响应'],
      ['工作台', '建立会话并打开 /harness'],
    ];
    const stepHtml = steps.map(([name, note], index) => {
      const number = index + 1;
      const state = number < view.step ? 'done' : number === view.step ? (retry ? 'active' : 'failed') : 'pending';
      const mark = state === 'done' ? '✓' : state === 'failed' ? '!' : String(number);
      const text = state === 'failed' ? view.stepNote : note;
      return '<li class="step ' + state + '"><span class="dot">' + mark + '</span><span><b>' + name + '</b><small>' + text + '</small></span></li>';
    }).join('');
    const retryLine = retry
      ? '<div class="retry">自动重连中 · ' + DSH_WAIT_SECONDS + ' 秒后继续</div>'
      : '<div class="retry stopped">' + (view.auto ? '自动重连已暂停' : '此错误不会自动重试') + '</div>';
    const progress = retry
      ? '<div class="progress"><span></span></div>'
      : '<div class="progress blocked"><span></span></div>';
    const time = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
    const html = '<!doctype html>\n'
      + '<html lang="zh-CN"><head><meta charset="utf-8">\n'
      + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
      + '<title>' + view.title + ' · Entry Infinity</title>' + refresh + '\n'
      + '<style>'
      + ':root{color-scheme:dark}'
      + '*{box-sizing:border-box}'
      + 'body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d10;color:#e8eaed;'
      + 'font:16px/1.6 -apple-system,"Segoe UI","Noto Sans SC",sans-serif}'
      + 'main{width:min(40rem,calc(100vw - 2rem));padding:2rem 1.35rem 2.4rem}'
      + 'h1{font-size:1.35rem;font-weight:600;margin:0 0 .55rem}'
      + 'p{margin:0 0 1rem;color:#aeb4bd}'
      + '.lead{font-size:.9rem;color:#8f97a1}'
      + '.steps{list-style:none;padding:0;margin:1.35rem 0 1rem;display:grid;gap:.5rem}'
      + '.step{display:flex;gap:.7rem;align-items:flex-start;padding:.55rem .7rem;border:1px solid #252b36;border-radius:.55rem;background:#11151b}'
      + '.step .dot{flex:0 0 1.45rem;height:1.45rem;border-radius:50%;display:grid;place-items:center;font-size:.8rem;background:#202631;color:#8f97a1}'
      + '.step b{display:block;font-size:.88rem;font-weight:600;color:#dfe3e8}'
      + '.step small{display:block;margin-top:.12rem;color:#6f7782;font-size:.75rem}'
      + '.step.done{border-color:#245243}.step.done .dot{background:#153d30;color:#4be0a4}'
      + '.step.active{border-color:#3d6b5a;background:#12201b}.step.active .dot{background:#2b7a5d;color:#eafff5}'
      + '.step.failed{border-color:#6f3540;background:#1d1215}.step.failed .dot{background:#6f3540;color:#ffd7dc}'
      + '.progress{height:4px;border-radius:999px;background:#222834;overflow:hidden;margin:.2rem 0 .6rem}'
      + '.progress span{display:block;height:100%;width:0;border-radius:inherit;background:linear-gradient(90deg,#3ddc97,#7ad7ff);animation:fill ' + DSH_WAIT_SECONDS + 's linear forwards}'
      + '.progress.blocked span{width:100%;background:#6f3540;animation:none}'
      + '.retry{font-size:.82rem;color:#9ba3ad;margin:.55rem 0 .8rem}'
      + '.retry.stopped{color:#d6a5ad}'
      + '.actions{display:flex;flex-wrap:wrap;gap:.6rem;margin:1rem 0 .8rem}'
      + '.btn{display:inline-block;padding:.55rem 1.25rem;border-radius:.5rem;border:1px solid #3b4250;color:#e8eaed;text-decoration:none}'
      + '.btn.primary{border-color:#3d6b5a;background:#173d30;color:#d8fff0}'
      + '.btn:hover{border-color:#6b7484}'
      + '.hint,.meta{font-size:.76rem;color:#6c727c}'
      + '.meta{margin-top:.4rem}'
      + '@keyframes fill{to{width:100%}}'
      + '</style></head>\n'
      + '<body><main>\n'
      + '  <p class="lead">ENTRY INFINITY · DSH 连接状态</p>\n'
      + '  <h1>' + view.heading + '</h1>\n'
      + '  <p>' + view.body + '</p>\n'
      + '  ' + progress + '\n'
      + '  <ol class="steps" aria-label="连接进度">' + stepHtml + '</ol>\n'
      + '  ' + retryLine + '\n'
      + '  <div class="actions"><a class="btn primary" href="/dsh">立即重试</a><a class="btn" href="/">返回首页</a></div>\n'
      + '  <p class="hint">' + view.hint + '</p>\n'
      + '  <p class="meta">状态检查时间：' + time + ' CST</p>\n'
      + '</main></body></html>';
    const payload = Buffer.from(html, 'utf8');
    securityHeaders(res, true, true);
    res.writeHead(view.status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': payload.length,
      'Cache-Control': 'no-store',
      ...(retry ? { 'Retry-After': String(DSH_WAIT_SECONDS) } : {}),
    });
    res.end(payload);
  }

  return { probeBridge, bridgeFailureSummary, sendBridgeApiError, dshFailureView, sendDshFailure };
}
