'use strict';

(() => {
  const form = document.getElementById('loginForm');
  const username = document.getElementById('username');
  const password = document.getElementById('password');
  const error = document.getElementById('error');
  const submit = document.getElementById('submit');
  const toggle = document.getElementById('togglePassword');

  const params = new URLSearchParams(location.search);
  const next = params.get('next');
  let safeNext = '/';
  try {
    if (next && next.startsWith('/') && !/[\\\x00-\x1f]/.test(next)) {
      const target = new URL(next, location.origin);
      if (target.origin === location.origin && !/^\/login(?:\/|$)/.test(target.pathname)) safeNext = target.pathname + target.search + target.hash;
    }
  } catch { /* Use the site homepage. */ }

  function showError(message) {
    error.textContent = message;
    error.hidden = false;
  }

  function clearError() {
    error.textContent = '';
    error.hidden = true;
  }

  toggle.addEventListener('click', () => {
    const showing = password.type === 'text';
    password.type = showing ? 'password' : 'text';
    toggle.textContent = showing ? '显示' : '隐藏';
    toggle.setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
    password.focus();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError();

    const name = username.value.trim();
    const secret = password.value;
    if (!name || !secret) {
      showError('请输入用户名和密码。');
      return;
    }

    submit.disabled = true;
    submit.textContent = '正在验证…';

    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ username: name, password: secret }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        showError(data.error || '登录失败，请稍后重试。');
        password.value = '';
        password.focus();
        return;
      }

      location.replace(safeNext);
    } catch {
      showError('网络暂时不可用，请检查连接后重试。');
    } finally {
      submit.disabled = false;
      submit.textContent = '进入工作台';
    }
  });
})();
