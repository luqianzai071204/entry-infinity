/* Web Infinity · nav-model.js — 全站唯一的导航定义（侧栏、移动底栏、服务入口都从这里渲染） */
(function () {
  'use strict';
  var EI = (window.EI = window.EI || {});
  var MONITOR = ['owner', 'admin', 'viewer'];

  EI.NAV = [
    { key: 'overview', label: '总览', short: '首页', icon: 'overview', route: 'overview' },
    { key: 'library', label: '资料库', short: '资料库', icon: 'library', route: 'library' },
    { key: 'chat', label: '对话', short: '对话', icon: 'chat', route: 'chat' },
    { key: 'settings', label: '设置', short: '设置', icon: 'settings', route: 'settings' },
    { key: 'ops', label: '运维', short: '运维', icon: 'ops', route: 'ops', roles: MONITOR }
  ];
  EI.SERVICES = [
    { key: 'chat-infinity', label: 'Chat Infinity', href: '/chat/', icon: 'chat' },
    { key: 'dsh', label: 'DSH', href: '/dsh', icon: 'terminal', roles: ['owner', 'admin'] },
    { key: 'calibre', label: '书库', href: '/calibre/', icon: 'book' },
    { key: 'pdlm', label: 'PDLM 档案库', href: '/pdlm/', icon: 'library' }
  ];
  EI.canSee = function (item, role) {
    if (!item.roles) return true;
    return item.roles.indexOf(role) >= 0;
  };
  EI.visibleNav = function (role) {
    return EI.NAV.filter(function (item) { return EI.canSee(item, role); });
  };
  EI.visibleServices = function (role) {
    return EI.SERVICES.filter(function (item) { return EI.canSee(item, role); });
  };
})();
