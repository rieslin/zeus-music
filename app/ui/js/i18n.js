/* ZEUS MUSiC · interface language. The text tables (app/i18n) and the system language come from the
   native side. t('key', vars) fills in {name}; {n:one|other} picks an English plural by the count n.
   Page text is marked with data-t="key", labelled attributes hold the key itself.
   Load after config.js, before the page's own scripts. */
(() => {
  'use strict';
  const TEXT = window.__ZEUS_TEXT__;
  if (!TEXT) throw new Error('ZEUS MUSiC interface text missing');
  const KEY = 'zeus:lang';
  const ATTRS = ['aria-label', 'title', 'placeholder', 'alt', 'data-tip'];
  const MAC = document.documentElement.dataset.platform === 'macos';
  const has = k => Object.prototype.hasOwnProperty.call(TEXT.zh, k);
  const valid = v => (v === 'zh' || v === 'en' || v === 'system' ? v : null);
  const DEFAULT = valid(window.Zeus.config.interface.defaults.language) || 'system';

  function readPref() {
    try { return valid(JSON.parse(localStorage.getItem(KEY))) || DEFAULT; }
    catch (e) { return DEFAULT; }
  }
  function systemLang() {
    const sys = window.__ZEUS_SYSLANG__ || (navigator.languages && navigator.languages[0]) || navigator.language || 'zh';
    return String(sys).toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }
  let pref = readPref();
  let lang = pref === 'system' ? systemLang() : pref;

  function fill(s, vars) {
    if (!vars) return s;
    return s.replace(/\{(\w+):([^|{}]*)\|([^{}]*)\}/g, (m, k, one, other) => (vars[k] != null ? (Number(vars[k]) === 1 ? one : other) : m))
      .replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
  }
  function t(key, vars) {
    const table = TEXT[lang] || TEXT.zh;
    let s = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : TEXT.zh[key];
    if (s == null) { console.error('interface text missing: ' + key); s = key; }
    return fill(s, vars);
  }
  /* Lists of names or formats, with the language's separator */
  const list = items => items.join(t('format.list-separator'));

  /* Static text: elements marked with data-t and labelled attributes present at start-up */
  const statics = [];
  function collect(root) {
    for (const el of root.querySelectorAll('[data-t]')) statics.push({ el, key: el.dataset.t });
    for (const el of root.querySelectorAll('*')) {
      /* macOS wording for labels that name a Windows part: data-mac-label stands in for them */
      const mac = MAC && el.getAttribute('data-mac-label');
      for (const a of ATTRS) {
        const v = el.getAttribute(a) && (mac || el.getAttribute(a));
        if (v && has(v)) statics.push({ el, attr: a, key: v });
      }
    }
  }
  function apply() {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-Hans';
    for (const s of statics) {
      if (s.attr) s.el.setAttribute(s.attr, t(s.key));
      /* text a script has since replaced (a track title in place of "Not Playing") stays as it is */
      else if (!s.el.textContent || [TEXT.zh[s.key], TEXT.en[s.key]].includes(s.el.textContent)) s.el.textContent = t(s.key);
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
  const applyTitle = () => { if (has(TITLE) && [TITLE, TEXT.zh[TITLE], TEXT.en[TITLE]].includes(document.title)) document.title = t(TITLE); };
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
