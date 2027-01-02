// Only the shared workbench opts in. The local backup and phone picker keep their own UI.
(function (global) {
  'use strict';
  const nav = global.navigator;
  if (!global.matchMedia || /Android|iPhone|iPad|iPod/i.test(nav.userAgent) ||
      (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)) return;
  const media = global.matchMedia('(min-width: 781px)');
  const root = document.documentElement;
  const compact = () => media.matches && !global.YouziMobilePicking?.active();
  const listeners = new Set();
  function sync() {
    const next = compact();
    if (root.classList.contains('compact-desk') === next) return;
    root.classList.toggle('compact-desk', next);
    for (const fn of listeners) fn(next);
  }
  sync();
  if (media.addEventListener) media.addEventListener('change', sync);
  else media.addListener(sync);
  global.YouziMobilePicking?.onChange(sync);
  global.YouziDeskLayout = {compact, onChange(fn) { listeners.add(fn); }};
})(window);
