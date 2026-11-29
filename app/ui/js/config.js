/* ZEUS MUSiC · configuration and product details from the native side, and the text helpers every
   window shares. Load first. */
(() => {
  'use strict';
  const C = window.__ZEUS_CONFIG__;
  if (!C) throw new Error('ZEUS MUSiC configuration missing');

  /* A configured list of regular-expression fragments as one case-insensitive pattern */
  const words = list => (list && list.length ? new RegExp(list.join('|'), 'i') : /(?!)/);

  /* Glyph forms: Japanese for kana (the Unicode kana blocks), traditional Chinese for characters
     found only in traditional writing (the configured sample) */
  const KANA = /[぀-ヿㇰ-ㇿｦ-ﾟ]/;
  const HANT = new RegExp('[' + String(C.text.traditionalChinese).replace(/[\]\\^-]/g, '\\$&') + ']');
  const langOf = s => (KANA.test(s) ? 'ja' : HANT.test(s) ? 'zh-Hant' : '');

  window.Zeus = window.Zeus || {};
  window.Zeus.config = C;
  window.Zeus.product = window.__ZEUS_PRODUCT__ || {};
  window.Zeus.text = { KANA, langOf, words };
})();
