/* ZEUS MUSiC · interface language, shared by every window.
   Chinese is the source text: t('中文') returns it as written, or its English entry from the table in
   i18n-en.js (keys are the Chinese strings, as gettext does). {name} marks a value filled in from
   `vars`; an English entry may be a function, for plurals. Static text in the page is translated by
   apply(), which keeps the Chinese original, so the language can change back without a reload.
   Setting: localStorage 'zeus:lang' = 'system' | 'zh' | 'en'. 'system' follows the system language,
   which the native side passes in (window.__ZEUS_SYSLANG__): on Apple systems the web view reports
   the app's own localization instead. Load after i18n-en.js and before the page's own scripts. */
(() => {
  'use strict';
  const EN = (window.Zeus && window.Zeus.EN) || {};
  const KEY = 'zeus:lang';
  const ATTRS = ['aria-label', 'title', 'placeholder', 'alt', 'data-tip'];
  const MAC = document.documentElement.dataset.platform === 'macos';
  const has = k => Object.prototype.hasOwnProperty.call(EN, k);

  function readPref() {
    try { const v = JSON.parse(localStorage.getItem(KEY)); return v === 'zh' || v === 'en' ? v : 'system'; }
    catch (e) { return 'system'; }
  }
  function systemLang() {
    const sys = window.__ZEUS_SYSLANG__ || (navigator.languages && navigator.languages[0]) || navigator.language || 'zh';
    return String(sys).toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }
  let pref = readPref();
  let lang = pref === 'system' ? systemLang() : pref;

  const fill = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m)) : s);
  /* A key may carry a context after '|' where English needs one and Chinese does not ('专辑|单数': Album, '专辑': Albums) */
  const source = s => { const i = s.indexOf('|'); return i < 0 ? s : s.slice(0, i); };
  function t(s, vars) {
    if (lang !== 'en' || !has(s)) return fill(source(s), vars);
    const e = EN[s];
    return typeof e === 'function' ? e(vars || {}) : fill(e, vars);
  }
  /* Lists of names or formats: 、 in Chinese, a comma in English */
  const list = items => items.join(lang === 'en' ? ', ' : '、');

  /* Static text: the page's text nodes and labelled attributes present at start-up */
  const statics = [];
  function collect(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const key = n.nodeValue.trim();
      if (key && has(key)) statics.push({ node: n, orig: n.nodeValue, key });
    }
    for (const el of root.querySelectorAll('*')) {
      /* macOS wording for labels that name a Windows part: data-mac-label stands in for them */
      const mac = MAC && el.getAttribute('data-mac-label');
      for (const a of ATTRS) {
        const v = el.getAttribute(a) && (mac || el.getAttribute(a));
        if (v && (has(v) || mac)) statics.push({ el, attr: a, orig: v });
      }
    }
  }
  function apply() {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-Hans';
    for (const s of statics) {
      if (s.node) s.node.nodeValue = lang === 'en' ? s.orig.replace(s.key, t(s.key)) : s.orig;
      else s.el.setAttribute(s.attr, t(s.orig));
    }
  }

  const listeners = [];
  const T = window.__TAURI__;
  function tellNative() { if (T) T.core.invoke('set_language', { english: lang === 'en' }).catch(() => {}); }
  function update(next) {
    pref = next === 'zh' || next === 'en' ? next : 'system';
    const before = lang;
    lang = pref === 'system' ? systemLang() : pref;
    if (lang === before) return;
    apply();
    tellNative();
    for (const fn of listeners) { try { fn(lang); } catch (e) { console.error(e); } }
  }
  /* The setting changes in one window; every window follows */
  function setPref(next) {
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch (e) { /* storage unavailable */ }
    update(next);
    if (T) T.event.emit('zeus:lang', next).catch(() => {});
  }
  if (T) T.event.listen('zeus:lang', e => update(e.payload)).catch(() => {});
  window.addEventListener('languagechange', () => { if (pref === 'system') update('system'); });

  collect(document.body);
  /* The window title, while the page has not set its own (the main window shows the current track) */
  const TITLE = document.title;
  const applyTitle = () => { if (has(TITLE) && [TITLE, EN[TITLE]].includes(document.title)) document.title = t(TITLE); };
  apply();
  applyTitle();
  listeners.push(applyTitle);
  tellNative();

  window.Zeus = window.Zeus || {};
  window.Zeus.i18n = {
    t, list, setPref,
    get lang() { return lang; },
    get pref() { return pref; },
    onChange: fn => listeners.push(fn)
  };
})();
