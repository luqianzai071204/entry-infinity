/* Entry Infinity · admin.js — 账户后台：新增账号与 owner/admin/user 权限设置
   权限由服务端重复校验；这里只渲染服务端允许的操作。 */
(function () {
  'use strict';
  var EI = window.EI;
  EI.pages = EI.pages || {};

  var ROLE_LABEL = { owner: '所有者', admin: '管理员', user: '使用者', viewer: '只读成员' };
  var ROLE_TONE = { owner: '', admin: 'ok', user: '', viewer: 'warn' };
  var actor = null;
  var data = null;
  var loading = false;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function roleTag(role) {
    return el('span', 'tag ' + (ROLE_TONE[role] || ''), ROLE_LABEL[role] || role);
  }

  function fmtTime(value) {
    if (!value) return '未知';
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return '未知';
    return date.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
  }

  function canManage(target) {
    if (!actor || !target || actor.uid === target.uid) return false;
    if (actor.role === 'owner') return target.role !== 'owner';
    if (actor.role === 'admin') return target.role === 'user' || target.role === 'viewer';
    return false;
  }

  function canChangeRole(target) {
    return Boolean(actor && target && actor.role === 'owner' && actor.uid !== target.uid && target.role !== 'owner');
  }

  function roleSelect(account) {
    var select = el('select', 'select');
    var values = ['user', 'admin'];
    if (account.role === 'viewer') values.unshift('viewer');
    values.forEach(function (value) {
      var option = el('option', null, ROLE_LABEL[value]);
      option.value = value;
      select.append(option);
    });
    select.value = account.role;
    select.setAttribute('aria-label', '调整 ' + account.username + ' 的权限');
    select.addEventListener('change', function () {
      var next = select.value;
      if (next === account.role) return;
      var label = ROLE_LABEL[next] || next;
      select.disabled = true;
      EI.confirm({
        title: '调整账户权限',
        text: '把 ' + account.username + ' 设为' + label + '？该账号现有会话会立即失效，需要重新登录。',
        ok: '确认调整'
      }).then(function (ok) {
        if (!ok) {
          select.value = account.role;
          select.disabled = false;
          return;
        }
        EI.api('/api/admin/accounts/' + encodeURIComponent(account.username), {
          method: 'PATCH',
          body: { role: next }
        }).then(function () {
          EI.toast('已把 ' + account.username + ' 设为' + label);
          return load();
        }).catch(function (error) {
          EI.toast(error.message || '权限调整失败', 'bad');
          select.value = account.role;
          select.disabled = false;
        });
      });
    });
    return select;
  }

  function toggleAccount(account) {
    var disabling = !account.disabled;
    EI.confirm({
      title: disabling ? '暂停账号' : '恢复账号',
      text: disabling
        ? '暂停后 ' + account.username + ' 会立即退出，且无法登录。'
        : '恢复后 ' + account.username + ' 可以重新登录。',
      ok: disabling ? '暂停' : '恢复'
    }).then(function (ok) {
      if (!ok) return;
      EI.api('/api/admin/accounts/' + encodeURIComponent(account.username), {
        method: 'PATCH',
        body: { disabled: disabling }
      }).then(function () {
        EI.toast(account.username + ' 已' + (disabling ? '暂停' : '恢复'));
        return load();
      }).catch(function (error) {
        EI.toast(error.message || '状态更新失败', 'bad');
      });
    });
  }

  function resetPassword(account) {
    EI.sheet({
      title: '重置密码 · ' + account.username,
      desc: '新密码至少 6 位。保存后该账号现有会话会失效。',
      fields: [{ name: 'password', label: '新密码', type: 'password', required: true }],
      okText: '更新密码',
      onOk: function (values) {
        var password = values.password || '';
        if (password.length < 6) return Promise.reject(new Error('密码至少 6 位'));
        return EI.api('/api/admin/accounts/' + encodeURIComponent(account.username), {
          method: 'PATCH',
          body: { password: password }
        }).then(function () {
          EI.toast('已更新 ' + account.username + ' 的密码');
          return load();
        });
      }
    });
  }

  function paintCreate() {
    var card = document.getElementById('adminCreateCard');
    if (!card || !actor) return;
    card.innerHTML =
      '<div class="admin-create">' +
        '<label class="field"><span>账号</span><input class="input" id="adminNewName" type="text" maxlength="32" pattern="[A-Za-z0-9_.-]{2,32}" placeholder="2–32 位字母、数字、点、横线" autocomplete="off"></label>' +
        '<label class="field"><span>初始密码</span><input class="input" id="adminNewPassword" type="password" minlength="6" maxlength="256" placeholder="至少 6 位" autocomplete="new-password"></label>' +
        '<label class="field"><span>权限</span><select class="select" id="adminNewRole">' +
          '<option value="user">使用者</option>' +
          (actor.role === 'owner' ? '<option value="admin">管理员</option>' : '') +
        '</select></label>' +
        '<button class="btn btn-primary" id="adminCreateBtn" type="button">创建账号</button>' +
      '</div>';
    document.getElementById('adminCreateBtn').addEventListener('click', createAccount);
  }

  function createAccount() {
    var name = document.getElementById('adminNewName');
    var password = document.getElementById('adminNewPassword');
    var role = document.getElementById('adminNewRole');
    var submit = document.getElementById('adminCreateBtn');
    if (!name || !password || !role || !submit) return;
    var username = name.value.trim();
    if (!/^[A-Za-z0-9_.-]{2,32}$/.test(username)) {
      EI.toast('账号需为 2–32 位字母、数字、点、横线或下划线', 'bad');
      name.focus();
      return;
    }
    if (password.value.length < 6) {
      EI.toast('密码至少 6 位', 'bad');
      password.focus();
      return;
    }
    submit.disabled = true;
    EI.api('/api/admin/accounts', {
      method: 'POST',
      body: { username: username, password: password.value, role: role.value }
    }).then(function () {
      EI.toast('已创建账号 ' + username);
      return load();
    }).catch(function (error) {
      EI.toast(error.message || '创建账号失败', 'bad');
    }).finally(function () {
      submit.disabled = false;
    });
  }

  function paintList() {
    var list = document.getElementById('adminList');
    if (!list || !data) return;
    list.innerHTML = '';
    if (!data.accounts.length) {
      list.append(el('div', 'empty small', '还没有账号。'));
      return;
    }
    data.accounts.forEach(function (account) {
      var row = el('div', 'item admin-item');
      row.append(el('span', 'avatar', String(account.username || '?').slice(0, 1).toUpperCase()));
      var who = el('div', 'grow');
      who.append(
        el('b', null, account.username),
        el('span', 'small muted', 'UID ' + String(account.uid).slice(0, 12) + ' · 创建于 ' + fmtTime(account.createdAt))
      );
      row.append(who, el('span', 'tag ' + (account.disabled ? 'warn' : 'ok'), account.disabled ? '已暂停' : '正常'));
      var roleWrap = el('span', 'admin-account-role');
      if (canChangeRole(account)) roleWrap.append(roleSelect(account));
      else roleWrap.append(roleTag(account.role));
      row.append(roleWrap);

      var ops = el('div', 'ops');
      if (account.uid === actor.uid) {
        ops.append(el('span', 'small muted', '当前账户'));
      } else if (canManage(account)) {
        var toggle = el('button', 'btn btn-sm', account.disabled ? '恢复' : '暂停');
        toggle.type = 'button';
        toggle.addEventListener('click', function () { toggleAccount(account); });
        var reset = el('button', 'btn btn-sm btn-ghost', '重置密码');
        reset.type = 'button';
        reset.addEventListener('click', function () { resetPassword(account); });
        ops.append(toggle, reset);
      } else {
        ops.append(el('span', 'small muted', '—'));
      }
      row.append(ops);
      list.append(row);
    });
  }

  function load() {
    if (loading) return Promise.resolve();
    loading = true;
    var list = document.getElementById('adminList');
    if (list && !data) {
      list.innerHTML = '';
      list.append(el('div', 'empty small', '正在读取账号…'));
    }
    return EI.api('/api/admin/accounts').then(function (result) {
      data = result;
      paintCreate();
      paintList();
      var count = document.getElementById('adminCount');
      if (count) count.textContent = result.accounts.length + ' 个账号';
      var note = document.getElementById('adminNote');
      if (note) {
        note.textContent = actor && actor.role === 'owner'
          ? '只有所有者可以授予或撤销管理员；所有者账号本身不能在这里修改。历史只读成员可以改回使用者或管理员。'
          : '管理员可以新增、暂停和重置使用者；只有所有者可以调整权限或管理管理员。';
      }
    }).catch(function (error) {
      if (list) {
        list.innerHTML = '';
        list.append(el('div', 'empty small', '账号读取失败：' + (error.message || '未知错误')));
      }
    }).finally(function () {
      loading = false;
    });
  }

  function buildShell(host) {
    if (!host) return;
    host.innerHTML =
      '<div class="card">' +
        '<div class="row wrap"><div class="grow"><b>权限模型</b>' +
        '<div class="small muted">权限由服务端校验；owner 最高，admin 管理使用者，user 只使用工作台。</div></div>' +
        '<button class="btn btn-sm" id="adminRefresh" type="button">刷新</button></div>' +
        '<div class="small" style="display:grid;gap:6px;margin-top:10px">' +
          '<div><span class="tag">所有者</span> <span class="muted">owner · 最高权限，可授予或撤销管理员</span></div>' +
          '<div><span class="tag ok">管理员</span> <span class="muted">admin · 新增、暂停、重置使用者；不能授予管理员</span></div>' +
          '<div><span class="tag">使用者</span> <span class="muted">user · 使用工作台，没有账户管理权限</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="section-head"><h2>新增账号</h2><span class="more small muted">只有 owner 可以创建管理员</span></div>' +
      '<div class="card" id="adminCreateCard"></div>' +
      '<div class="section-head"><h2>账号</h2><span class="more small muted" id="adminCount"></span></div>' +
      '<div class="list" id="adminList"></div>' +
      '<p class="small muted" id="adminNote" style="margin-top:12px"></p>';
    document.getElementById('adminRefresh').addEventListener('click', load);
  }

  /* 账户管理挂在设置页的 #settingsAdmin 容器里，侧栏不再有独立入口。 */
  EI.admin = {
    mount: function () {
      var host = document.getElementById('settingsAdmin');
      if (!host) return;
      var user = EI.state && EI.state.user;
      if (!user || (user.role !== 'owner' && user.role !== 'admin')) {
        host.hidden = true;
        host.innerHTML = '';
        return;
      }
      host.hidden = false;
      actor = user;
      if (!document.getElementById('adminList')) buildShell(host);
      load();
    },
    refresh: function () {
      if (actor && document.getElementById('adminList')) load();
    }
  };
})();
