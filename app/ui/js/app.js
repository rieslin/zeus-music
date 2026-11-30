/* ZEUS MUSiC · main window. The library comes from the music server (library.js); playback runs in
   the native audio engine and arrives here as state events (bridge.js). */
(() => {
  'use strict';

  /* ======================================================================
     Utilities
     ====================================================================== */
  const B = window.Zeus.bridge, L = window.Zeus.library, M = window.Zeus.motion;
  const CFG = window.Zeus.config.interface, PRODUCT = window.Zeus.product;
  const I18N = window.Zeus.i18n, tr = I18N.t;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ESC[c]);
  const cssEsc = s => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const short = (str, n = 26) => (str.length > n ? str.slice(0, n - 1).trimEnd() + '…' : str);
  const pad2 = n => String(n).padStart(2, '0');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.documentElement;
  const MAC = root.dataset.platform === 'macos', IOS = root.dataset.platform === 'ios';

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
  }
  function fmtLong(sec) {
    sec = Math.round(sec || 0);
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? tr('count.h-hr-m-min', { h, m }) : tr('count.m-min-s-sec', { m, s });
  }
  function hash32(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('zeus:' + k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('zeus:' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  };

  /* Settings kept on this computer, starting from the configured defaults (the language has its own store) */
  const { language: _language, ...settingDefaults } = CFG.defaults;
  const settings = Object.assign({}, settingDefaults, store.get('settings') || {});
  function saveSettings() { store.set('settings', settings); store.set('theme', settings.theme); store.set('background', settings.background); }
  /* Windows: left-aligned taskbar icons leave no room for the taskbar player */
  let taskbarLeftAligned = false;
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const isLight = () => document.documentElement.dataset.theme === 'light';
  function resolveTheme() {
    const dark = settings.theme === 'dark' || (settings.theme === 'system' && darkQuery.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    window.ZeusPaint.apply(settings.background);
  }

  /* Colour conversion and contrast */
  function hexToRgb(hex) { const n = parseInt(String(hex || '#3f3f3f').slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    let h = 0, s = 0;
    if (mx !== mn) {
      const d = mx - mn;
      s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }
  function hslToRgb(h, s, l) {
    const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0), f(8), f(4)].map(v => Math.round(v * 255));
  }
  function luminance(rgb) {
    const c = rgb.map(v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); });
    return .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
  }
  const contrastWithWhite = rgb => 1.05 / (luminance(rgb) + .05);
  const rgbCss = ([r, g, b]) => `rgb(${r} ${g} ${b})`;
  const LIGHT_GRAPHITE = { top: 'rgb(236 232 224)', deep: 'rgb(245 242 236)', bar: 'rgb(240 236 229)' };
  const GRAPHITE_WASH = { top: 'rgb(63 63 63)', deep: 'rgb(40 40 40)', bar: 'rgb(36 36 36)', chroma: 0, light: LIGHT_GRAPHITE };

  /* Header wash from the cover colours: dark enough for white text in the dark theme,
     a pale tint of the same hue in the light theme. */
  function washFor(album) {
    if (!album || !(album.accent || album.color)) return GRAPHITE_WASH;
    if (album._wash) return album._wash;
    const cands = [album.accent, album.color].filter(Boolean).map(hex => {
      const [h, s, l] = rgbToHsl(hexToRgb(hex));
      return { h, s, l, chroma: s * (1 - Math.abs(2 * l - 1)) };
    }).sort((a, b) => b.chroma - a.chroma);
    const best = cands[0];
    let h, s, l;
    if (!best || best.chroma < .07) { h = best ? best.h : 0; s = .04; l = .25; }
    else { h = best.h; s = Math.min(best.s, .58); l = clamp(best.l, .2, .36); }
    let rgb = hslToRgb(h, s, l);
    while (contrastWithWhite(rgb) < 7.5 && l > .12) { l -= .02; rgb = hslToRgb(h, s, l); }
    const ls = Math.min(s, .42);
    return (album._wash = {
      top: rgbCss(rgb), deep: rgbCss(hslToRgb(h, s, l * .62)), bar: rgbCss(hslToRgb(h, s, l * .56)),
      chroma: best ? best.chroma : 0,
      light: { top: rgbCss(hslToRgb(h, ls, .86)), deep: rgbCss(hslToRgb(h, ls * .7, .94)), bar: rgbCss(hslToRgb(h, ls * .8, .9)) }
    });
  }
  /* The chosen background's own header wash, for the current theme */
  function ownWash() {
    const p = window.ZeusPaint.palette(window.ZeusPaint.chosen(), isLight() ? 'light' : 'dark');
    return { top: p.washTop, deep: p.washDeep, bar: p.washBar };
  }
  /* Header wash of a page: the cover colours as they are, mixed into the background's own wash,
     or the background's wash alone (pageColour of the chosen background) */
  function pageWash(wash) {
    const own = ownWash();
    if (!wash || wash === GRAPHITE_WASH) return own;
    const c = isLight() ? wash.light : wash;
    const mode = (CFG.backgrounds[window.ZeusPaint.chosen()] || {}).pageColour;
    if (mode === 'own') return own;
    if (mode !== 'blend') return c;
    const pct = Math.round(clamp(Number(CFG.coverBlend) || 0, 0, 1) * 100);
    const mix = k => `color-mix(in oklab, ${c[k]} ${pct}%, ${own[k]})`;
    return { top: mix('top'), deep: mix('deep'), bar: mix('bar') };
  }
  const tintOf = album => pageWash(washFor(album)).top;

  /* Language: pick Japanese or traditional Chinese glyph forms where the text calls for them */
  const { KANA, langOf: detectLang } = window.Zeus.text;
  const LATIN_ONLY = /^[\u0000-\u024f\u1e00-\u1eff\u2000-\u206f\u2160-\u218f\s]*$/;
  const langAttr = l => (l ? ` lang="${l}"` : '');

  /* Search normalisation: case, accents, ligatures and full-width forms */
  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/ß/g, 'ss').replace(/[’‘`´]/g, "'");
  }

  /* ======================================================================
     Library model
     ====================================================================== */
  function start(LIB) {
  const albums = LIB.albums;
  const ALB = new Map(), TRK = new Map(), ART = new Map(), ART_BY_NAME = new Map();
  const LYR = new Map();   /* track id → { state: 'loading' | 'done' | 'error', data, message } */
  for (const a of albums) { const c = L.cachedColors(a.cover); if (c) [a.color, a.accent] = c; }

  for (const a of albums) {
    a.lang = detectLang(a.title) || detectLang(a.albumArtist) || (a.tracks.some(t => KANA.test(t.title)) ? 'ja' : '');
    a.artistLang = detectLang(a.albumArtist) || a.lang;
    a.nTitle = norm(a.title);
    a.nArtist = norm(a.albumArtist);
    a.n = a.nTitle + ' ' + a.nArtist;
    const perDisc = {};
    a.tracks.forEach((t, i) => {
      t.album = a;
      t.idx = i;
      t.pos = perDisc[t.disc] = (perDisc[t.disc] || 0) + 1;
      t.lang = detectLang(t.title) || a.lang;
      t.nTitle = norm(t.title);
      t.nArtist = norm(t.artist);
      t.nComposer = norm(t.composer);
      t.n = [t.nTitle, t.nArtist, t.nComposer].join(' ');
      TRK.set(t.id, t);
    });
    ALB.set(a.id, a);
  }
  for (const ar of LIB.artists) {
    ar.albumObjs = ar.albums.map(id => ALB.get(id)).filter(Boolean).sort((x, y) => y.year - x.year);
    ar.lang = detectLang(ar.name) || (ar.albumObjs[0] && ar.albumObjs[0].artistLang) || '';
    ar.n = norm(ar.name);
    ar.trackCount = ar.albumObjs.reduce((n, a) => n + a.tracks.length, 0);
    ART.set(ar.id, ar);
    ART_BY_NAME.set(ar.name, ar);
  }
  for (const a of albums) a.artist = ART_BY_NAME.get(a.albumArtist) || null;

  const displayArtist = t => (L.isVarious(t.artist) && t.composer ? t.composer : t.artist);

  /* Instrumental: what the lyrics lookup found wins; otherwise the library rules */
  function isInstrumental(t) {
    const known = LYR.get(t.id);
    if (known && known.state === 'done' && known.data) return !!known.data.instrumental;
    return L.instrumentalByRule(t);
  }

  /* Popular tracks: most played on the server first, then a stable pick */
  function popularFor(ar) {
    if (ar._pop) return ar._pop;
    const pool = [];
    for (const a of ar.albumObjs) for (const t of a.tracks) if (!L.instrumentalTitle(t.title)) pool.push(t);
    pool.sort((x, y) => (y.playCount || 0) - (x.playCount || 0) || hash32(x.id) - hash32(y.id));
    return (ar._pop = pool.slice(0, 10));
  }

  /* Playlists from the server */
  const PL = new Map();
  let PLAYLISTS = [];
  function preparePlaylist(p) {
    p.duration = p.tracks.reduce((s, t) => s + t.duration, 0);
    p.n = norm(p.title);
    const c = p.tracks.find(t => washFor(t.album).chroma > .12) || p.tracks[0];
    p.colorAlbum = c ? c.album : null;
    return p;
  }
  function setPlaylists(list) {
    PLAYLISTS = list.map(preparePlaylist).sort((x, y) => L.collator.compare(x.title, y.title));
    PL.clear();
    for (const p of PLAYLISTS) PL.set(p.id, p);
  }
  setPlaylists(LIB.playlists || []);

  /* Recently played: the server's history, updated as tracks play */
  let recent = (LIB.recent || []).filter(id => ALB.has(id));
  let recentSearches = store.get('searches') || [];
  function pushRecent(id) {
    recent = L.pushRecent(recent, id);
  }
  function pushRecentSearch(q) {
    q = q.trim(); if (!q) return;
    recentSearches = [q, ...recentSearches.filter(x => x !== q)].slice(0, CFG.recentSearches);
    store.set('searches', recentSearches);
  }

  /* Categories from the library's folder layout, most albums first */
  const CATS = L.categories(albums);
  function byCategory(cat) { return albums.filter(a => a.category === cat).sort((x, y) => y.year - x.year || x.title.localeCompare(y.title)); }
  function topArtists() { return LIB.artists.filter(a => !L.isVarious(a.name)).slice().sort((x, y) => y.albumObjs.length - x.albumObjs.length || y.trackCount - x.trackCount).slice(0, 12); }

  /* Context keys describe what a play button plays: album:<id>, playlist:<id>, artist:<id>, search:<query>, track:<id> */
  function ctxTracks(key) {
    const i = key.indexOf(':'), type = key.slice(0, i), id = key.slice(i + 1);
    if (type === 'album') return (ALB.get(id) || { tracks: [] }).tracks;
    if (type === 'playlist') return (PL.get(id) || { tracks: [] }).tracks;
    if (type === 'artist') { const ar = ART.get(id); return ar ? popularFor(ar) : []; }
    if (type === 'search') return searchAll(id).tracks.map(h => h.o);
    return [];
  }
  function ctxLabel(key) {
    if (!key) return '';
    const i = key.indexOf(':'), type = key.slice(0, i), id = key.slice(i + 1);
    if (type === 'album') return (ALB.get(id) || {}).title || '';
    if (type === 'playlist') return (PL.get(id) || {}).title || '';
    if (type === 'artist') return (ART.get(id) || {}).name || '';
    if (type === 'search') return tr('search.search-results');
    return '';
  }

  /* Search */
  let searchMemo = { q: null, res: null };
  const WORD_EDGE = /[\s\-–(（)）『』「」・/,.:;!?'"＂]/;
  function score(n, q) {
    if (!n) return 0;
    if (n === q) return 100;
    const i = n.indexOf(q);
    if (i < 0) return 0;
    const startEdge = i === 0 || WORD_EDGE.test(n[i - 1]);
    const endEdge = i + q.length >= n.length || WORD_EDGE.test(n[i + q.length]);
    if (i === 0) return endEdge ? 90 : 80;
    if (startEdge) return endEdge ? 75 : 60;
    return 40;
  }
  function scoreTerms(fields, q, terms) {
    let best = 0;
    for (const [n, w] of fields) best = Math.max(best, score(n, q) * w);
    if (!best && terms.length > 1) {
      const all = fields.map(f => f[0]).join(' ');
      if (terms.every(t => all.includes(t))) best = 30;
    }
    return best;
  }
  function searchAll(rawQ) {
    if (searchMemo.q === rawQ) return searchMemo.res;
    const q = norm(rawQ.trim()), terms = q.split(/\s+/).filter(Boolean);
    const res = { albums: [], artists: [], tracks: [], playlists: [], top: null, total: 0 };
    if (q) {
      for (const a of albums) { const s = scoreTerms([[a.nTitle, 1], [a.nArtist, .8]], q, terms); if (s) res.albums.push({ type: 'album', o: a, s }); }
      for (const ar of LIB.artists) { const s = scoreTerms([[ar.n, 1]], q, terms); if (s) res.artists.push({ type: 'artist', o: ar, s: s + Math.min(6, ar.albumObjs.length) }); }
      for (const p of PLAYLISTS) { const s = scoreTerms([[p.n, 1]], q, terms); if (s) res.playlists.push({ type: 'playlist', o: p, s }); }
      for (const a of albums) for (const t of a.tracks) {
        const s = scoreTerms([[t.nTitle, 1], [t.nArtist, .7], [t.nComposer, .6]], q, terms);
        if (s) res.tracks.push({ type: 'track', o: t, s });
      }
      const bySc = (x, y) => y.s - x.s;
      res.albums.sort((x, y) => bySc(x, y) || y.o.year - x.o.year);
      res.artists.sort(bySc);
      res.playlists.sort(bySc);
      res.tracks.sort(bySc);
      const weight = { artist: 1.2, album: 1, playlist: 1, track: .9 };
      const firsts = [res.artists[0], res.albums[0], res.playlists[0], res.tracks[0]].filter(Boolean);
      res.top = firsts.sort((x, y) => y.s * weight[y.type] - x.s * weight[x.type])[0] || null;
      res.total = res.albums.length + res.artists.length + res.tracks.length + res.playlists.length;
    }
    searchMemo = { q: rawQ, res };
    return res;
  }

  /* ======================================================================
     Templates
     ====================================================================== */
  const icon = (n, cls = '') => `<svg class="i${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const PH_SVG = '<svg viewBox="0 0 100 100" aria-hidden="true"><circle class="ph-ring" cx="50" cy="50" r="36"/><circle class="ph-ring" cx="50" cy="50" r="26"/><circle class="ph-ring" cx="50" cy="50" r="16"/><circle class="ph-dot" cx="50" cy="50" r="3"/></svg>';
  const SEP = '<span class="sep" aria-hidden="true">·</span>';

  const coverSize = cls => (/hero-cover|browse-art|rp-art/.test(cls) ? 600 : /thumb/.test(cls) ? 120 : 300);
  function cover(a, cls = '') {
    if (a && a.cover) return `<img class="cover${cls ? ' ' + cls : ''}" src="${esc(B.coverUrl(a.cover, coverSize(cls)))}" alt="" loading="lazy" decoding="async" draggable="false" style="--ph:${esc(a.color || '')}" onerror="this.classList.add('is-broken')">`;
    return `<span class="cover cover-ph${cls ? ' ' + cls : ''}" role="img" aria-label="${tr('page.no-artwork')}">${PH_SVG}</span>`;
  }
  function artistAvatar(ar, cls = '') {
    const a = ar.albumObjs.find(x => x.cover);
    return a ? cover(a, 'round' + (cls ? ' ' + cls : '')) : `<span class="avatar-ph${cls ? ' ' + cls : ''}">${icon('user')}</span>`;
  }
  function playlistArt(p, cls = '') {
    const seen = [];
    for (const t of p.tracks) { if (t.album.cover && !seen.includes(t.album)) seen.push(t.album); if (seen.length === 4) break; }
    if (!p.tracks.length) return `<span class="cover cover-pl${cls ? ' ' + cls : ''}" role="img" aria-label="${tr('page.empty-playlist')}">${icon('playlist')}</span>`;
    if (seen.length < 4) return cover(seen[0] || p.tracks[0].album, cls);
    return `<span class="mosaic${cls ? ' ' + cls : ''}">${seen.map(a => `<img src="${esc(B.coverUrl(a.cover, 300))}" alt="" loading="lazy" decoding="async" draggable="false">`).join('')}</span>`;
  }
  const fab = (key, label, cls = 'fab') =>
    `<button class="${cls}" data-play="${esc(key)}" aria-label="${esc(tr('playback.play-name', { name: label }))}">${icon('play', 'i-play')}${icon('pause', 'i-pause')}</button>`;
  function artistLinks(name, lang, cls = '') {
    const ar = ART_BY_NAME.get(name);
    return ar ? `<a class="${cls}" href="#artist/${ar.id}"${langAttr(lang)}>${esc(name)}</a>` : `<span class="${cls}"${langAttr(lang)}>${esc(name)}</span>`;
  }

  function albumCard(a, sub) {
    const href = '#album/' + a.id, key = 'album:' + a.id;
    return `<div class="card" data-href="${href}" data-key="${key}" data-menu="${key}">
      <div class="card-art">${cover(a)}${fab(key, a.title)}</div>
      <a class="card-title ell" href="${href}"${langAttr(a.lang)}>${esc(a.title)}</a>
      <div class="card-sub ell"${langAttr(sub ? '' : a.artistLang)}>${sub || esc(a.year + ' · ' + a.albumArtist)}</div>
    </div>`;
  }
  function artistCard(ar) {
    const href = '#artist/' + ar.id, key = 'artist:' + ar.id;
    return `<div class="card" data-href="${href}" data-key="${key}" data-menu="${key}">
      <div class="card-art">${artistAvatar(ar)}${fab(key, ar.name)}</div>
      <a class="card-title ell" href="${href}"${langAttr(ar.lang)}>${esc(ar.name)}</a>
      <div class="card-sub ell">${tr('library.artist')}</div>
    </div>`;
  }
  function playlistCard(p) {
    const href = '#playlist/' + p.id, key = 'playlist:' + p.id;
    return `<div class="card" data-href="${href}" data-key="${key}" data-menu="${key}">
      <div class="card-art">${playlistArt(p)}${fab(key, p.title)}</div>
      <a class="card-title ell" href="${href}">${esc(p.title)}</a>
      <div class="card-sub ell">${tr('library.playlist')} · ${tr('count.n-tracks-short', { n: p.tracks.length })}</div>
    </div>`;
  }
  function quickItem(kind, o) {
    if (kind === 'playlist') {
      const key = 'playlist:' + o.id;
      return `<div class="quick-item" data-href="#playlist/${o.id}" data-key="${key}" data-menu="${key}" data-tint="${tintOf(o.colorAlbum)}">${playlistArt(o)}<span class="quick-title">${esc(o.title)}</span>${fab(key, o.title)}</div>`;
    }
    const key = 'album:' + o.id;
    return `<div class="quick-item" data-href="#album/${o.id}" data-key="${key}" data-menu="${key}" data-tint="${tintOf(o)}">${cover(o)}<span class="quick-title" data-trunc${langAttr(o.lang)}>${esc(o.title)}</span>${fab(key, o.title)}</div>`;
  }
  function shelf(title, cards, more = '', titleLang = '') {
    if (!cards.length) return '';
    return `<section class="section shelf"><div class="section-head"><h2 class="section-title"${langAttr(titleLang)}>${title}</h2>${more}</div><div class="grid">${cards.join('')}</div></section>`;
  }

  function trackRow(t, i, o) {
    const a = t.album, subName = displayArtist(t);
    const subAr = ART_BY_NAME.get(subName);
    const subLang = detectLang(subName) || a.artistLang;
    const sub = subAr ? `<a href="#artist/${subAr.id}">${esc(subName)}</a>` : esc(subName);
    return `<div class="row" role="row" tabindex="0" data-track="${t.id}" data-i="${i}" data-menu="track:${t.id}">
      <div class="c-num"><span class="num">${o.albumNumbers ? t.pos : i + 1}</span><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span><button class="row-play" data-row-play tabindex="-1" aria-label="${esc(tr('playback.play-name', { name: t.title }))}">${icon('play', 'i-play')}${icon('pause', 'i-pause')}</button></div>
      <div class="c-title">${o.cover ? cover(a, 'thumb') : ''}<div class="t-text"><span class="t-name ell"${langAttr(t.lang)}>${esc(t.title)}</span><span class="t-sub ell"${langAttr(subLang)}>${sub}</span></div></div>
      ${o.album ? `<div class="c-album"><a class="ell" href="#album/${a.id}"${langAttr(a.lang)}>${esc(a.title)}</a></div>` : ''}
      <div class="c-dur">${fmtTime(t.duration)}</div>
      <div class="c-more"><button class="icon-btn sm" data-row-more data-tip="${tr('playback.more')}" aria-label="${tr('playback.more')}">${icon('more')}</button></div>
    </div>`;
  }
  function trackTable(tracks, key, o = {}) {
    let html = `<div class="tracks${o.album ? ' with-album' : ''}${o.collapsed ? ' is-collapsed' : ''}" role="grid" aria-label="${tr('library.tracks')}" data-list="${esc(key)}">`;
    if (o.head !== false) {
      html += `<div class="thead" role="row"><div class="c-num">#</div><div class="c-title">${tr('page.title')}</div>${o.album ? `<div class="c-album">${tr('library.album')}</div>` : ''}<div class="c-dur"><span data-tip="${tr('page.duration')}" aria-label="${tr('page.duration')}">${icon('clock')}</span></div><div></div></div>`;
    }
    let disc = null;
    tracks.forEach((t, i) => {
      if (o.discs && t.disc !== disc) { disc = t.disc; html += `<div class="disc-sep" role="row">${icon('disc')}${tr('count.disc-n', { n: disc })}</div>`; }
      html += trackRow(t, i, o);
    });
    return html + '</div>';
  }
  function actionRow(key, label, menuKey) {
    return `<div class="actions">${fab(key, label, 'fab fab-lg')}
      <button class="icon-btn lg" data-act="shuffle" data-shuffle-btn data-tip="${tr('playback.turn-on-shuffle')}" aria-label="${tr('playback.shuffle')}" aria-pressed="false">${icon('shuffle')}</button>
      <button class="icon-btn lg" data-menu-btn="${esc(menuKey)}" data-tip="${tr('playback.more')}" aria-label="${tr('playback.more')}">${icon('more')}</button></div>`;
  }
  function heroTitle(text, lang) {
    const latin = LATIN_ONLY.test(text) ? ' is-latin' : '';
    return `<h1 class="hero-title display${latin}" data-fit data-trunc${langAttr(lang)}>${esc(text)}</h1>`;
  }
  const topbarHTML = (key, title, lang) =>
    `${fab(key, title, 'fab fab-sm')}<span class="topbar-title ell"${langAttr(lang)}>${esc(title)}</span>`;

  /* ======================================================================
     Views
     ====================================================================== */
  function viewHome(params) {
    const cat = CATS.includes(params.get('cat')) ? params.get('cat') : '';
    const chips = [['', tr('library.all')], ...CATS.map(c => [c, L.categoryLabel(c)])]
      .map(([v, l]) => `<button class="chip${v === cat ? ' is-active' : ''}" data-home-cat="${esc(v)}" aria-pressed="${v === cat}">${esc(l)}</button>`).join('');
    let html = `<div class="home-top">${CATS.length ? `<div class="home-chips" role="group" aria-label="${tr('library.categories')}">${chips}</div>` : ''}`;
    if (!cat) {
      const recentAlbums = recent.map(id => ALB.get(id)).filter(Boolean);
      const fill = albums.filter(a => !recent.includes(a.id)).sort((x, y) => hash32(x.id) - hash32(y.id));
      const quickAlbums = [...recentAlbums, ...fill].slice(0, Math.max(0, 8 - Math.min(PLAYLISTS.length, 4)));
      const quick = [...PLAYLISTS.slice(0, 4).map(p => ['playlist', p]), ...quickAlbums.map(a => ['album', a])].slice(0, 8);
      html += `<div class="quick">${quick.map(([k, o]) => quickItem(k, o)).join('')}</div></div>`;
      html += shelf(tr('page.recently-played'), recentAlbums.slice(0, 12).map(a => albumCard(a)));
      if (CATS.length) {
        for (const c of CATS) {
          const list = byCategory(c);
          html += shelf(esc(L.categoryLabel(c)), list.slice(0, 12).map(a => albumCard(a)), `<a class="link-more" href="#home?cat=${encodeURIComponent(c)}">${tr('page.show-all')}</a>`);
        }
      } else {
        html += `<section class="section"><div class="section-head"><h2 class="section-title">${tr('library.albums')}</h2><span class="section-note">${tr('count.n-albums', { n: albums.length })}</span></div>
          <div class="grid">${albums.slice().sort((x, y) => x.title.localeCompare(y.title)).map(a => albumCard(a)).join('')}</div></section>`;
      }
      html += shelf(tr('library.playlists'), PLAYLISTS.map(playlistCard));
      html += shelf(tr('library.artists'), topArtists().map(artistCard));
    } else {
      const list = byCategory(cat);
      html += `</div><div class="cat-head"><h1 class="cat-title">${esc(L.categoryLabel(cat))}</h1><span class="section-note">${tr('count.n-albums', { n: list.length })}</span></div>
        <section class="section" style="margin-top:12px"><div class="grid">${list.map(a => albumCard(a)).join('')}</div></section>`;
    }
    return { kind: 'home', html };
  }

  function viewAlbum(id) {
    const a = ALB.get(id);
    if (!a) return viewMissing();
    const key = 'album:' + a.id;
    const meta = [
      artistLinks(a.albumArtist, a.artistLang, 'strong'),
      `<span>${a.year}</span>`, `<span>${esc(L.categoryLabel(a.category))}</span>`,
      `<span>${tr('count.n-tracks-d', { n: a.tracks.length, d: fmtLong(a.duration) })}</span>`
    ].join(SEP);
    const formats = I18N.list([...new Set(a.tracks.map(t => t.format.toUpperCase()))]);
    const others = a.artist ? a.artist.albumObjs.filter(x => x !== a) : [];
    const html = `
      <header class="hero"><div class="hero-art">${cover(a, 'hero-cover')}</div>
        <div class="hero-text">${heroTitle(a.title, a.lang)}<div class="hero-meta">${meta}</div></div></header>
      ${actionRow(key, a.title, key)}
      ${trackTable(a.tracks, key, { albumNumbers: true, discs: a.discs > 1 })}
      <div class="album-foot"><p class="strong">${tr('count.year-short', { y: a.year })}</p><p>${tr('count.n-tracks-d', { n: a.tracks.length, d: fmtLong(a.duration) })}${SEP}${formats}${a.discs > 1 ? SEP + tr('count.n-discs', { n: a.discs }) : ''}</p></div>
      ${shelf(tr('page.more-by-name', { name: `<span${langAttr(a.artistLang)}>${esc(a.albumArtist)}</span>` }), others.slice(0, 12).map(x => albumCard(x, esc(String(x.year)))),
        a.artist && others.length ? `<a class="link-more" href="#artist/${a.artist.id}">${tr('page.show-all')}</a>` : '')}`;
    return { kind: 'album', html, wash: washFor(a), washAlbum: a, top: topbarHTML(key, a.title, a.lang) };
  }

  function viewArtist(id) {
    const ar = ART.get(id);
    if (!ar) return viewMissing();
    const key = 'artist:' + ar.id;
    const pop = popularFor(ar);
    const cats = esc(I18N.list([...new Set(ar.albumObjs.map(a => L.categoryLabel(a.category)))]));
    const html = `
      <header class="hero"><div class="hero-art">${artistAvatar(ar, 'hero-cover')}</div>
        <div class="hero-text">${heroTitle(ar.name, ar.lang)}<div class="hero-meta"><span>${tr('library.artist')}</span>${SEP}<span>${tr('count.albums-tracks-short', { a: ar.albumObjs.length, n: ar.trackCount })}</span>${SEP}<span>${cats}</span></div></div></header>
      ${actionRow(key, ar.name, key)}
      <section class="section" style="margin-top:8px"><div class="section-head"><h2 class="section-title">${tr('page.popular-tracks')}</h2></div>
        ${trackTable(pop, key, { cover: true, album: true, head: false, collapsed: pop.length > 5 })}
        ${pop.length > 5 ? `<button class="btn-text" data-act="artist-more">${tr('page.show-more')}</button>` : ''}</section>
      <section class="section"><div class="section-head"><h2 class="section-title">${tr('library.albums')}</h2><span class="section-note">${tr('count.n-albums', { n: ar.albumObjs.length })}</span></div>
        <div class="grid">${ar.albumObjs.map(a => albumCard(a, esc(`${a.year} · ${L.categoryLabel(a.category)}`))).join('')}</div></section>`;
    const a0 = ar.albumObjs.find(x => x.cover) || ar.albumObjs[0];
    return { kind: 'artist', html, wash: washFor(a0), washAlbum: a0, top: topbarHTML(key, ar.name, ar.lang) };
  }

  function viewPlaylist(id) {
    const p = PL.get(id);
    if (!p) return viewMissing();
    const key = 'playlist:' + p.id;
    const body = p.tracks.length
      ? trackTable(p.tracks, key, { cover: true, album: true })
      : `<div class="empty empty-inline">${icon('playlist')}<p class="empty-title">${tr('page.this-playlist-has-no-tracks-yet')}</p></div>`;
    const html = `
      <header class="hero"><div class="hero-art">${playlistArt(p, 'hero-cover')}</div>
        <div class="hero-text">${heroTitle(p.title, '')}${p.desc ? `<p class="hero-desc">${esc(p.desc)}</p>` : ''}
          <div class="hero-meta"><span class="strong">${tr('library.playlist')}</span>${SEP}<span>${p.tracks.length ? tr('count.n-tracks-d', { n: p.tracks.length, d: fmtLong(p.duration) }) : tr('count.n-tracks-short', { n: 0 })}</span></div></div></header>
      ${actionRow(key, p.title, key)}
      ${body}`;
    return { kind: 'playlist', html, wash: washFor(p.colorAlbum), washAlbum: p.colorAlbum, top: topbarHTML(key, p.title, '') };
  }

  function topResult(hit) {
    const o = hit.o;
    let href, key, art, title, lang, type, sub;
    if (hit.type === 'artist') { href = '#artist/' + o.id; key = 'artist:' + o.id; art = artistAvatar(o); title = o.name; lang = o.lang; type = tr('library.artist'); sub = tr('count.n-albums', { n: o.albumObjs.length }); }
    else if (hit.type === 'album') { href = '#album/' + o.id; key = 'album:' + o.id; art = cover(o); title = o.title; lang = o.lang; type = tr('library.album'); sub = esc(o.albumArtist); }
    else if (hit.type === 'playlist') { href = '#playlist/' + o.id; key = 'playlist:' + o.id; art = playlistArt(o); title = o.title; lang = ''; type = tr('library.playlist'); sub = tr('count.n-tracks-short', { n: o.tracks.length }); }
    else { href = '#album/' + o.album.id; key = 'track:' + o.id; art = cover(o.album); title = o.title; lang = o.lang; type = tr('library.track'); sub = esc(displayArtist(o)); }
    return `<div class="sr-top" data-href="${href}" data-key="${esc(key)}" data-menu="${esc(key)}">${art}
      <div style="min-width:0"><div class="sr-top-title ell"${langAttr(lang)}>${esc(title)}</div>
      <div class="sr-top-sub"><span class="sr-type">${type}</span><span class="ell">${sub}</span></div></div>${fab(key, title)}</div>`;
  }

  function viewSearch(q, params) {
    q = (q || '').trim();
    if (!q) {
      const tiles = CATS.map(c => {
        const list = byCategory(c);
        const a = list.find(x => x.cover && washFor(x).chroma > .12) || list.find(x => x.cover) || list[0];
        return `<div class="browse-tile" data-href="#home?cat=${encodeURIComponent(c)}" style="--tile:${washFor(a).top}"><div class="browse-name">${esc(L.categoryLabel(c))}</div><div class="browse-count">${tr('count.n-albums', { n: list.length })}</div>${cover(a, 'browse-art')}</div>`;
      }).join('');
      const recentHTML = recentSearches.length ? `<section class="section"><div class="section-head"><h2 class="section-title">${tr('search.recent-searches')}</h2></div><div class="recent-searches">${recentSearches.map(s => `<a class="chip" href="#search/${encodeURIComponent(s)}">${esc(s)}</a>`).join('')}</div></section>` : '';
      const browseHTML = tiles ? `<section class="section"><div class="section-head"><h2 class="section-title">${tr('search.browse-categories')}</h2></div><div class="browse">${tiles}</div></section>` : '';
      return { kind: 'search', html: `<div class="search-page">${recentHTML}${browseHTML}</div>` };
    }
    const res = searchAll(q);
    if (!res.total) {
      return { kind: 'search', html: `<div class="empty">${icon('search')}<p class="empty-title">${tr('search.no-results-found-for-q', { q: esc(q) })}</p><p class="empty-text">${tr('search.check-the-spelling-or-try-a')}</p></div>` };
    }
    const type = params.get('type') || 'all';
    const types = [['all', tr('library.all'), res.total], ['tracks', tr('library.tracks'), res.tracks.length], ['albums', tr('library.albums'), res.albums.length], ['artists', tr('library.artists'), res.artists.length], ['playlists', tr('library.playlists'), res.playlists.length]].filter(t => t[2]);
    const chips = `<div class="search-chips" role="group" aria-label="${tr('search.result-type')}">${types.map(([v, l]) => `<button class="chip${v === type ? ' is-active' : ''}" data-search-type="${v}" aria-pressed="${v === type}">${l}</button>`).join('')}</div>`;
    const key = 'search:' + q;
    let body = '';
    if (type === 'tracks') {
      const limit = CFG.searchTrackLimit, shown = res.tracks.slice(0, limit).map(h => h.o);
      body = `<section class="section" style="margin-top:20px">${trackTable(shown, key, { cover: true, album: true })}${res.tracks.length > limit ? `<p class="list-note">${tr('count.showing-the-first-limit-of-n', { n: res.tracks.length, limit })}</p>` : ''}</section>`;
    } else if (type === 'albums') {
      body = `<section class="section" style="margin-top:20px"><div class="grid">${res.albums.map(h => albumCard(h.o)).join('')}</div></section>`;
    } else if (type === 'artists') {
      body = `<section class="section" style="margin-top:20px"><div class="grid">${res.artists.map(h => artistCard(h.o)).join('')}</div></section>`;
    } else if (type === 'playlists') {
      body = `<section class="section" style="margin-top:20px"><div class="grid">${res.playlists.map(h => playlistCard(h.o)).join('')}</div></section>`;
    } else {
      const four = res.tracks.slice(0, 4).map(h => h.o);
      body = `<div class="sr-grid">
        <section class="section"><div class="section-head"><h2 class="section-title">${tr('search.top-result')}</h2></div>${topResult(res.top)}</section>
        <section class="section sr-tracks"><div class="section-head"><h2 class="section-title">${tr('library.tracks')}</h2>${res.tracks.length > 4 ? `<button class="link-more" data-search-type="tracks">${tr('page.show-all')}</button>` : ''}</div>
          ${four.length ? trackTable(four, key, { cover: true, head: false }) : `<p class="section-note">${tr('search.no-matching-tracks')}</p>`}</section></div>
        ${shelf(tr('library.artists'), res.artists.slice(0, 12).map(h => artistCard(h.o)), res.artists.length > 6 ? `<button class="link-more" data-search-type="artists">${tr('page.show-all')}</button>` : '')}
        ${shelf(tr('library.albums'), res.albums.slice(0, 12).map(h => albumCard(h.o)), res.albums.length > 6 ? `<button class="link-more" data-search-type="albums">${tr('page.show-all')}</button>` : '')}
        ${shelf(tr('library.playlists'), res.playlists.map(h => playlistCard(h.o)))}`;
    }
    return { kind: 'search', html: `<div class="search-page">${chips}${body}</div>` };
  }

  /* Lyrics: fetched by the native side (server first, then LRCLIB if allowed) and cached there */
  function requestLyrics(t, force) {
    const known = LYR.get(t.id);
    if (known && !force && known.state !== 'error') return;
    LYR.set(t.id, { state: 'loading' });
    B.lyrics({ id: t.id, title: t.title, artist: t.artist, album: t.album.title, duration: t.duration, online: !!settings.lyricsOnline })
      .then(data => LYR.set(t.id, { state: 'done', data }))
      .catch(err => LYR.set(t.id, { state: 'error', message: String(err && err.message || err) }))
      .then(() => {
        if (cur() !== t) return;
        syncLyricsInfo(t);
        if (current.v.kind === 'lyrics') render({ transition: false });
      });
  }
  function lyricsShell(t, w, inner) {
    return { kind: 'lyrics', wash: w, washAlbum: t.album, html: inner };
  }
  function lyricsMessage(t, w, ic, title, text, action) {
    return lyricsShell(t, w, `<div class="ly-empty">${icon(ic)}<h1 class="ly-empty-title">${title}</h1><p class="ly-empty-text">${text}</p>${action || ''}</div>`);
  }
  function viewLyrics() {
    const t = cur();
    if (!t) {
      return { kind: 'lyrics', wash: GRAPHITE_WASH, html: `<div class="ly-empty">${icon('lyrics')}<h1 class="ly-empty-title">${tr('lyrics.lyrics')}</h1><p class="ly-empty-text">${tr('lyrics.nothing-playing')}</p></div>` };
    }
    const w = washFor(t.album);
    const name = `“<span${langAttr(t.lang)}>${esc(t.title)}</span>”`;
    if (isInstrumental(t)) return lyricsMessage(t, w, 'note', tr('lyrics.instrumental'), tr('lyrics.name-is-an-instrumental-piece-without', { name }));
    const known = LYR.get(t.id);
    if (!known || known.state === 'loading') {
      requestLyrics(t);
      return lyricsShell(t, w, `<div class="ly-empty"><span class="spinner spinner-lg" aria-hidden="true"></span><h1 class="ly-empty-title">${tr('lyrics.finding-lyrics')}</h1><p class="ly-empty-text">${name}</p></div>`);
    }
    if (known.state === 'error') {
      return lyricsMessage(t, w, 'lyrics', tr('lyrics.lyrics-are-unavailable-right-now'), esc(known.message), `<button class="chip ly-retry" data-act="lyrics-retry">${tr('lyrics.try-again')}</button>`);
    }
    const d = known.data;
    if (!d || !d.lines.length) {
      const text = settings.lyricsOnline
        ? tr('lyrics.neither-the-server-nor-the-online', { name })
        : tr('lyrics.the-server-has-no-lyrics-for', { name });
      return lyricsMessage(t, w, 'lyrics', tr('lyrics.no-lyrics-found'), text, settings.lyricsOnline ? '' : `<a class="chip ly-retry" href="#settings">${tr('lyrics.open-settings')}</a>`);
    }
    const lang = detectLang(d.lines.map(l => l.text).join('')) || t.lang;
    const lines = d.lines.map((l, i) => {
      const at = d.synced && l.time != null ? ` data-lt="${l.time.toFixed(2)}"` : '';
      if (!l.text) return d.synced ? `<p class="ly-line ly-gap"${at} data-li="${i}" aria-label="${tr('lyrics.instrumental-break')}"><i></i><i></i><i></i></p>` : '<p class="ly-line ly-blank"></p>';
      return `<p class="ly-line${d.synced ? '' : ' ly-static'}"${at} data-li="${i}">${esc(l.text)}</p>`;
    }).join('');
    const source = d.source === 'lrclib' ? tr('lyrics.lyrics-from-lrclib-a-public-lyrics') : tr('lyrics.lyrics-from-the-music-file');
    const head = `<div class="ly-head">${cover(t.album)}<div style="min-width:0"><div class="ly-head-title ell"${langAttr(t.lang)}>${esc(t.title)}</div><div class="ly-head-sub ell"${langAttr(t.album.artistLang)}>${esc(displayArtist(t))}</div></div></div>`;
    const html = d.synced
      ? `<div class="lyrics is-flow">${head}<div class="ly-viewport"><div class="ly-lines"${langAttr(lang)}>${lines}</div><p class="ly-note">${source}</p></div></div>`
      : `<div class="lyrics is-static">${head}<div class="ly-lines"${langAttr(lang)}>${lines}</div><p class="ly-note">${source}</p></div>`;
    return lyricsShell(t, w, html);
  }

  /* Settings */
  function viewSettings() {
    const s = B.current || {};
    const seg = (name, value, label) => `<button class="seg-btn${settings[name] === value ? ' is-active' : ''}" data-setting="${name}" data-value="${value}" aria-pressed="${settings[name] === value}">${label}</button>`;
    const langSeg = (value, label) => `<button class="seg-btn${I18N.pref === value ? ' is-active' : ''}" data-lang-pref="${value}" aria-pressed="${I18N.pref === value}"${value === 'system' ? '' : ` lang="${value === 'en' ? 'en' : 'zh-Hans'}"`}>${label}</button>`;
    /* Background colours as swatches, each in the current theme */
    const swatches = `<div class="swatches" role="group" aria-label="${tr('settings.background')}">${window.ZeusPaint.names.map(k => {
      const name = tr(CFG.backgrounds[k].name), on = window.ZeusPaint.chosen() === k;
      const Lp = window.ZeusPaint.palette(k, 'light'), Dp = window.ZeusPaint.palette(k, 'dark');
      return `<button class="swatch" data-setting="background" data-value="${k}" aria-pressed="${on}" aria-label="${name}" data-tip="${name}" style="background:linear-gradient(135deg, ${Lp.bg} 0 50%, ${Dp.panel} 50% 100%)"></button>`;
    }).join('')}</div>`;
    const sw = (name, label, note) => `<div class="set-row"><div class="set-text"><div class="set-label">${label}</div>${note ? `<div class="set-note">${note}</div>` : ''}</div>
      <button class="switch${settings[name] ? ' is-on' : ''}" role="switch" aria-checked="${!!settings[name]}" data-toggle-setting="${name}" aria-label="${label}"><span class="switch-knob"></span></button></div>`;
    const html = `<div class="settings">
      <h1 class="page-title">${tr('nav.settings')}</h1>
      <section class="set-section"><h2 class="set-title">${tr('settings.music-server')}</h2>
        ${serverRows(s)}
        <div class="set-row"><div class="set-text"><div class="set-label">${tr('settings.account')}</div><div class="set-note">${esc(s.user || '')}</div></div><button class="btn-secondary" data-act="logout">${tr('settings.disconnect')}</button></div>
        <div class="set-row"><div class="set-text"><div class="set-label">${tr('nav.library')}</div><div class="set-note">${tr('count.a-albums-n-tracks-p-playlists', { a: albums.length, n: TRK.size, p: PLAYLISTS.length })}</div></div><button class="btn-secondary" data-act="reload-library">${tr('settings.reload')}</button></div>
      </section>
      <section class="set-section"><h2 class="set-title">${tr('settings.appearance')}</h2>
        <div class="set-row"><div class="set-text"><div class="set-label">${tr('settings.theme')}</div></div>
          <div class="seg" role="group" aria-label="${tr('settings.theme')}">${seg('theme', 'system', tr('settings.system'))}${seg('theme', 'dark', tr('settings.dark'))}${seg('theme', 'light', tr('settings.light'))}</div></div>
        <div class="set-row"><div class="set-text"><div class="set-label">${tr('settings.background')}</div></div>${swatches}</div>
        <div class="set-row"><div class="set-text"><div class="set-label">${tr('settings.language')}</div></div>
          <div class="seg" role="group" aria-label="${tr('settings.language')}">${langSeg('system', tr('settings.system'))}${langSeg('zh', tr('settings.language-chinese'))}${langSeg('en', tr('settings.language-english'))}</div></div>
      </section>
      <section class="set-section"><h2 class="set-title">${tr('lyrics.lyrics')}</h2>
        ${sw('lyricsOnline', tr('settings.find-lyrics-online'), tr('settings.lyrics-online-privacy'))}
      </section>
      ${IOS ? '' : `<section class="set-section"><h2 class="set-title">${MAC ? tr('settings.mini-player-and-menu-bar') : tr('settings.mini-player-and-taskbar')}</h2>
        ${sw('miniOnTop', tr('settings.keep-mini-player-on-top'))}
        ${MAC
          ? sw('dock', tr('settings.show-player-in-menu-bar'))
          : sw('dock', tr('settings.show-player-in-taskbar'), taskbarLeftAligned ? tr('settings.taskbar-left-aligned') : '')}
      </section>`}
      <section class="set-section"><h2 class="set-title">${tr('settings.about')}</h2>
        <div class="set-row"><div class="set-text"><div class="set-label">${esc(PRODUCT.name)} ${esc(PRODUCT.version)}</div><div class="set-note">${esc(PRODUCT.copyright)} · ${tr('settings.released-under-the-gnu-general-public')}</div></div></div>
      </section>
    </div>`;
    return { kind: 'settings', html };
  }

  /* Server addresses: the preferred one, the alternate, and which of them is in use */
  function serverRows(s) {
    const list = s.servers || (s.server ? [s.server] : []);
    const note = addr => `${esc(addr)}${list.length > 1 && addr === s.server ? ` <span class="set-inuse">· ${tr('settings.in-use')}</span>` : ''}`;
    return `<div class="set-row" data-server-rows><div class="set-text"><div class="set-label">${tr('settings.server-address')}</div><div class="set-note tnum">${note(list[0] || '')}</div></div><button class="btn-secondary" data-act="edit-servers">${tr('settings.edit')}</button></div>
        <div class="set-row"><div class="set-text"><div class="set-label">${tr('settings.alternate-address')}</div><div class="set-note tnum">${list[1] ? note(list[1]) : tr('settings.not-set')}</div></div></div>`;
  }
  async function editServers() {
    const s = B.current || {}, list = s.servers || [s.server];
    await ask({
      title: tr('settings.edit-server-addresses'),
      label: tr('settings.server-address'), value: list[0] || '', placeholder: 'http://192.168.1.10:4533',
      label2: tr('settings.alternate-address-optional'), value2: list[1] || '', placeholder2: 'http://100.64.0.10:4533',
      ok: tr('playlist.save'),
      submit: async ([a, b]) => {
        const r = await B.setServers([a, b]);
        if (r.unreachable.length) toast(tr('settings.saved-address-unreachable', { address: r.unreachable.join(', ') }));
        if (current.v.kind === 'settings') render({ transition: false, keepScroll: true });
        return null;
      }
    });
  }
  /* The address in use changed (another network): the settings page shows it */
  document.addEventListener('zeus:session', () => { if (current.v.kind === 'settings') render({ transition: false, keepScroll: true }); });

  function viewMissing() {
    return { kind: 'none', html: `<div class="empty">${icon('disc')}<p class="empty-title">${tr('page.page-not-found')}</p><p class="empty-text">${tr('page.the-item-this-link-points-to')}</p><a class="chip" href="#home">${tr('nav.back-to-home')}</a></div>` };
  }

  /* ======================================================================
     Router and motion
     ====================================================================== */
  const mainEl = $('#main'), viewEl = $('#view'), scroller = $('#scroller'), topbar = $('#topbar');
  let current = { r: { name: '', path: '', params: new URLSearchParams() }, v: { kind: '' } };
  let navIdx = 0, navMax = 0;
  /* Where each history entry was left (scroll position, expanded track list), for Back and Forward.
     `shownIdx` is the entry whose page is in the document: a page transition applies a moment after the address changes. */
  const navLeft = new Map();
  let shownIdx = 0;
  function leavePage() {
    const list = $('.tracks', viewEl);
    navLeft.set(shownIdx, { y: scroller.scrollTop, expanded: !!$('[data-act="artist-more"]', viewEl) && !!list && !list.classList.contains('is-collapsed') });
  }
  function setArtistMore(btn, expanded) {
    btn.parentElement.querySelector('.tracks').classList.toggle('is-collapsed', !expanded);
    btn.textContent = expanded ? tr('page.show-less') : tr('page.show-more');
  }

  function parseRoute() {
    let raw = location.hash.replace(/^#/, '');
    let qs = '';
    const qi = raw.indexOf('?');
    if (qi >= 0) { qs = raw.slice(qi + 1); raw = raw.slice(0, qi); }
    const parts = raw.split('/');
    let arg = parts.slice(1).join('/');
    try { arg = decodeURIComponent(arg); } catch (e) { /* keep raw */ }
    return { name: parts[0] || 'home', arg, params: new URLSearchParams(qs), path: raw || 'home' };
  }
  function buildView(r) {
    switch (r.name) {
      case 'home': return viewHome(r.params);
      case 'album': return viewAlbum(r.arg);
      case 'artist': return viewArtist(r.arg);
      case 'playlist': return viewPlaylist(r.arg);
      case 'search': return viewSearch(r.arg, r.params);
      case 'lyrics': return viewLyrics();
      case 'settings': return viewSettings();
      default: return viewMissing();
    }
  }
  function navigate(hash, opts = {}) {
    if (hash === location.hash && !opts.force) { scroller.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' }); return; }
    if (current.r.name === 'search' && current.r.arg && !hash.startsWith('#search')) pushRecentSearch(current.r.arg);
    if (opts.replace) history.replaceState({ i: navIdx }, '', hash);
    else {
      leavePage();
      navIdx++; navMax = navIdx;
      for (const i of [...navLeft.keys()]) if (i >= navIdx) navLeft.delete(i);
      history.pushState({ i: navIdx }, '', hash);
    }
    render({ transition: opts.transition !== false, source: opts.source });
  }
  window.addEventListener('popstate', e => {
    leavePage();
    navIdx = (e.state && e.state.i) || 0;
    if (navIdx > navMax) navMax = navIdx;
    render({ transition: true, restore: navLeft.get(navIdx) });
  });

  function render(opts = {}) {
    const r = parseRoute();
    const v = buildView(r);
    opts.idx = navIdx;
    const canAnimate = opts.transition && typeof document.startViewTransition === 'function' && !reduceMotion.matches && document.visibilityState === 'visible';
    if (!canAnimate) { applyView(r, v, opts); return; }
    /* Prepare the outgoing page: the title always enters fresh; the clicked artwork becomes the shared cover */
    const oldTitle = $('.hero-title', viewEl);
    if (oldTitle) oldTitle.style.viewTransitionName = 'none';
    let src = opts.source && opts.source.isConnected ? opts.source : null;
    if (src && !['album', 'artist', 'playlist'].includes(r.name)) src = null;
    if (src) {
      const oldHero = $('.hero-cover', viewEl);
      if (oldHero && oldHero !== src) oldHero.style.viewTransitionName = 'none';
      src.style.viewTransitionName = 'hero-cover';
    }
    try {
      const vt = document.startViewTransition(() => { if (src) src.style.viewTransitionName = ''; applyView(r, v, opts); });
      vt.ready.catch(err => console.warn('View transition skipped:', err && err.message));
    } catch (e) {
      if (src) src.style.viewTransitionName = '';
      applyView(r, v, opts);
    }
  }

  function setWash(wash) {
    /* The lyrics page always takes the cover's own colours */
    const w = mainEl.dataset.kind === 'lyrics' && wash && wash !== GRAPHITE_WASH ? (isLight() ? wash.light : wash) : pageWash(wash);
    mainEl.style.setProperty('--wash', w.top);
    mainEl.style.setProperty('--wash-deep', w.deep);
    mainEl.style.setProperty('--wash-bar', w.bar);
  }
  function applyView(r, v, opts) {
    lyricsUnmount();
    mainEl.dataset.kind = v.kind;
    setWash(v.wash);
    const lt = v.kind === 'lyrics' && cur();
    if (lt) lyWash.set(lt.album.cover, isLight());
    lyWash.show(!!lt);
    /* The page's own colour comes first when it has not been measured yet */
    const wa = v.washAlbum;
    if (wa && !wa.color && wa.cover) {
      L.computeColors(wa.cover).then(c => {
        if (!c) return;
        [wa.color, wa.accent] = c;
        wa._wash = null;
        if (current.v === v) { v.wash = washFor(wa); setWash(v.wash); }
      });
    }
    if (v.kind === 'home' && current.v.kind !== 'home') mainEl.style.setProperty('--tint', ownWash().top);
    viewEl.innerHTML = v.html;
    topbar.innerHTML = v.top || '';
    topbar.classList.remove('is-on');
    current = { r, v };
    shownIdx = opts.idx;
    fitTitles();
    const left = opts.restore;
    if (left) {
      const more = left.expanded && $('[data-act="artist-more"]', viewEl);
      if (more) setArtistMore(more, true);
      scroller.scrollTop = left.y;
    } else if (!opts.keepScroll) scroller.scrollTop = 0;
    syncNav();
    syncToggles();
    syncPlayingMarkers();
    syncSidebarActive();
    syncSearchField();
    if (v.kind === 'lyrics') lyricsMount();
    onScroll();
  }

  function fitTitle(el) {
    el.classList.remove('is-wrap');
    for (const s of [96, 84, 72, 64, 56, 48]) {
      el.style.fontSize = s + 'px';
      if (el.scrollWidth <= el.clientWidth + 1) return;
    }
    el.classList.add('is-wrap');
    for (const s of [48, 42, 36, 32]) {
      el.style.fontSize = s + 'px';
      if (el.scrollHeight <= el.clientHeight + 2) return;
    }
  }
  function fitTitles() {
    $$('.hero-title[data-fit]', viewEl).forEach(fitTitle);
    const hero = $('.hero', viewEl);
    mainEl.style.setProperty('--hero-h', (hero ? hero.offsetHeight : 340) + 'px');
  }

  let scrollRaf = 0;
  function onScroll() {
    scrollRaf = 0;
    const y = scroller.scrollTop;
    const hero = $('.hero', viewEl);
    const heroH = hero ? hero.offsetHeight : 320;
    if (current.v.kind !== 'lyrics') mainEl.style.setProperty('--fade', clamp(y / (heroH * .95), 0, 1).toFixed(3));
    else mainEl.style.setProperty('--fade', '0');
    if (current.v.top) topbar.classList.toggle('is-on', y > heroH - 40);
    const th = $('.thead', viewEl);
    if (th) th.classList.toggle('is-stuck', th.getBoundingClientRect().top - scroller.getBoundingClientRect().top <= 64.5 && y > 0);
  }
  scroller.addEventListener('scroll', () => { if (!scrollRaf) scrollRaf = requestAnimationFrame(onScroll); }, { passive: true });

  function syncNav() {
    $('#btnBack').disabled = navIdx <= 0;
    $('#btnFwd').disabled = navIdx >= navMax;
    $('#btnHome').classList.toggle('is-active', current.r.name === 'home');
    $('#btnSettings').classList.toggle('is-active', current.r.name === 'settings');
  }

  /* ======================================================================
     Player: a mirror of the native engine's state
     ====================================================================== */
  const P = { queue: [], qv: 0, idx: -1, pos: 0, basePos: 0, posAt: 0, playing: false, buffering: false, shuffle: false, repeat: 'off', vol: .7, muted: false, ctx: store.get('ctx') || '' };
  const cur = () => P.queue[P.idx] || null;
  const progressEl = $('#progress'), volumeEl = $('#volume'), btnLyrics = $('#btnLyrics');

  const toWire = t => ({ id: t.id, title: t.title, artist: displayArtist(t), album: t.album.title, albumId: t.album.id, coverArt: t.album.cover || null, duration: t.duration, suffix: t.format || null });
  /* A queued track that is no longer in the library still plays; give it a minimal shape */
  function fromWire(w) {
    const t = TRK.get(w.id);
    if (t) return t;
    const album = ALB.get(w.albumId) || { id: w.albumId, title: w.album, cover: w.coverArt, tracks: [], category: '', lang: '', artistLang: '', discs: 1, year: 0 };
    return { id: w.id, title: w.title, artist: w.artist, composer: '', duration: w.duration, format: w.suffix || '', album, lang: detectLang(w.title), pos: 0, disc: 1, idx: 0 };
  }
  function setPos(v) { P.basePos = P.pos = Math.max(0, v || 0); P.posAt = performance.now(); }

  function applyState(s) {
    const before = cur();
    const queueChanged = !!s.queue;
    if (s.queue) { P.queue = s.queue.map(fromWire); P.qv = s.queueVersion; }
    P.idx = s.index == null ? -1 : s.index;
    P.playing = !!s.playing;
    P.buffering = !!s.buffering;
    P.shuffle = !!s.shuffle;
    P.repeat = s.repeat || 'off';
    if (!P.muted || s.volume > 0) { P.vol = s.volume; P.muted = s.volume === 0 && P.muted; }
    /* Volume, pause and the like report the position as it was; only a jump (a seek from elsewhere) recentres the lyrics */
    const jumped = Math.abs((s.position || 0) - livePos()) > 1.5;
    setPos(s.position);
    if (cur() !== before) trackChanged();
    else {
      if (queueChanged) renderRP();
      syncPlayState();
      syncPlayingMarkers();
      tickUI();
      lyricsTick(jumped);
    }
    syncToggles();
    syncVolume();
  }

  function playTracks(list, start, ctx) {
    if (!list || !list.length) return;
    P.ctx = ctx || '';
    store.set('ctx', P.ctx);
    B.player('setQueue', { tracks: list.map(toWire), index: clamp(start, 0, list.length - 1), play: true });
  }
  function playCtx(key) {
    if (key.startsWith('track:')) {
      const t = TRK.get(key.slice(6));
      if (!t) return;
      if (cur() === t) { togglePlay(); return; }
      playTracks(t.album.tracks, t.idx, 'album:' + t.album.id);
      return;
    }
    if (P.ctx === key && cur()) { togglePlay(); return; }
    const list = ctxTracks(key);
    playTracks(list, P.shuffle ? Math.floor(Math.random() * list.length) : 0, key);
  }
  function setShuffle(on) { B.player('shuffle', { on }); }
  function cycleRepeat() { B.player('repeat', { mode: P.repeat === 'off' ? 'all' : P.repeat === 'all' ? 'one' : 'off' }); }
  function togglePlay() {
    if (!cur()) { const a = ALB.get(recent[0]) || albums[0]; if (a) playTracks(a.tracks, 0, 'album:' + a.id); return; }
    B.player('toggle');
  }
  function next() { if (cur()) B.player('next'); }
  function prev() { if (cur()) B.player('prev'); }
  function seek(sec) {
    const t = cur();
    if (!t) return;
    setPos(clamp(sec, 0, t.duration - .25));
    tickUI();
    lyricsTick(true);
    B.player('seek', { position: P.pos });
  }
  function playNext(tracks) {
    if (!tracks.length) return;
    if (!cur()) { playTracks(tracks, 0, ''); return; }
    B.player('enqueue', { tracks: tracks.map(toWire), next: true });
    toast(tracks.length === 1 ? tr('queue.name-will-play-next', { name: short(tracks[0].title) }) : tr('queue.n-tracks-will-play-next', { n: tracks.length }));
  }
  function addToQueue(tracks) {
    if (!tracks.length) return;
    if (!cur()) { playTracks(tracks, 0, ''); return; }
    B.player('enqueue', { tracks: tracks.map(toWire), next: false });
    toast(tracks.length === 1 ? tr('queue.added-name-to-the-queue', { name: short(tracks[0].title) }) : tr('queue.added-n-tracks-to-the-queue', { n: tracks.length }));
  }
  function removeFromQueue(qi) { if (qi !== P.idx && P.queue[qi]) B.player('remove', { index: qi }); }
  function jumpTo(qi) { if (P.queue[qi]) B.player('jump', { index: qi }); }

  function trackChanged() {
    const t = cur();
    if (t && P.playing) pushRecent(t.album.id);
    if (t && !isInstrumental(t)) requestLyrics(t);
    renderBar();
    renderRP();
    syncPlayState();
    syncPlayingMarkers();
    tickUI();
    if (current.v.kind === 'lyrics') render({ transition: true });
    document.title = t ? `${t.title} · ${displayArtist(t)}` : 'ZEUS MUSiC';
  }
  function syncPlayState() {
    const on = P.playing && !!cur();
    root.classList.toggle('is-playing', on);
    lyWash.playing = on;
    root.classList.toggle('is-buffering', P.buffering);
    const b = $('#btnPlay');
    b.dataset.tip = on ? tr('playback.pause') : tr('playback.play');
    b.setAttribute('aria-label', b.dataset.tip);
    $$('.q-item.is-now').forEach(el => el.classList.toggle('is-paused', !on));
  }

  /* Between engine updates (four per second) the position advances locally for smooth motion */
  setInterval(() => {
    const t = cur();
    if (!P.playing || P.buffering || !t) return;
    P.pos = Math.min(t.duration, P.basePos + (performance.now() - P.posAt) / 1000);
    tickUI();
    lyricsTick(false);
  }, 200);

  function setSlider(el, v) { el.style.setProperty('--v', clamp(v, 0, 1).toFixed(4)); }
  let progressDragging = false;
  function tickUI() {
    const t = cur();
    if (!progressDragging) {
      setSlider(progressEl, t ? P.pos / t.duration : 0);
      $('#tCur').textContent = fmtTime(t ? P.pos : 0);
    }
    progressEl.setAttribute('aria-valuenow', Math.floor(P.pos));
    progressEl.setAttribute('aria-valuetext', `${fmtTime(P.pos)} / ${fmtTime(t ? t.duration : 0)}`);
  }
  function syncVolume() {
    const v = P.muted ? 0 : P.vol;
    setSlider(volumeEl, v);
    volumeEl.setAttribute('aria-valuenow', Math.round(v * 100));
    const name = v === 0 ? 'vol-mute' : v < .5 ? 'vol-lo' : 'vol-hi';
    const b = $('#btnMute');
    b.querySelector('use').setAttribute('href', '#i-' + name);
    b.dataset.tip = v === 0 ? tr('playback.unmute') : tr('playback.mute');
    b.setAttribute('aria-label', b.dataset.tip);
  }

  /* Lyrics view: timed lines flow (motion.js); the flowing colour of the cover sits behind them */
  let ly = null, userScrollUntil = 0, autoScrollUntil = 0, lyFlow = null;
  const lyWash = new M.Wash($('#lyWash'));
  function livePos() {
    const t = cur();
    if (!t) return 0;
    return P.playing && !P.buffering ? Math.min(t.duration, P.basePos + (performance.now() - P.posAt) / 1000) : P.pos;
  }
  const lyJob = () => { if (lyFlow) lyFlow.update(livePos()); };
  function lyricsMount() {
    if (lyFlow) { lyFlow.destroy(); lyFlow = null; }
    const vp = $('.ly-viewport', viewEl);
    if (vp) {
      const lines = $$('.ly-line', vp);
      lyFlow = new M.LyricFlow(vp, lines, lines.map(l => (l.dataset.lt == null ? null : +l.dataset.lt)), { anchor: .3, extra: $$('.ly-note', vp) });
      lyFlow.update(livePos(), true);
      M.addJob(lyJob);
      ly = null;
      return;
    }
    const lines = $$('.ly-line[data-lt]', viewEl);
    ly = lines.length ? { lines, times: lines.map(l => +l.dataset.lt), idx: -1 } : null;
    userScrollUntil = 0;
    lyricsTick(true, true);
  }
  /* The lyrics view is left or rendered again: its flow stops */
  function lyricsUnmount() {
    if (lyFlow) { lyFlow.destroy(); lyFlow = null; }
    M.removeJob(lyJob);
  }
  addEventListener('resize', () => { if (lyFlow) lyFlow.measure(); });
  function lyricsTick(force, instant) {
    if (lyFlow) { if (current.v.kind === 'lyrics') lyFlow.update(livePos(), force); return; }
    if (!ly || current.v.kind !== 'lyrics' || !ly.lines[0].isConnected) return;
    let idx = 0;
    for (let i = 0; i < ly.times.length; i++) if (ly.times[i] <= P.pos + .05) idx = i;
    if (idx === ly.idx && !force) return;
    ly.idx = idx;
    ly.lines.forEach((l, i) => { l.classList.toggle('is-past', i < idx); l.classList.toggle('is-now', i === idx); });
    if (Date.now() < userScrollUntil && !force) return;
    const line = ly.lines[idx];
    const top = line.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const target = Math.max(0, top - scroller.clientHeight * .4);
    autoScrollUntil = Date.now() + 900;
    scroller.scrollTo({ top: target, behavior: instant || reduceMotion.matches ? 'auto' : 'smooth' });
  }
  ['wheel', 'touchmove'].forEach(ev => scroller.addEventListener(ev, () => { userScrollUntil = Date.now() + 2500; }, { passive: true }));

  /* ======================================================================
     Panels: player bar, right panel, sidebar
     ====================================================================== */
  function renderBar() {
    const t = cur();
    const left = $('#pbLeft');
    if (!t) {
      left.innerHTML = '';
      $('#tDur').textContent = '0:00';
      progressEl.classList.add('is-disabled');
      return;
    }
    progressEl.classList.remove('is-disabled');
    const a = t.album, who = displayArtist(t);
    const fresh = left.dataset.track !== t.id;
    left.dataset.track = t.id;
    left.innerHTML = `<a class="pb-cover" href="#album/${a.id}" aria-label="${esc(tr('playback.open-album-name', { name: a.title }))}">${cover(a, 'thumb' + (fresh ? ' cover-enter' : ''))}</a>
      <div class="pb-text"><a class="pb-title ell" href="#album/${a.id}"${langAttr(t.lang)}>${esc(t.title)}</a>
      <div class="pb-artist ell">${artistLinks(who, detectLang(who) || a.artistLang)}</div></div>`;
    $('#tDur').textContent = fmtTime(t.duration);
    progressEl.setAttribute('aria-valuemax', Math.floor(t.duration));
    syncLyricsButton(t);
  }
  function syncLyricsButton(t) {
    const inst = isInstrumental(t);
    btnLyrics.classList.toggle('is-disabled', inst);
    btnLyrics.setAttribute('aria-disabled', String(inst));
    btnLyrics.dataset.tip = inst ? tr('lyrics.instrumental-no-lyrics') : tr('lyrics.lyrics');
    btnLyrics.setAttribute('aria-label', inst ? tr('lyrics.lyrics-instrumental-no-lyrics') : tr('lyrics.lyrics'));
  }
  /* What is known about the playing track's lyrics, as shown in the panel */
  function lyricsNote(t) {
    const known = LYR.get(t.id);
    return isInstrumental(t) ? tr('lyrics.instrumental')
      : known && known.state === 'done' ? (known.data && known.data.lines.length ? (known.data.synced ? tr('lyrics.synced') : tr('lyrics.not-synced')) : tr('lyrics.not-found-short'))
      : known && known.state === 'loading' ? tr('lyrics.searching') : '';
  }
  /* The lyrics lookup answered: the lyrics button and the panel's lyrics line follow; nothing else is drawn again */
  function syncLyricsInfo(t) {
    syncLyricsButton(t);
    const info = $('.rp-info', rpanel);
    if (!info) return;
    const note = lyricsNote(t);
    $$('[data-rp-lyrics]', info).forEach(el => el.remove());
    if (note) info.insertAdjacentHTML('beforeend', lyricsRow(note));
  }
  const lyricsRow = note => `<dt data-rp-lyrics>${tr('lyrics.lyrics')}</dt><dd data-rp-lyrics>${note}</dd>`;

  let rpMode = 'now', rpTrack = '';
  const rpanel = $('#rpanel');
  /* After a panel slides, re-fit the page title to the new width */
  for (const el of [$('#sidebar'), rpanel]) el.addEventListener('transitionend', e => { if (e.target === el && e.propertyName === 'width') { fitTitles(); onScroll(); } });
  function qItem(t, qi, now) {
    return `<div class="q-item${now ? ' is-now' : ''}" data-qi="${qi}" data-menu="track:${t.id}">${cover(t.album)}
      <div class="q-text"><div class="q-title ell"${langAttr(t.lang)}>${esc(t.title)}</div><div class="q-sub ell"${langAttr(t.album.artistLang)}>${esc(displayArtist(t))}</div></div>
      ${now ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>' : `<button class="icon-btn sm" data-q-remove="${qi}" data-tip="${tr('queue.remove-from-queue')}" aria-label="${tr('queue.remove-from-queue')}">${icon('x')}</button>`}</div>`;
  }
  function renderRP() {
    if (root.classList.contains('rp-hidden')) return;
    const t = cur();
    const prevBody = $('.rp-body', rpanel);
    const keep = prevBody && rpanel.dataset.mode === rpMode ? prevBody.scrollTop : 0;
    const head = `<div class="rp-head"><div class="rp-tabs" role="tablist">
        <button class="rp-tab" role="tab" aria-selected="${rpMode === 'now'}" data-rp-mode="now">${tr('playback.now-playing')}</button>
        <button class="rp-tab" role="tab" aria-selected="${rpMode === 'queue'}" data-rp-mode="queue">${tr('queue.queue')}</button></div>
      <button class="icon-btn" data-act="rp-close" data-tip="${tr('playback.close-panel')}" aria-label="${tr('playback.close-panel')}">${icon('x')}</button></div>`;
    let body;
    if (!t) body = `<div class="rp-empty"><strong>${tr('playback.nothing-playing')}</strong></div>`;
    else if (rpMode === 'now') body = nowPlayingHTML(t);
    else body = queueHTML(t);
    rpanel.innerHTML = head + `<div class="rp-body scroll">${body}</div>`;
    rpTrack = t ? t.id : '';
    rpanel.dataset.mode = rpMode;
    $('.rp-body', rpanel).scrollTop = keep;
    syncPlayState();
  }
  function nowPlayingHTML(t) {
    const a = t.album, who = displayArtist(t);
    const up = P.queue.slice(P.idx + 1, P.idx + 4);
    const lyr = lyricsNote(t);
    return `<a class="rp-cover" href="#album/${a.id}" aria-label="${esc(tr('playback.open-album-name', { name: a.title }))}">${cover(a, 'rp-art' + (rpTrack !== t.id ? ' cover-enter' : ''))}</a>
      <div class="rp-title-row"><div class="rp-title-text"><a class="rp-title ell" href="#album/${a.id}"${langAttr(t.lang)}>${esc(t.title)}</a>
        <div class="rp-artist ell">${artistLinks(who, detectLang(who) || a.artistLang)}</div></div>
        <button class="icon-btn" data-menu-btn="track:${t.id}" data-tip="${tr('playback.more')}" aria-label="${tr('playback.more')}">${icon('more')}</button></div>
      <section class="rp-section"><div class="rp-section-head"><h3 class="rp-section-title">${tr('library.album')}</h3></div>
        <a class="q-album" href="#album/${a.id}">${cover(a)}<div class="q-text"><div class="q-title ell"${langAttr(a.lang)}>${esc(a.title)}</div><div class="q-sub ell">${a.year} · ${tr('count.n-tracks-short', { n: a.tracks.length })}</div></div></a></section>
      <section class="rp-section"><div class="rp-section-head"><h3 class="rp-section-title">${tr('page.track-info')}</h3></div>
        <dl class="rp-info">${t.composer ? `<dt>${tr('page.composer')}</dt><dd>${esc(t.composer)}</dd>` : ''}
          <dt>${tr('page.position')}</dt><dd>${a.discs > 1 ? tr('count.disc-d-track-n', { d: t.disc, n: t.pos }) : tr('count.track-n', { n: t.pos })}</dd>
          <dt>${tr('page.duration')}</dt><dd class="tnum">${fmtTime(t.duration)}</dd>
          <dt>${tr('page.format')}</dt><dd>${esc((t.format || '').toUpperCase())}</dd>
          ${lyr ? lyricsRow(lyr) : ''}</dl></section>
      <section class="rp-section"><div class="rp-section-head"><h3 class="rp-section-title">${tr('queue.up-next')}</h3><button class="link-more" data-rp-mode="queue">${tr('queue.open-queue')}</button></div>
        ${up.length ? up.map((u, k) => qItem(u, P.idx + 1 + k, false)).join('') : `<p class="section-note">${tr('queue.no-other-tracks-in-the-queue')}</p>`}</section>`;
  }
  function queueHTML(t) {
    const up = P.queue.slice(P.idx + 1);
    const from = ctxLabel(P.ctx);
    return `<section><div class="rp-section-head"><h3 class="rp-section-title">${tr('playback.now-playing')}</h3></div>${qItem(t, P.idx, true)}</section>
      <section class="rp-section"><div class="rp-section-head"><h3 class="rp-section-title">${tr('queue.up-next')}</h3><span class="section-note">${tr('count.n-tracks-short', { n: up.length })}</span></div>
        ${from ? `<p class="section-note" style="margin:-4px 0 8px">${tr('queue.from-name', { name: esc(from) })}</p>` : ''}
        ${up.length ? up.slice(0, CFG.queueDisplayLimit).map((u, k) => qItem(u, P.idx + 1 + k, false)).join('') : `<p class="section-note">${tr('queue.no-other-tracks-in-the-queue')}</p>`}</section>`;
  }
  function setRP(show) {
    root.classList.toggle('rp-hidden', !show);
    if (show) renderRP();
    syncToggles();
    requestAnimationFrame(() => { fitTitles(); onScroll(); });
  }
  function togglePanel(mode) {
    const visible = !root.classList.contains('rp-hidden');
    if (visible && rpMode === mode) { setRP(false); return; }
    rpMode = mode;
    if (visible) renderRP(); else setRP(true);
    syncToggles();
  }

  /* Sidebar */
  let libChip = '', libQuery = '';
  const libList = $('#libList');
  function libItems() {
    const items = [];
    if (!libChip || libChip === 'playlist') {
      for (const p of PLAYLISTS) items.push({ key: 'playlist:' + p.id, href: '#playlist/' + p.id, art: playlistArt(p), title: p.title, sub: `${tr('library.playlist')} · ${tr('count.n-tracks-short', { n: p.tracks.length })}`, lang: '', subLang: '', n: p.n });
    }
    if (!libChip || libChip === 'album') {
      const order = [...recent.map(id => ALB.get(id)).filter(Boolean), ...albums.filter(a => !recent.includes(a.id))];
      for (const a of order) items.push({ key: 'album:' + a.id, href: '#album/' + a.id, art: cover(a), title: a.title, sub: tr('library.album') + ' · ' + a.albumArtist, lang: a.lang, subLang: a.artistLang, n: a.n });
    }
    if (!libChip || libChip === 'artist') {
      for (const ar of LIB.artists) items.push({ key: 'artist:' + ar.id, href: '#artist/' + ar.id, art: artistAvatar(ar), title: ar.name, sub: tr('library.artist'), lang: ar.lang, subLang: '', n: ar.n });
    }
    const q = norm(libQuery.trim());
    return q ? items.filter(it => it.n.includes(q)) : items;
  }
  function renderSidebar() {
    const items = libItems();
    libList.innerHTML = items.length
      ? items.map(it => `<a class="lib-item" role="listitem" href="${it.href}" data-key="${it.key}" data-menu="${it.key}" data-tip-rail="${esc(it.title)}">${it.art}
          <span class="li-text"><span class="li-title ell"${langAttr(it.lang)}>${esc(it.title)}</span><span class="li-sub ell"${langAttr(it.subLang)}>${esc(it.sub)}</span></span>${icon('vol-hi', 'li-playing')}</a>`).join('')
      : `<div class="sb-empty"><strong>${tr('sidebar.nothing-found')}</strong></div>`;
    $('#libCount').textContent = tr('count.n-items', { n: items.length });
    const chips = $('#libChips');
    chips.classList.toggle('has-active', !!libChip);
    $$('[data-lib-chip]', chips).forEach(c => { c.classList.toggle('is-active', c.dataset.libChip === libChip); c.setAttribute('aria-pressed', String(c.dataset.libChip === libChip)); });
    syncSidebarActive();
    syncPlayingMarkers();
  }
  function syncSidebarActive() {
    $$('.lib-item.is-active', libList).forEach(el => el.classList.remove('is-active'));
    const h = '#' + current.r.path;
    $$(`.lib-item[href="${cssEsc(h)}"]`, libList).forEach(el => el.classList.add('is-active'));
  }
  function setSidebar(rail) {
    root.classList.toggle('sb-rail', rail);
    const label = rail ? tr('sidebar.expand-library') : tr('sidebar.collapse-library');
    $$('[data-act="toggle-sidebar"]').forEach(b => { b.dataset.tip = label; b.setAttribute('aria-label', label); });
    requestAnimationFrame(() => { fitTitles(); onScroll(); });
  }

  /* Output devices: the system's output, or a device chosen for this app (built-in, Bluetooth, AirPlay…) */
  const devPop = $('#devPop'), btnDevices = $('#btnDevices');
  const DEV_ICON = { builtin: MAC ? 'laptop' : 'speaker', bluetooth: 'headphones', airplay: 'airplay', usb: 'speaker', display: 'display', wired: 'headphones', virtual: 'speaker', other: 'speaker' };
  const DEV_KIND = { builtin: 'device.built-in', bluetooth: 'device.bluetooth', airplay: 'AirPlay', usb: 'USB', display: 'device.display', wired: 'device.wired', virtual: 'device.virtual-device', other: 'device.external-device' };
  let devices = { devices: [], system: null, chosen: null }, devShown = '', devTimer = 0;
  const devById = id => devices.devices.find(d => d.id === id);
  /* The device playing now: the one chosen in the app, or else the system's */
  const activeDevice = () => devById(devices.chosen) || devById(devices.system) || null;
  async function loadDevices() {
    try { devices = await B.invoke('audio_devices'); } catch (e) { return; }
    paintDeviceButton();
    if (!devPop.hidden) renderDevices();
  }
  /* The computer's own outputs (speakers, a monitor's speakers, a cable to an amplifier) do not light the button */
  const LOCAL_KINDS = ['builtin', 'display', 'wired'];
  function paintDeviceButton() {
    const d = activeDevice(), ext = !!d && !LOCAL_KINDS.includes(d.kind);
    btnDevices.classList.toggle('is-ext', ext);
    btnDevices.dataset.tip = ext ? tr('device.connect-to-a-device-playing-on', { name: d.name }) : tr('device.connect-to-a-device');
    btnDevices.setAttribute('aria-label', btnDevices.dataset.tip);
  }
  function renderDevices(force) {
    const key = JSON.stringify([devices, I18N.lang]);
    if (key === devShown && !force) return;
    devShown = key;
    const d = activeDevice(), sys = devById(devices.system);
    const ic = x => DEV_ICON[x && x.kind] || 'speaker';
    const row = (id, iconName, name, sub, on) => `<button class="dev-item${on ? ' is-on' : ''}" role="option" aria-selected="${on}" data-dev="${esc(id)}">${icon(iconName)}`
      + `<span class="dev-text"><span class="dev-name ell">${esc(name)}</span><span class="dev-sub ell">${esc(sub)}</span></span>${on ? icon('check', 'dev-check') : ''}</button>`;
    const rows = [row('', ic(sys), tr('device.system-output'), sys ? sys.name : '', !devices.chosen)]
      .concat(devices.devices.map(x => row(x.id, ic(x), x.name, tr(DEV_KIND[x.kind] || 'device.external-device'), devices.chosen === x.id)));
    devPop.innerHTML = `<h2 class="dev-title">${tr('device.connect-to-a-device')}</h2>
      <div class="dev-now">${icon(ic(d))}<div class="dev-text"><div class="dev-now-label">${tr('device.current-device')}</div><div class="dev-now-name ell">${esc(d ? d.name : tr('device.system-default'))}</div></div></div>
      <div class="dev-sec">${tr('device.select-output')}</div>
      <div class="dev-list" role="listbox" aria-label="${tr('device.select-output')}">${rows.join('')}</div>
      <div class="dev-foot"><button class="dev-link" data-dev-settings="bluetooth">${tr('device.bluetooth-settings')}</button><button class="dev-link" data-dev-settings="sound">${tr('device.sound-settings')}</button></div>
      ${MAC ? `<p class="dev-note">${tr('device.airplay-note')}</p>` : ''}`;
    placeDevices();
  }
  /* Above the button, right edges aligned, inside the window */
  function placeDevices() {
    const r = btnDevices.getBoundingClientRect();
    const w = devPop.offsetWidth, h = devPop.offsetHeight;
    devPop.style.left = clamp(r.right - w + 8, 8, window.innerWidth - w - 8) + 'px';
    devPop.style.top = Math.max(8, r.top - h - 10) + 'px';
  }
  function openDevices() {
    closeMenu();
    hideTip();
    devPop.hidden = false;
    renderDevices(true);
    btnDevices.classList.add('is-on');
    btnDevices.setAttribute('aria-expanded', 'true');
    loadDevices();
    clearInterval(devTimer);
    devTimer = setInterval(loadDevices, 2000);
    const first = $('.dev-item.is-on', devPop) || $('.dev-item', devPop);
    if (first) first.focus({ preventScroll: true });
  }
  function closeDevices() {
    if (devPop.hidden) return;
    devPop.hidden = true;
    clearInterval(devTimer);
    btnDevices.classList.remove('is-on');
    btnDevices.setAttribute('aria-expanded', 'false');
  }
  function chooseDevice(id) {
    B.player('output', { id: id || null });
    devices = Object.assign({}, devices, { chosen: id || null });
    paintDeviceButton();
    renderDevices();
    setTimeout(loadDevices, 500);
  }

  /* Shared state markers */
  function syncPlayingMarkers() {
    const t = cur();
    $$('.row.is-current').forEach(el => el.classList.remove('is-current'));
    if (t) $$(`.row[data-track="${t.id}"]`).forEach(el => el.classList.add('is-current'));
    $$('.is-ctx').forEach(el => { if (!el.classList.contains('q-item')) el.classList.remove('is-ctx'); });
    if (P.ctx) {
      const k = cssEsc(P.ctx);
      $$(`[data-key="${k}"], [data-play="${k}"]`).forEach(el => el.classList.add('is-ctx'));
    }
    if (t) $$(`[data-play="track:${t.id}"]`).forEach(el => el.classList.add('is-ctx'));
  }
  function syncToggles() {
    const shuffleTip = P.shuffle ? tr('playback.turn-off-shuffle') : tr('playback.turn-on-shuffle');
    $$('#btnShuffle, [data-shuffle-btn]').forEach(b => { b.classList.toggle('is-on', P.shuffle); b.dataset.tip = shuffleTip; b.setAttribute('aria-pressed', String(P.shuffle)); });
    const rb = $('#btnRepeat');
    rb.classList.toggle('is-on', P.repeat !== 'off');
    rb.setAttribute('aria-pressed', String(P.repeat !== 'off'));
    rb.querySelector('use').setAttribute('href', P.repeat === 'one' ? '#i-repeat-one' : '#i-repeat');
    rb.dataset.tip = P.repeat === 'off' ? tr('playback.turn-on-repeat') : P.repeat === 'all' ? tr('playback.turn-on-repeat-one') : tr('playback.turn-off-repeat');
    rb.setAttribute('aria-label', P.repeat === 'one' ? tr('playback.repeat-one') : tr('playback.repeat'));
    const onLyrics = current.v.kind === 'lyrics';
    btnLyrics.classList.toggle('is-on', onLyrics);
    btnLyrics.setAttribute('aria-pressed', String(onLyrics));
    const visible = !root.classList.contains('rp-hidden');
    $('#btnNow').classList.toggle('is-on', visible && rpMode === 'now');
    $('#btnQueue').classList.toggle('is-on', visible && rpMode === 'queue');
    $('#btnNow').setAttribute('aria-pressed', String(visible && rpMode === 'now'));
    $('#btnQueue').setAttribute('aria-pressed', String(visible && rpMode === 'queue'));
  }

  /* ======================================================================
     Interactions
     ====================================================================== */
  const searchInput = $('#searchInput'), searchBox = $('#searchBox');
  let searchTimer = 0;
  function syncSearchField() {
    if (document.activeElement !== searchInput) searchInput.value = current.r.name === 'search' ? current.r.arg : '';
    searchBox.classList.toggle('has-value', !!searchInput.value);
  }
  function onSearchInput() {
    const q = searchInput.value.trim();
    const h = '#search' + (q ? '/' + encodeURIComponent(q) : '');
    if (current.r.name === 'search') { history.replaceState({ i: navIdx }, '', h); render({ transition: false }); }
    else navigate(h, { transition: false });
  }
  /* While an input method is composing, the field holds unfinished text: the search waits for the chosen text */
  const composing = e => e.isComposing || e.keyCode === 229;
  const searchSoon = () => { clearTimeout(searchTimer); searchTimer = setTimeout(onSearchInput, 80); };
  searchInput.addEventListener('input', e => {
    searchBox.classList.toggle('has-value', !!searchInput.value);
    if (!e.isComposing) searchSoon();
  });
  searchInput.addEventListener('compositionend', searchSoon);
  searchInput.addEventListener('focus', () => {
    if (current.r.name !== 'search') {
      const q = searchInput.value.trim();
      navigate('#search' + (q ? '/' + encodeURIComponent(q) : ''), { transition: false });
    }
  });
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); searchInput.blur(); }
    if (e.key === 'Enter' && !composing(e) && searchInput.value.trim()) pushRecentSearch(searchInput.value);
  });

  const libFilter = $('#libFilter'), libFilterInput = $('#libFilterInput');
  libFilterInput.addEventListener('input', () => { libQuery = libFilterInput.value; renderSidebar(); });
  libFilterInput.addEventListener('blur', () => { if (!libFilterInput.value) libFilter.classList.remove('is-open'); });
  libFilterInput.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); libFilterInput.value = ''; libQuery = ''; renderSidebar(); libFilterInput.blur(); } });

  /* Tooltips: icon buttons, rail items, and any truncated text */
  const tip = $('#tip');
  let tipTimer = 0, tipFor = null;
  function hideTip() { clearTimeout(tipTimer); tipFor = null; tip.classList.remove('is-on'); }
  function tipText(el) {
    if (el.dataset.tip) return el.dataset.tip;
    if (el.dataset.tipRail) return root.classList.contains('sb-rail') ? el.dataset.tipRail : '';
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2) return el.textContent.trim();
    return '';
  }
  function showTip(el, text) {
    if (!el.isConnected) return;
    tip.textContent = text;
    const host = el.closest('[lang]');
    if (host && host.lang && host !== root) tip.setAttribute('lang', host.lang); else tip.removeAttribute('lang');
    const r = el.getBoundingClientRect();
    tip.style.left = '0px'; tip.style.top = '0px';
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    const below = r.bottom + th + 12 < window.innerHeight - 90 || r.top < th + 16;
    const top = below ? r.bottom + 8 : r.top - th - 8;
    const left = clamp(r.left + r.width / 2 - tw / 2, 8, window.innerWidth - tw - 8);
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
    tip.classList.add('is-on');
  }
  document.addEventListener('pointerover', e => {
    const el = e.target.closest('[data-tip], [data-tip-rail], .ell, [data-trunc]');
    if (el === tipFor) return;
    hideTip();
    if (!el || e.pointerType === 'touch') return;
    tipFor = el;
    tipTimer = setTimeout(() => { const text = tipText(el); if (text && tipFor === el) showTip(el, text); }, 520);
  });
  document.addEventListener('pointerdown', hideTip, true);
  const userScroll = () => Date.now() > autoScrollUntil;
  document.addEventListener('scroll', () => { if (userScroll()) hideTip(); }, true);

  /* Home: the wash picks up the colour of the hovered shortcut */
  document.addEventListener('pointerover', e => {
    if (current.v.kind !== 'home') return;
    const q = e.target.closest('.quick-item');
    if (q && q.dataset.tint) mainEl.style.setProperty('--tint', q.dataset.tint);
  });

  /* Context menu */
  const menu = $('#menu');
  let menuActions = [], menuOpener = null;
  function closeMenu(restore) { if (menu.hidden) return; menu.hidden = true; menuActions = []; const o = menuOpener; menuOpener = null; if (restore === true && o && o.isConnected && o.tagName === 'BUTTON') o.focus({ preventScroll: true }); }
  function menuModel(key, host) {
    const i = key.indexOf(':'), type = key.slice(0, i), id = key.slice(i + 1);
    const go = h => () => navigate(h);
    if (type === 'track') {
      const t = TRK.get(id);
      if (!t) return null;
      const ar = ART_BY_NAME.get(displayArtist(t)) || t.album.artist;
      const row = host && host.closest('.row');
      const list = row && row.closest('[data-list]');
      const items = [
        { label: 'playback.play', icon: 'play', run: () => { if (list) playTracks(ctxTracks(list.dataset.list), +row.dataset.i, list.dataset.list); else playTracks(t.album.tracks, t.idx, 'album:' + t.album.id); } },
        { label: 'queue.play-next', icon: 'next-up', run: () => playNext([t]) },
        { label: 'queue.add-to-queue', icon: 'queue', run: () => addToQueue([t]) },
        { label: 'playlist.add-to-playlist', icon: 'plus', keep: true, run: () => openAddTo([t]) }
      ];
      const inPl = list && list.dataset.list.startsWith('playlist:') ? PL.get(list.dataset.list.slice(9)) : null;
      if (inPl) items.push({ label: 'playlist.remove-from-this-playlist', icon: 'trash', run: () => removeFromPlaylist(inPl, +row.dataset.i) });
      items.push('-', { label: 'menu.go-to-album', icon: 'album', run: go('#album/' + t.album.id) });
      if (ar) items.push({ label: 'menu.go-to-artist', icon: 'user', run: go('#artist/' + ar.id) });
      return { head: t.title, lang: t.lang, items };
    }
    if (type === 'album') {
      const a = ALB.get(id);
      if (!a) return null;
      const items = [
        { label: 'playback.play', icon: 'play', run: () => playTracks(a.tracks, 0, key) },
        { label: 'playback.shuffle', icon: 'shuffle', run: () => { if (!P.shuffle) setShuffle(true); playTracks(a.tracks, Math.floor(Math.random() * a.tracks.length), key); } },
        { label: 'queue.play-next', icon: 'next-up', run: () => playNext(a.tracks.slice()) },
        { label: 'queue.add-to-queue', icon: 'queue', run: () => addToQueue(a.tracks.slice()) },
        { label: 'playlist.add-to-playlist', icon: 'plus', keep: true, run: () => openAddTo(a.tracks.slice()) }
      ];
      if (a.artist) items.push('-', { label: 'menu.go-to-artist', icon: 'user', run: go('#artist/' + a.artist.id) });
      return { head: a.title, lang: a.lang, items };
    }
    if (type === 'playlist') {
      const p = PL.get(id);
      if (!p) return null;
      const items = [];
      if (p.tracks.length) items.push(
        { label: 'playback.play', icon: 'play', run: () => playTracks(p.tracks, 0, key) },
        { label: 'queue.play-next', icon: 'next-up', run: () => playNext(p.tracks.slice()) },
        { label: 'queue.add-to-queue', icon: 'queue', run: () => addToQueue(p.tracks.slice()) },
        '-');
      items.push(
        { label: 'playlist.rename-playlist', icon: 'edit', run: () => renamePlaylist(p) },
        { label: 'playlist.delete-playlist', icon: 'trash', run: () => deletePlaylist(p) });
      return { head: p.title, items };
    }
    if (type === 'artist') {
      const ar = ART.get(id);
      if (!ar) return null;
      return { head: ar.name, lang: ar.lang, items: [
        { label: 'menu.play-popular-tracks', icon: 'play', run: () => playTracks(popularFor(ar), 0, key) },
        { label: 'queue.add-to-queue', icon: 'queue', run: () => addToQueue(popularFor(ar).slice()) },
        '-',
        { label: 'menu.go-to-artist', icon: 'user', run: go('#artist/' + ar.id) }
      ] };
    }
    return null;
  }
  let menuXY = [0, 0];
  function openMenu(key, x, y, host) { openMenuWith(menuModel(key, host), x, y, host); }
  /* Second step of Add to Playlist: the list of playlists, plus a new one */
  function openAddTo(tracks) {
    const items = PLAYLISTS.map(p => ({ label: p.title, raw: true, icon: 'playlist', run: () => addToPlaylist(p, tracks) }));
    if (items.length) items.push('-');
    items.push({ label: 'playlist.new-playlist', icon: 'plus', run: () => newPlaylist(tracks) });
    openMenuWith({ head: tr('playlist.add-to-playlist'), items }, menuXY[0], menuXY[1], null);
  }
  function openMenuWith(m, x, y, host) {
    if (!m) return;
    menuXY = [x, y];
    hideTip();
    menuActions = [];
    menu.innerHTML = `<div class="menu-head ell"${langAttr(m.lang)}>${esc(m.head)}</div>` + m.items.map(it => {
      if (it === '-') return '<div class="menu-sep" role="separator"></div>';
      menuActions.push(it.run);
      return `<button class="menu-item" role="menuitem" data-mi="${menuActions.length - 1}"${it.keep ? ' data-keep="1"' : ''}>${icon(it.icon)}<span class="ell">${esc(it.raw ? it.label : tr(it.label))}</span>${it.keep ? icon('forward', 'menu-more') : ''}</button>`;
    }).join('');
    menu.hidden = false;
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = clamp(x, 8, window.innerWidth - w - 8) + 'px';
    menu.style.top = (y + h > window.innerHeight - 8 ? Math.max(8, y - h) : y) + 'px';
    menuOpener = host;
    const first = $('.menu-item', menu);
    if (first) first.focus({ preventScroll: true });
  }
  menu.addEventListener('keydown', e => {
    const items = $$('.menu-item', menu), i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Tab') { e.preventDefault(); }
  });
  window.addEventListener('resize', closeMenu);
  window.addEventListener('resize', closeDevices);
  window.addEventListener('blur', closeMenu);
  document.addEventListener('scroll', () => { if (userScroll()) closeMenu(); }, true);

  /* Dialog: a single text field or a confirmation */
  const dlgBack = $('#dialogBack'), dlg = $('#dialog'), dlgInput = $('#dialogInput');
  let dlgResolve = null;
  /* `label2` adds a second field (the result is then both values); `submit` runs before the dialog
     closes and keeps it open with the message it returns */
  let dlgSubmit = null;
  function ask({ title, text = '', label = '', value = '', placeholder = '', label2 = '', value2 = '', placeholder2 = '', ok = tr('playlist.ok'), input = true, danger = false, submit = null }) {
    closeMenu();
    $('#dialogTitle').textContent = title;
    $('#dialogText').textContent = text;
    $('#dialogText').hidden = !text;
    $('#dialogField').hidden = !input;
    $('#dialogLabel').textContent = label;
    $('#dialogField2').hidden = !label2;
    $('#dialogLabel2').textContent = label2;
    $('#dialogError').hidden = true;
    $('#dialogOk').textContent = ok;
    $('#dialogOk').classList.toggle('is-danger', danger);
    dlgInput.value = value;
    dlgInput.placeholder = placeholder;
    $('#dialogInput2').value = value2;
    $('#dialogInput2').placeholder = placeholder2;
    dlgSubmit = submit;
    dlgBack.hidden = false;
    requestAnimationFrame(() => dlgBack.classList.add('is-on'));
    setTimeout(() => { if (input) { dlgInput.focus(); dlgInput.select(); } else $('#dialogOk').focus(); }, 30);
    return new Promise(resolve => { dlgResolve = resolve; });
  }
  function closeDialog(result) {
    dlgBack.classList.remove('is-on');
    dlgBack.hidden = true;
    const r = dlgResolve; dlgResolve = null;
    if (r) r(result);
  }
  dlg.addEventListener('submit', async e => {
    e.preventDefault();
    if (!$('#dialogField').hidden && !dlgInput.value.trim()) { dlgInput.focus(); return; }
    const result = $('#dialogField').hidden ? true
      : $('#dialogField2').hidden ? dlgInput.value.trim() : [dlgInput.value.trim(), $('#dialogInput2').value.trim()];
    if (dlgSubmit) {
      const okBtn = $('#dialogOk'), label = okBtn.textContent;
      okBtn.disabled = true; okBtn.textContent = tr('connect.connecting');
      const err = await Promise.resolve(dlgSubmit(result)).catch(x => String(x && x.message || x));
      okBtn.disabled = false; okBtn.textContent = label;
      if (err) { $('#dialogError').textContent = err; $('#dialogError').hidden = false; return; }
    }
    closeDialog(result);
  });
  dlgBack.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeDialog(null); } });
  dlgBack.addEventListener('pointerdown', e => { if (e.target === dlgBack) closeDialog(null); });

  /* Playlists on the server */
  async function refreshPlaylist(id) {
    const p = await L.loadPlaylist(id, TRK);
    setPlaylists([...PLAYLISTS.filter(x => x.id !== id), p]);
    renderSidebar();
    if (current.r.name === 'playlist' && current.r.arg === id) render({ transition: false, keepScroll: true });
    else if (current.v.kind === 'home') render({ transition: false, keepScroll: true });
    return PL.get(id);
  }
  async function newPlaylist(tracks) {
    const name = await ask({ title: tr('playlist.new-playlist'), label: tr('sidebar.name'), value: tr('playlist.my-playlist'), ok: tr('playlist.create') });
    if (!name) return;
    try {
      const body = await B.api('createPlaylist', { name, songId: (tracks || []).map(t => t.id) });
      const id = body.playlist && body.playlist.id;
      if (id) {
        await refreshPlaylist(id);
        toast(tracks && tracks.length ? tr('playlist.created-playlist-name-with-n-tracks', { name: short(name), n: tracks.length }) : tr('playlist.created-playlist-name', { name: short(name) }));
        if (!tracks || !tracks.length) navigate('#playlist/' + id);
      } else {
        setPlaylists((await L.load()).playlists);
        renderSidebar();
      }
    } catch (e) { toast(e.message); }
  }
  async function addToPlaylist(p, tracks) {
    try {
      await B.api('updatePlaylist', { playlistId: p.id, songIdToAdd: tracks.map(t => t.id) });
      await refreshPlaylist(p.id);
      toast(tracks.length === 1 ? tr('playlist.added-name-to-list', { name: short(tracks[0].title), list: short(p.title) }) : tr('playlist.added-n-tracks-to-list', { n: tracks.length, list: short(p.title) }));
    } catch (e) { toast(e.message); }
  }
  async function removeFromPlaylist(p, index) {
    try {
      await L.removeFromPlaylist(p.id, p.tracks, index);
      await refreshPlaylist(p.id);
    } catch (e) { toast(e.message); }
  }
  async function renamePlaylist(p) {
    const name = await ask({ title: tr('playlist.rename-playlist'), label: tr('sidebar.name'), value: p.title, ok: tr('playlist.save') });
    if (!name || name === p.title) return;
    try { await B.api('updatePlaylist', { playlistId: p.id, name }); await refreshPlaylist(p.id); }
    catch (e) { toast(e.message); }
  }
  async function deletePlaylist(p) {
    const ok = await ask({ title: tr('playlist.delete-playlist'), text: tr('playlist.the-playlist-name-will-be-deleted', { name: p.title }), ok: tr('playlist.delete'), input: false, danger: true });
    if (!ok) return;
    try {
      await B.api('deletePlaylist', { id: p.id });
      setPlaylists(PLAYLISTS.filter(x => x.id !== p.id));
      renderSidebar();
      if (current.r.name === 'playlist' && current.r.arg === p.id) navigate('#home', { replace: true });
      else render({ transition: false, keepScroll: true });
      toast(tr('playlist.deleted-playlist-name', { name: short(p.title) }));
    } catch (e) { toast(e.message); }
  }

  /* Window controls */
  async function syncMaxButton() {
    let max = false;
    try { max = await B.isMaximized(); } catch (e) { /* not available */ }
    root.classList.toggle('is-maximized', max);
    const b = $('#btnWinMax');
    b.querySelector('use').setAttribute('href', max ? '#i-win-restore' : '#i-win-max');
    b.dataset.tip = max ? tr('nav.restore-down') : tr('nav.maximize');
    b.setAttribute('aria-label', b.dataset.tip);
  }

  let toastTimer = 0;
  function toast(text) {
    const el = $('#toast');
    el.textContent = text;
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-on'), 2600);
  }

  function playRow(row) {
    const list = row.closest('[data-list]');
    if (!list) return;
    const t = TRK.get(row.dataset.track);
    if (cur() === t) { togglePlay(); return; }
    playTracks(ctxTracks(list.dataset.list), +row.dataset.i, list.dataset.list);
  }
  function hrefOf(host) {
    if (!host) return '';
    if (host.dataset.href) return host.dataset.href;
    if (host.matches('.row')) { const t = TRK.get(host.dataset.track); return t ? '#album/' + t.album.id : ''; }
    if (host.matches('.pb-left')) { const t = cur(); return t ? '#album/' + t.album.id : ''; }
    return host.getAttribute('href') || '';
  }
  function sourceFor(el, href) {
    const host = el.closest('.card, .lib-item, .quick-item, .sr-top, .pb-left, .row, .rp-cover, .q-album');
    if (!host || hrefOf(host) !== href) return null;
    return host.querySelector('.cover, .mosaic') || (host.matches('.cover, .mosaic') ? host : null);
  }

  /* Skip buttons nudge in their direction */
  function kick(el, dir) {
    if (!el || !el.classList.contains('ctl')) return;
    el.classList.toggle('is-kick-r', false); el.classList.toggle('is-kick-l', false); void el.offsetWidth; el.classList.add('is-kick-' + dir);
  }
  const ACTIONS = {
    back: () => history.back(),
    forward: () => history.forward(),
    'toggle-play': togglePlay,
    next: el => { kick(el, 'r'); next(); },
    prev: el => { kick(el, 'l'); prev(); },
    shuffle: () => setShuffle(!P.shuffle),
    repeat: cycleRepeat,
    mute: () => {
      if (P.muted || P.vol === 0) { P.muted = false; if (P.vol === 0) P.vol = .5; sendVolume(P.vol); }
      else { P.muted = true; sendVolume(0); }
      syncVolume();
    },
    devices: () => (devPop.hidden ? openDevices() : closeDevices()),
    'win-min': () => B.minimize(),
    'win-max': () => B.toggleMaximize(),
    'win-close': () => B.close(),
    mini: () => { Object.assign(settings, store.get('settings') || {}); B.openMini(settings.miniOnTop, settings.miniLayout); },
    'playlist-new': () => newPlaylist([]),
    'dialog-cancel': () => closeDialog(null),
    'lyrics-retry': () => { const t = cur(); if (t) { requestLyrics(t, true); render({ transition: false }); } },
    logout: async () => {
      const ok = await ask({ title: tr('settings.disconnect'), text: tr('settings.you-will-need-to-enter-the'), ok: tr('settings.disconnect'), input: false, danger: true });
      if (!ok) return;
      B.player('pause');
      try { await B.logout(); } catch (e) { toast(String(e && e.message || e)); return; }
      location.reload();
    },
    'reload-library': () => location.reload(),
    'edit-servers': editServers,
    lyrics: () => {
      if (current.v.kind === 'lyrics') { if (navIdx > 0) history.back(); else navigate('#home'); }
      else if (!btnLyrics.classList.contains('is-disabled')) navigate('#lyrics');
    },
    'panel-now': () => togglePanel('now'),
    'panel-queue': () => togglePanel('queue'),
    'rp-close': () => setRP(false),
    'toggle-sidebar': () => setSidebar(!root.classList.contains('sb-rail')),
    'lib-chip-clear': () => { libChip = ''; renderSidebar(); },
    'lib-filter-open': () => { libFilter.classList.add('is-open'); libFilterInput.focus(); },
    'search-clear': () => { searchInput.value = ''; searchBox.classList.remove('has-value'); onSearchInput(); searchInput.focus(); },
    'artist-more': el => setArtistMore(el, el.parentElement.querySelector('.tracks').classList.contains('is-collapsed'))
  };

  document.addEventListener('click', e => {
    const t = e.target;
    const mi = t.closest('.menu-item');
    if (mi) { const run = menuActions[+mi.dataset.mi]; closeMenu(!mi.dataset.keep); if (run) run(); return; }
    const opener = t.closest('[data-menu-btn], [data-row-more]');
    const wasOpenFor = !menu.hidden ? menuOpener : null;
    if (!t.closest('#menu')) closeMenu();
    const dev = t.closest('[data-dev]');
    if (dev) { chooseDevice(dev.dataset.dev); return; }
    const devSet = t.closest('[data-dev-settings]');
    if (devSet) { B.invoke('open_system_settings', { page: devSet.dataset.devSettings }).catch(() => {}); closeDevices(); return; }
    if (!t.closest('#devPop, #btnDevices')) closeDevices();
    if (opener) {
      e.preventDefault();
      if (wasOpenFor === opener) return;
      const r = opener.getBoundingClientRect();
      const key = opener.dataset.menuBtn || (opener.closest('[data-menu]') || {}).dataset.menu;
      if (key) openMenu(key, r.left, r.bottom + 6, opener);
      return;
    }
    const pb = t.closest('[data-play]');
    if (pb) { e.preventDefault(); e.stopPropagation(); playCtx(pb.dataset.play); return; }
    const rp = t.closest('[data-row-play]');
    if (rp) { playRow(rp.closest('.row')); return; }
    const qr = t.closest('[data-q-remove]');
    if (qr) { removeFromQueue(+qr.dataset.qRemove); return; }
    const mode = t.closest('[data-rp-mode]');
    if (mode) { rpMode = mode.dataset.rpMode; renderRP(); syncToggles(); return; }
    const lp = t.closest('[data-lang-pref]');
    if (lp) { I18N.setPref(lp.dataset.langPref); return; }
    const setBtn = t.closest('[data-setting]');
    if (setBtn) { applySetting(setBtn.dataset.setting, setBtn.dataset.value); return; }
    const sw = t.closest('[data-toggle-setting]');
    if (sw) { applySetting(sw.dataset.toggleSetting, !settings[sw.dataset.toggleSetting]); return; }
    const hc = t.closest('[data-home-cat]');
    if (hc) { const v = hc.dataset.homeCat; navigate('#home' + (v ? '?cat=' + encodeURIComponent(v) : ''), { replace: true, transition: false }); return; }
    const lc = t.closest('[data-lib-chip]');
    if (lc) { libChip = libChip === lc.dataset.libChip ? '' : lc.dataset.libChip; renderSidebar(); return; }
    const st = t.closest('[data-search-type]');
    if (st) {
      const v = st.dataset.searchType, q = current.r.arg;
      navigate('#search/' + encodeURIComponent(q) + (v === 'all' ? '' : '?type=' + v), { replace: true, transition: false });
      return;
    }
    const act = t.closest('[data-act]');
    if (act) {
      if (act.classList.contains('is-disabled') && act.dataset.act !== 'lyrics') return;
      const fn = ACTIONS[act.dataset.act];
      if (fn) { e.preventDefault(); fn(act, e); }
      return;
    }
    const ly = t.closest('.ly-line[data-lt]');
    if (ly) { seek(+ly.dataset.lt + .01); if (!P.playing) togglePlay(); userScrollUntil = 0; if (lyFlow) lyFlow.update(+ly.dataset.lt + .01, true); return; }
    const a = t.closest('a[href^="#"]');
    if (a) { e.preventDefault(); const href = a.getAttribute('href'); navigate(href, { source: sourceFor(a, href) }); return; }
    const qi = t.closest('[data-qi]');
    if (qi) { jumpTo(+qi.dataset.qi); return; }
    const row = t.closest('.row[data-track]');
    if (row) { playRow(row); return; }
    const card = t.closest('[data-href]');
    if (card) { const href = card.dataset.href; navigate(href, { source: sourceFor(card, href) }); }
  });

  document.addEventListener('contextmenu', e => {
    if (e.target.closest('input')) return;
    e.preventDefault();
    const host = e.target.closest('[data-menu]');
    if (host) openMenu(host.dataset.menu, e.clientX, e.clientY, host);
  });

  document.addEventListener('keydown', e => {
    const tg = e.target instanceof Element ? e.target : document.body;
    const typing = tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.isContentEditable;
    if ((e.ctrlKey && e.key.toLowerCase() === 'f') || (e.key === '/' && !typing)) {
      e.preventDefault(); searchInput.focus(); searchInput.select(); return;
    }
    if (e.key === 'Escape') { if (!devPop.hidden) { closeDevices(); btnDevices.focus({ preventScroll: true }); } closeMenu(true); hideTip(); return; }
    if (typing) return;
    if (e.code === 'Space' && !tg.closest('.menu')) { e.preventDefault(); togglePlay(); return; }
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); history.back(); return; }
    if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); history.forward(); return; }
    if (e.ctrlKey && e.key === 'ArrowRight') { e.preventDefault(); next(); return; }
    if (e.ctrlKey && e.key === 'ArrowLeft') { e.preventDefault(); prev(); return; }
    if (e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault(); P.muted = false; P.vol = clamp(P.vol + (e.key === 'ArrowUp' ? .1 : -.1), 0, 1); sendVolume(P.vol); syncVolume(); return;
    }
    if (e.key === 'Enter') {
      const row = tg.closest('.row[data-track]');
      if (row && tg === row) { e.preventDefault(); playRow(row); return; }
      const card = tg.closest('[data-href]');
      if (card && tg === card) { e.preventDefault(); navigate(card.dataset.href, { source: sourceFor(card, card.dataset.href) }); }
    }
  });

  /* Sliders */
  function bindSlider(el, { onInput, onCommit, onKey }) {
    let drag = false;
    const ratio = e => { const r = el.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
    el.addEventListener('pointerdown', e => {
      if (e.button !== 0 || el.classList.contains('is-disabled')) return;
      drag = true; el.setPointerCapture(e.pointerId); el.classList.add('is-drag'); onInput(ratio(e), true);
    });
    el.addEventListener('pointermove', e => { if (drag) onInput(ratio(e), true); });
    el.addEventListener('pointerup', e => { if (!drag) return; drag = false; el.classList.remove('is-drag'); onCommit(ratio(e)); });
    el.addEventListener('pointercancel', () => { drag = false; el.classList.remove('is-drag'); onCommit(null); });
    el.addEventListener('keydown', e => {
      const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      if (d) { e.preventDefault(); e.stopPropagation(); onKey(d); }
    });
  }
  /* The position under the pointer, as a time above the progress bar */
  progressEl.addEventListener('pointermove', e => {
    const t = cur(), tip = $('.slider-tip', progressEl);
    if (!t || !tip) return;
    const r = progressEl.getBoundingClientRect(), x = clamp(e.clientX - r.left, 0, r.width);
    tip.style.left = x + 'px';
    tip.textContent = fmtTime(x / r.width * t.duration);
  });
  bindSlider(progressEl, {
    onInput: r => { const t = cur(); if (!t) return; progressDragging = true; setSlider(progressEl, r); $('#tCur').textContent = fmtTime(r * t.duration); },
    onCommit: r => { progressDragging = false; const t = cur(); if (t && r != null) seek(r * t.duration); else tickUI(); },
    onKey: d => seek(P.pos + d * 5)
  });
  let volTimer = 0, volPending = null;
  function sendVolume(v) {
    volPending = v;
    if (volTimer) return;
    volTimer = setTimeout(() => { volTimer = 0; B.player('volume', { volume: volPending }); }, 40);
  }
  bindSlider(volumeEl, {
    onInput: r => { P.vol = r; P.muted = false; sendVolume(r); syncVolume(); },
    onCommit: r => { if (r != null) { P.vol = r; sendVolume(r); syncVolume(); } },
    onKey: d => { P.muted = false; P.vol = clamp(P.vol + d * .05, 0, 1); sendVolume(P.vol); syncVolume(); }
  });

  /* Settings */
  function applySetting(name, value) {
    Object.assign(settings, store.get('settings') || {});   /* the mini player may have changed some */
    settings[name] = value;
    saveSettings();
    if (name === 'theme' || name === 'background') applyTheme();
    if (name === 'dock') B.invoke('set_dock', { enabled: !!value }).catch(e => toast(String(e)));
    if (name === 'lyricsOnline' && value) { for (const [id, v] of LYR) if (v.state !== 'loading' && !(v.data && v.data.lines.length)) LYR.delete(id); }
    syncSettingsControls();
  }
  /* The settings page's switches and choices show the current settings; the controls stay as they are
     (a switch slides, the keyboard focus stays on the control just used) */
  function syncSettingsControls() {
    if (current.v.kind !== 'settings') return;
    $$('[data-toggle-setting]', viewEl).forEach(b => {
      const on = !!settings[b.dataset.toggleSetting];
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', String(on));
    });
    $$('[data-setting]', viewEl).forEach(b => {
      const on = (b.dataset.setting === 'background' ? window.ZeusPaint.chosen() : settings[b.dataset.setting]) === b.dataset.value;
      if (b.classList.contains('seg-btn')) b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  function applyTheme() {
    resolveTheme();
    for (const a of albums) a._wash = null;
    if (current.v.kind === 'settings') setWash(current.v.wash);
    else render({ transition: false, keepScroll: true });
    if (current.v.kind === 'home') mainEl.style.setProperty('--tint', ownWash().top);
    renderSidebar();
    renderRP();
  }
  darkQuery.addEventListener('change', () => { if (settings.theme === 'system') applyTheme(); });

  /* Window size: rail sidebar and hidden right panel below 1240px */
  const NARROW = 1240;
  let narrowState = null, resizeTimer = 0;
  function onResize() {
    const narrow = window.innerWidth < NARROW;
    if (narrow !== narrowState) { narrowState = narrow; setSidebar(narrow); setRP(!narrow); }
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { fitTitles(); onScroll(); }, 80);
  }
  window.addEventListener('resize', onResize);

  /* ======================================================================
     Start-up
     ====================================================================== */
  history.replaceState({ i: 0 }, '', location.hash && location.hash !== '#' ? location.hash : '#home');

  /* Cover colours not yet cached are measured in the background; the open page updates when its colour arrives */
  async function colorJob() {
    for (const a of albums) {
      if (a.color || !a.cover) continue;
      const c = await L.computeColors(a.cover);
      if (!c) continue;
      [a.color, a.accent] = c;
      a._wash = null;
      for (const p of PLAYLISTS) if (p.tracks.some(t => t.album === a)) preparePlaylist(p);
      if (current.v.washAlbum === a) { current.v.wash = washFor(a); setWash(current.v.wash); }
    }
  }

  onResize();
  renderSidebar();
  render({ transition: false });
  renderBar();
  renderRP();
  syncPlayState();
  syncVolume();
  syncMaxButton();
  B.onResized(() => syncMaxButton()).catch(() => {});

  B.listen('player:state', applyState);
  B.listen('player:progress', p => { if (p.index === (P.idx < 0 ? null : P.idx)) { setPos(p.position); tickUI(); } });
  B.listen('player:error', msg => { toast(String(msg)); loadDevices(); });
  B.snapshot().then(applyState);
  B.invoke('set_dock', { enabled: !!settings.dock }).catch(() => {});
  loadDevices();
  window.addEventListener('focus', loadDevices);
  function checkTaskbar() {
    if (MAC || IOS) return;
    B.invoke('taskbar_left_aligned').then(v => {
      if (v === taskbarLeftAligned) return;
      taskbarLeftAligned = v;
      if (current.v.kind === 'settings') render({ transition: false, keepScroll: true });
    }).catch(() => {});
  }
  checkTaskbar();
  window.addEventListener('focus', checkTaskbar);
  /* Language changed (here or in another window): everything rendered again in the new language */
  I18N.onChange(() => {
    render({ transition: false, keepScroll: true });
    renderSidebar();
    renderBar();
    renderRP();
    syncPlayState();
    syncToggles();
    syncVolume();
    syncMaxButton();
    setSidebar(root.classList.contains('sb-rail'));
    paintDeviceButton();
    if (!devPop.hidden) renderDevices(true);
  });
  setTimeout(colorJob, 600);
  /* Handle for automated checks */
  window.__zeus = { albums, ALB, TRK, playlists: () => PLAYLISTS, navigate, playTracks, P, cur, settings, applySetting };
  }

  /* ======================================================================
     Boot: connection screen, then the library
     ====================================================================== */
  const gate = $('#gate');
  function gateShow(which) {
    gate.hidden = false;
    for (const id of ['gateLoading', 'loginForm', 'gateError']) $('#' + id).hidden = id !== which;
  }
  async function loadAndStart() {
    gateShow('gateLoading');
    $('#gateLoadingText').textContent = tr('connect.loading-library');
    try {
      const lib = await L.load(text => { $('#gateLoadingText').textContent = text; });
      gate.classList.add('is-leaving');
      start(lib);
      setTimeout(() => { gate.hidden = true; gate.classList.remove('is-leaving'); }, 360);
    } catch (e) {
      $('#gateErrorText').textContent = e.message || String(e);
      gateShow('gateError');
    }
  }
  function showLogin(prefill) {
    gateShow('loginForm');
    const f = $('#loginForm');
    if (prefill) { const l = prefill.servers || [prefill.server]; f.server.value = l[0] || ''; f.server2.value = l[1] || ''; f.user.value = prefill.user || ''; }
    setTimeout(() => (f.server.value ? (f.user.value ? f.password : f.user) : f.server).focus(), 30);
  }
  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, err = $('#loginError'), btn = $('#loginSubmit');
    err.hidden = true;
    btn.disabled = true;
    btn.textContent = tr('connect.connecting');
    try {
      await B.login([f.server.value, f.server2.value], f.user.value, f.password.value);
      f.password.value = '';
      loadAndStart();
    } catch (ex) {
      err.textContent = String(ex && ex.message || ex);
      err.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = tr('connect.connect');
    }
  });
  gate.addEventListener('click', e => {
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const a = act.dataset.act;
    if (a === 'win-min') B.minimize();
    else if (a === 'win-close') B.close();
    else if (a === 'gate-retry') loadAndStart();
    else if (a === 'gate-login') showLogin(B.current);
  });

  resolveTheme();
  gateShow('gateLoading');
  $('#gateLoadingText').textContent = tr('connect.connecting');
  B.session().then(s => (s ? loadAndStart() : showLogin())).catch(() => showLogin());
})();
