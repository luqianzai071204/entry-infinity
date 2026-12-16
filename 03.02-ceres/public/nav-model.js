/* Web Infinity · nav-model.js — 全站唯一的导航定义（侧栏、移动底栏、服务入口都从这里渲染） */
(function () {
  'use strict';
  var EI = (window.EI = window.EI || {});
  var MONITOR = ['owner', 'admin', 'viewer'];

  EI.NAV = [
    { key: 'overview', label: '总览', short: '首页', icon: 'overview', route: 'overview' },
    { key: 'library', label: '资料库', short: '资料库', icon: 'library', route: 'library' },
    // 2026-12-09 文档库并入页内视图（/pdlm/ 独立页仍保留给直链）
    { key: 'pdlm', label: '文档库', short: '文档库', icon: 'memo', route: 'pdlm' },
    // 2026-12-09 分享从服务区提升为主导航页内视图（/share/ 独立站保留给限期分享链接）
    { key: 'share', label: '分享', short: '分享', icon: 'spark', route: 'share' },
    { key: 'settings', label: '设置', short: '设置', icon: 'settings', route: 'settings' },
    { key: 'ops', label: '运维', short: '运维', icon: 'ops', route: 'ops', roles: MONITOR }
  ];
  EI.SERVICES = [
    // 只保留仍在外部的独立站点；知识库与分享已升为主导航
    { key: 'dsh', label: 'DSH', href: '/dsh', icon: 'terminal', roles: ['owner', 'admin'],
      desc: '工作模式 · 会话、文件与终端' },
    { key: 'calibre', label: '书库', href: '/calibre/', icon: 'book',
      desc: '电子书与阅读进度' }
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
