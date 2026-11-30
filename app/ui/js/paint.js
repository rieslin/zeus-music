/* ZEUS MUSiC · background colour: the chosen palette (interface.backgrounds in the configuration) for
   the current theme, as CSS variables. Load in <head>, right after the theme is set. A page marked
   data-paint="surface" keeps its own text colours. */
(() => {
  'use strict';
  const C = window.__ZEUS_CONFIG__.interface;
  const SURFACE = { bg: '--bg', panel: '--panel', raised: '--raised', raised2: '--raised-2', raised3: '--raised-3', line: '--line', line2: '--line-2', menu: '--menu', activeHover: '--active-hover' };
  const INK = { ink: '--ink', ink2: '--ink-2', ink3: '--ink-3', inkOff: '--ink-off' };
  const valid = name => (Object.prototype.hasOwnProperty.call(C.backgrounds, name) ? name : null);

  function chosen() {
    try { return valid(JSON.parse(localStorage.getItem('zeus:background'))) || C.defaults.background; }
    catch (e) { return C.defaults.background; }
  }
  /* The palette of a background for a theme ('dark' or 'light') */
  const palette = (name, theme) => C.backgrounds[valid(name) || C.defaults.background][theme === 'light' ? 'light' : 'dark'];

  function apply(name) {
    const root = document.documentElement;
    const light = root.dataset.theme === 'light';
    const p = palette(name || chosen(), light ? 'light' : 'dark');
    const vars = root.dataset.paint === 'surface' ? SURFACE : Object.assign({}, SURFACE, INK);
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(v, p[k]);
    root.style.setProperty('--chrome', p.bg);
    root.style.setProperty('--sheet-bg', light ? p.panel : p.raised2);
  }

  apply();
  window.addEventListener('storage', e => { if (e.key === 'zeus:background' || e.key === 'zeus:theme') apply(); });
  window.ZeusPaint = { apply, chosen, palette, names: Object.keys(C.backgrounds) };
})();
