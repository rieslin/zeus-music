/* ZEUS MUSiC · iPhone interface.
   Routes: #home #search[/query] #library #settings #album/<id> #artist/<id> #playlist/<id> #category/<name>
           #nowplaying #lyrics #queue (full-screen views above the current page) */
(() => {
  'use strict';

  const B = window.Zeus.bridge, L = window.Zeus.library, M = window.Zeus.motion;
  const CFG = window.Zeus.config.interface, PRODUCT = window.Zeus.product;
  const I18N = window.Zeus.i18n, tr = I18N.t;
  const root = document.documentElement;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const isLight = () => root.dataset.theme === 'light';

  /* ---------- Settings kept on this phone (same keys as the desktop app) ---------- */
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('zeus:' + k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('zeus:' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  };
  const settings = Object.assign({ theme: CFG.defaults.theme, background: CFG.defaults.background, lyricsOnline: CFG.defaults.lyricsOnline }, store.get('settings') || {});
  function saveSettings() { store.set('settings', settings); store.set('theme', settings.theme); store.set('background', settings.background); }
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  function resolveTheme() {
    const dark = settings.theme === 'dark' || (settings.theme === 'system' && darkQuery.matches);
    root.dataset.theme = dark ? 'dark' : 'light';
    window.ZeusPaint.apply(settings.background);
    B.invoke('set_appearance', { mode: settings.theme }).catch(() => {});
  }
  darkQuery.addEventListener('change', () => { if (settings.theme === 'system') { resolveTheme(); repaintTheme(); } });

  /* ---------- Colour: header wash from the cover colours (same rule as the desktop app) ---------- */
  const hexToRgb = hex => { const n = parseInt(String(hex || '#3f3f3f').slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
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
  const GRAPHITE_WASH = {
    top: 'rgb(63 63 63)', deep: 'rgb(40 40 40)', bar: 'rgb(36 36 36)', mini: 'rgb(48 48 48)', chroma: 0,
    light: { top: 'rgb(236 232 224)', deep: 'rgb(245 242 236)', bar: 'rgb(240 236 229)', mini: 'rgb(238 234 226)' }
  };
  function washFor(album) {
    if (album) needColors(album);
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
      top: rgbCss(rgb), deep: rgbCss(hslToRgb(h, s, l * .62)), bar: rgbCss(hslToRgb(h, s, l * .56)), mini: rgbCss(hslToRgb(h, s, l * .8)),
      chroma: best ? best.chroma : 0,
      light: { top: rgbCss(hslToRgb(h, ls, .86)), deep: rgbCss(hslToRgb(h, ls * .7, .94)), bar: rgbCss(hslToRgb(h, ls * .8, .9)), mini: rgbCss(hslToRgb(h, ls * .9, .9)) }
    });
  }
  /* The chosen background's own wash */
  function ownTone() {
    const p = window.ZeusPaint.palette(settings.background, isLight() ? 'light' : 'dark');
    return { top: p.washTop, deep: p.washDeep, bar: p.washBar, mini: `color-mix(in oklab, ${p.washTop} 60%, ${p.washDeep})` };
  }
  /* The cover colours as they are (the now-playing screen) */
  const coverTone = album => { const w = washFor(album); return isLight() ? w.light : w; };
  /* Pages and the mini player: the cover colours as they are, mixed into the background's own wash,
     or the background's wash alone (pageColour of the chosen background) */
  function tone(album) {
    const w = washFor(album);
    if (w === GRAPHITE_WASH) return ownTone();
    const c = isLight() ? w.light : w;
    const mode = (CFG.backgrounds[settings.background] || {}).pageColour;
    if (mode !== 'blend' && mode !== 'own') return c;
    const own = ownTone();
    if (mode === 'own') return own;
    const pct = Math.round(clamp(Number(CFG.coverBlend) || 0, 0, 1) * 100);
    const mix = k => `color-mix(in oklab, ${c[k]} ${pct}%, ${own[k]})`;
    return { top: mix('top'), deep: mix('deep'), bar: mix('bar'), mini: mix('mini') };
  }

  /* Cover colours are measured once per cover (library.js) and cached on this phone */
  const colorPending = new Set();
  function needColors(a) {
    if (!a || !a.cover || a.color || colorPending.has(a.id)) return;
    colorPending.add(a.id);
    L.computeColors(a.cover).then(c => {
      if (!c) return;
      [a.color, a.accent] = c;
      delete a._wash;
      onColors(a);
    }).catch(() => {});
  }
  function onColors(a) {
    const t = cur();
    if (t && t.album === a) { renderMini(false); renderNow(false); }
    if (nav.v && nav.v.washAlbum === a) applyWash(nav.v.washAlbum);
  }

  /* ---------- Language: Japanese and traditional Chinese glyph forms where the text calls for them ---------- */
  const langCode = window.Zeus.text.langOf;
  const lang = s => { const l = langCode(s); return l ? ` lang="${l}"` : ''; };

  /* ---------- Formatting ---------- */
  const pad = n => String(n).padStart(2, '0');
  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }
  function fmtLong(sec) {
    const m = Math.round((sec || 0) / 60), h = Math.floor(m / 60), mm = m % 60;
    return h ? (mm ? tr('count.h-hr-m-min', { h, m: mm }) : tr('count.h-hr', { h })) : tr('count.m-min', { m: Math.max(1, m) });
  }
  const norm = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim();

  /* ---------- Library ---------- */
  let albums = [], artists = [], playlists = [], recent = [], CATS = [];
  const ALB = new Map(), TRK = new Map(), ART = new Map(), ARTN = new Map();
  function setLibrary(lib) {
    albums = lib.albums;
    ALB.clear(); TRK.clear(); ART.clear(); ARTN.clear();
    for (const a of albums) {
      const c = L.cachedColors(a.cover);
      if (c) [a.color, a.accent] = c;
      a.tracks.forEach((t, i) => { t.album = a; t.idx = i; t.n = norm(`${t.title} ${t.artist || ''} ${t.composer || ''}`); TRK.set(t.id, t); });
      a.n = norm(`${a.title} ${a.albumArtist}`);
      ALB.set(a.id, a);
    }
    artists = lib.artists;
    for (const ar of artists) {
      ar.albumObjs = ar.albums.map(id => ALB.get(id)).filter(Boolean).sort((x, y) => (y.year || 0) - (x.year || 0));
      ar.trackCount = ar.albumObjs.reduce((s, a) => s + a.tracks.length, 0);
      ar.categories = [...new Set(ar.albumObjs.map(a => a.category).filter(Boolean))];
      ar.n = norm(ar.name);
      ART.set(ar.id, ar); ARTN.set(ar.name, ar);
    }
    playlists = lib.playlists;
    recent = (lib.recent || []).filter(id => ALB.has(id));
    CATS = L.categories(albums);
  }
  const artistOf = name => ARTN.get(name);
  /* All albums, in place of a category name */
  const ALL = '';
  const byCat = c => albums.filter(a => c === ALL || a.category === c);
  const PL = id => playlists.find(p => p.id === id);
  const plDuration = p => p.tracks.reduce((s, t) => s + t.duration, 0);
  const plColorAlbum = p => (p.tracks.find(t => washFor(t.album).chroma > .12) || p.tracks[0] || {}).album;
  const pushRecent = id => { recent = L.pushRecent(recent, id); };
  const recentRank = a => { const i = recent.indexOf(a.id); return i < 0 ? 1e4 - (a.year || 0) : i; };
  const byRecent = list => list.slice().sort((x, y) => recentRank(x) - recentRank(y));

  /* ---------- Lyrics: fetched by the native side (server first, then LRCLIB if allowed) and cached there ---------- */
  const LYR = new Map();
  /* Instrumental: what the lyrics lookup found wins; otherwise the library rules */
  function isInstrumental(t) {
    const known = LYR.get(t.id);
    if (known && known.state === 'done' && known.data) return !!known.data.instrumental;
    return L.instrumentalByRule(t);
  }
  function requestLyrics(t, force) {
    const known = LYR.get(t.id);
    if (known && !force && known.state !== 'error') return;
    LYR.set(t.id, { state: 'loading' });
    B.lyrics({ id: t.id, title: t.title, artist: t.artist || t.album.albumArtist, album: t.album.title, duration: t.duration, online: !!settings.lyricsOnline })
      .then(data => LYR.set(t.id, { state: 'done', data }))
      .catch(err => LYR.set(t.id, { state: 'error', message: String(err && err.message || err) }))
      .then(() => {
        if (cur() !== t) return;
        paintLyricsButton();
        if (lyOpen()) renderLyrics();
      });
  }
  /* none: no lyrics to show; loading; ready; error */
  function lyricsState(t) {
    if (!t || isInstrumental(t)) return 'none';
    const k = LYR.get(t.id);
    if (!k || k.state === 'loading') return 'loading';
    if (k.state === 'error') return 'error';
    return k.data && k.data.lines.length ? 'ready' : 'none';
  }

  /* ---------- Markup helpers ---------- */
  const icon = (id, cls = '') => `<svg class="i ${cls}"><use href="#i-${id}"/></svg>`;
  const EQ = '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>';
  const coverSrc = (a, size) => (a && a.cover ? B.coverUrl(a.cover, size || 300) : '');
  function cover(a, cls = '', size) {
    const src = coverSrc(a, size);
    if (!src) return `<div class="cover cover-ph ${cls}" aria-hidden="true">${icon('note')}</div>`;
    return `<img class="cover ${cls}" src="${esc(src)}" alt="" decoding="async" onerror="this.classList.add('is-broken')">`;
  }
  function mosaic(p, cls = '') {
    const seen = new Set(), list = [];
    for (const t of p.tracks) { if (t.album.cover && !seen.has(t.album.id)) { seen.add(t.album.id); list.push(t.album); } if (list.length === 4) break; }
    if (!list.length) return `<div class="cover cover-new ${cls}" aria-hidden="true">${icon('playlist')}</div>`;
    if (list.length < 4) return cover(list[0], cls);
    return `<div class="mosaic ${cls}" aria-hidden="true">${list.map(a => `<img src="${esc(coverSrc(a, 150))}" alt="">`).join('')}</div>`;
  }
  const ctxClass = key => (P.ctx && P.ctx === key && cur() ? ' is-ctx' : '');

  function quickItem(a) {
    const key = 'album:' + a.id;
    return `<div class="quick-item${ctxClass(key)}" role="link" tabindex="0" data-href="album/${a.id}" data-menu="${key}" data-ctxkey="${key}">${cover(a, '', 150)}<span class="quick-title clamp2"${lang(a.title)}>${esc(a.title)}</span>${EQ}</div>`;
  }
  function albumCard(a, sub) {
    const key = 'album:' + a.id;
    const s = sub == null ? a.albumArtist : sub;
    return `<div class="card${ctxClass(key)}" role="link" tabindex="0" data-href="album/${a.id}" data-menu="${key}" data-ctxkey="${key}">${cover(a)}<div class="card-title clamp2"${lang(a.title)}>${esc(a.title)}</div><div class="card-sub ell"${lang(s)}>${esc(s)}</div></div>`;
  }
  function artistCard(ar) {
    return `<div class="card artist" role="link" tabindex="0" data-href="artist/${encodeURIComponent(ar.id)}" data-menu="artist:${ar.id}">${cover(ar.albumObjs[0], 'round')}<div class="card-title ell"${lang(ar.name)}>${esc(ar.name)}</div><div class="card-sub">${tr('library.artist')}</div></div>`;
  }
  function shelf(title, cards, more = '') {
    return `<section><div class="sec-head"><h2 class="sec-title">${title}</h2>${more}</div><div class="shelf-row">${cards.join('')}</div></section>`;
  }
  function albumRow(a, sub) {
    const key = 'album:' + a.id;
    const s = sub || `${tr('library.album')} · ${a.albumArtist}`;
    return `<div class="row${ctxClass(key)}" role="link" tabindex="0" data-href="album/${a.id}" data-menu="${key}" data-ctxkey="${key}">${cover(a, '', 150)}<div class="row-text"><div class="row-title clamp2"${lang(a.title)}>${esc(a.title)}</div><div class="row-sub ell"${lang(s)}>${esc(s)}</div></div>${EQ}</div>`;
  }
  function artistRow(ar) {
    const n = ar.albumObjs.length;
    return `<div class="row" role="link" tabindex="0" data-href="artist/${encodeURIComponent(ar.id)}" data-menu="artist:${ar.id}">${cover(ar.albumObjs[0], 'round', 150)}<div class="row-text"><div class="row-title ell"${lang(ar.name)}>${esc(ar.name)}</div><div class="row-sub ell">${tr('library.artist')} · ${tr('count.n-albums', { n })}</div></div></div>`;
  }
  function playlistRow(p) {
    const key = 'playlist:' + p.id;
    return `<div class="row${ctxClass(key)}" role="link" tabindex="0" data-href="playlist/${p.id}" data-menu="${key}" data-ctxkey="${key}">${mosaic(p)}<div class="row-text"><div class="row-title ell">${esc(p.title)}</div><div class="row-sub ell">${tr('library.playlist')} · ${tr('count.n-tracks-short', { n: p.tracks.length })}</div></div>${EQ}</div>`;
  }
  function trackRow(t, i, key, opts = {}) {
    const lead = opts.cover
      ? `<div class="t-cover">${cover(t.album, '', 150)}</div>`
      : `<div class="t-num tnum"><span class="n">${t.no || i + 1}</span>${EQ}</div>`;
    const sub = opts.sub ? opts.sub(t) : (t.artist || t.album.albumArtist);
    const c = cur(), isCur = c && c.id === t.id ? ' is-current' : '';
    return `<div class="trow${opts.cover ? ' with-cover' : ''}${isCur}" role="button" tabindex="0" data-act="play-track" data-key="${key}" data-idx="${i}" data-tid="${t.id}">${lead}`
      + `<div class="t-text"><div class="t-title clamp2"${lang(t.title)}>${esc(t.title)}</div><div class="t-sub ell"${lang(sub)}>${esc(sub)}</div></div>`
      + `<div class="t-dur tnum">${fmt(t.duration)}</div>`
      + `<button class="icon-btn t-more" data-act="track-menu" data-track="${t.id}" data-key="${key}" data-idx="${i}" aria-label="${tr('playback.more')}">${icon('more')}</button></div>`;
  }
  const playIcons = icon('play', 'i-play') + icon('pause', 'i-pause');

  /* ---------- Player: a mirror of the native engine's state ---------- */
  const P = { queue: [], idx: -1, pos: 0, basePos: 0, posAt: 0, playing: false, buffering: false, shuffle: false, repeat: 'off', ctx: store.get('mctx') || '' };
  const cur = () => P.queue[P.idx] || null;
  const toWire = t => ({ id: t.id, title: t.title, artist: t.artist || t.album.albumArtist, album: t.album.title, albumId: t.album.id, coverArt: t.album.cover || null, duration: t.duration, suffix: t.format || null });
  /* A queued track that is no longer in the library still plays; give it a minimal shape */
  function fromWire(w) {
    const t = TRK.get(w.id);
    if (t) return t;
    const album = ALB.get(w.albumId) || { id: w.albumId, title: w.album, albumArtist: w.artist, cover: w.coverArt, tracks: [], category: '', discs: 1, year: 0 };
    return { id: w.id, title: w.title, artist: w.artist, composer: '', duration: w.duration, format: w.suffix || '', album, idx: 0, no: 0, disc: 1 };
  }
  function setPos(v) { P.basePos = P.pos = Math.max(0, v || 0); P.posAt = performance.now(); }

  function applyState(s) {
    const before = cur();
    if (s.queue) P.queue = s.queue.map(fromWire);
    P.idx = s.index == null ? -1 : s.index;
    P.playing = !!s.playing;
    P.buffering = !!s.buffering;
    P.shuffle = !!s.shuffle;
    P.repeat = s.repeat || 'off';
    setPos(s.position);
    if (cur() !== before) onTrackChange();
    else {
      if (s.queue && sheets.queue.classList.contains('is-open')) renderQueue();
      paintPlaying();
      paintProgress();
    }
    paintModes();
  }

  function getCtx(key) {
    const i = key.indexOf(':'), type = key.slice(0, i), id = key.slice(i + 1);
    if (type === 'album') { const a = ALB.get(id); return a && { key, type, id, title: a.title, tracks: a.tracks }; }
    if (type === 'playlist') { const p = PL(id); return p && { key, type, id, title: p.title, tracks: p.tracks.slice() }; }
    if (type === 'artist') { const ar = ART.get(id); return ar && { key, type, id, title: ar.name, tracks: ar.albumObjs.flatMap(a => a.tracks) }; }
    return null;
  }
  function playCtx(key, idx, opts = {}) {
    const ctx = getCtx(key);
    if (!ctx || !ctx.tracks.length) return;
    const shuffle = opts.shuffle != null ? opts.shuffle : P.shuffle;
    if (shuffle !== P.shuffle) B.player('shuffle', { on: shuffle });
    const n = ctx.tracks.length;
    if (idx == null) idx = shuffle ? Math.floor(Math.random() * n) : 0;
    P.ctx = key;
    store.set('mctx', key);
    if (ctx.type === 'album') pushRecent(ctx.id);
    B.player('setQueue', { tracks: ctx.tracks.map(toWire), index: clamp(idx, 0, n - 1), play: opts.autoplay !== false });
  }
  function togglePlay() {
    M.haptic('light');
    if (!cur()) { const a = ALB.get(recent[0]) || albums[0]; if (a) playCtx('album:' + a.id, 0); return; }
    B.player('toggle');
  }
  const advance = () => { if (cur()) B.player('next'); };
  const previous = () => { if (cur()) B.player('prev'); };
  const toggleShuffle = () => B.player('shuffle', { on: !P.shuffle });
  const cycleRepeat = () => B.player('repeat', { mode: P.repeat === 'off' ? 'all' : P.repeat === 'all' ? 'one' : 'off' });
  function seekTo(sec) {
    const t = cur();
    if (!t) return;
    setPos(clamp(sec, 0, Math.max(0, t.duration - .25)));
    paintProgress();
    B.player('seek', { position: P.pos });
  }
  /* Context shown on now playing: where the current track was started from */
  const CTX_TEXT = {
    album: ['playback.playing-from-album', 'queue.from-album-name'],
    playlist: ['playback.playing-from-playlist', 'queue.from-playlist-name'],
    artist: ['playback.playing-from-artist', 'queue.from-artist-name'],
    queue: ['playback.playing-from-queue', ''],
  };
  function nowContext() {
    const t = cur();
    const ctx = P.ctx ? getCtx(P.ctx) : null;
    if (ctx && t && ctx.tracks.some(x => x.id === t.id)) return ctx;
    if (t && t.album) return { type: 'album', title: t.album.title, key: 'album:' + t.album.id };
    return { type: 'queue', title: '' };
  }

  /* ---------- Player surfaces ---------- */
  const mini = $('#mini'), miniArt = $('#miniArt'), miniFill = $('#miniFill');
  let lastTrackId = null;
  function onTrackChange() {
    const t = cur();
    const changed = !t || t.id !== lastTrackId;
    lastTrackId = t ? t.id : null;
    if (t && !isInstrumental(t)) requestLyrics(t);
    renderMini(changed);
    renderNow(changed);
    if (lyOpen()) renderLyrics();
    if (sheets.queue.classList.contains('is-open')) renderQueue();
    syncCurrent();
    paintPlaying();
    paintModes();
    paintProgress();
  }
  function renderMini(changed) {
    const t = cur();
    mini.hidden = !t;
    if (!t) return;
    if (changed || !miniArt.firstChild) miniArt.innerHTML = cover(t.album, changed ? 'cover-enter' : '', 120);
    const title = $('#miniTitle'), artist = $('#miniArtist');
    title.textContent = t.title; title.lang = langCode(t.title);
    artist.textContent = t.artist || t.album.albumArtist;
    mini.style.setProperty('--mini-bg', tone(t.album).mini);
    mini.setAttribute('aria-label', tr('playback.now-playing-name-tap-to-open', { name: t.title }));
  }
  function setWashVars(el, album) {
    const w = coverTone(album);
    el.style.setProperty('--w-top', w.top);
    el.style.setProperty('--w-deep', w.deep);
  }
  function renderNow(changed) {
    const t = cur(), now = sheets.now;
    if (!t) return;
    setWashVars(now, t.album);
    nowWash.set(t.album.cover, isLight());
    if (changed || !$('#nowArt').firstChild) $('#nowArt').innerHTML = cover(t.album, changed ? 'cover-enter' : '', 600);
    if (changed || !$('#nowThumb').firstChild) $('#nowThumb').innerHTML = cover(t.album, '', 600);
    $('#lyTitle').innerHTML = `<span${lang(t.title)}>${esc(t.title)}</span>`;
    const lan = t.artist || t.album.albumArtist;
    $('#lyArtist').innerHTML = `<span${lang(lan)}>${esc(lan)}</span>`;
    $('#nowTitle').innerHTML = `<span${lang(t.title)}>${esc(t.title)}</span>`;
    const ar = $('#nowArtist');
    const an = t.artist || t.album.albumArtist;
    ar.innerHTML = `<span${lang(an)}>${esc(an)}</span>`;
    ar.disabled = !artistOf(an) && !artistOf(t.album.albumArtist);
    const ctx = nowContext();
    $('#nowCtxLabel').textContent = tr(CTX_TEXT[ctx.type][0]);
    $('#nowCtxTitle').innerHTML = `<span${lang(ctx.title)}>${esc(ctx.title)}</span>`;
    paintLyricsButton();
  }
  function paintLyricsButton() {
    const t = cur(), btn = $('#btnLyrics');
    const st = lyricsState(t);
    btn.disabled = st === 'none';
    btn.setAttribute('aria-label', st === 'none' ? tr('lyrics.lyrics-none-for-this-track') : tr('lyrics.lyrics'));
  }
  function paintPlaying() {
    root.classList.toggle('is-playing', !!P.playing);
    nowWash.playing = !!P.playing;
    const label = P.playing ? tr('playback.pause') : tr('playback.play');
    $$('.ctl-play, .mini-play').forEach(b => b.setAttribute('aria-label', label));
  }
  function paintModes() {
    const rep = P.repeat === 'all' ? 1 : P.repeat === 'one' ? 2 : 0;
    $$('[data-act="shuffle"]').forEach(b => { b.classList.toggle('is-on', P.shuffle); b.setAttribute('aria-pressed', String(P.shuffle)); });
    $$('[data-act="repeat"]').forEach(b => {
      b.classList.toggle('is-on', rep > 0); b.classList.toggle('is-one', rep === 2);
      b.setAttribute('aria-pressed', String(rep > 0));
      b.setAttribute('aria-label', [tr('playback.repeat-mode-off'), tr('playback.repeat-mode-all'), tr('playback.repeat-mode-one')][rep]);
    });
    $$('[data-repeat-label]').forEach(s => { s.textContent = rep === 2 ? tr('playback.repeat-one') : tr('playback.repeat'); });
  }
  let seekDrag = null, seekValue = 0;
  function paintProgress() {
    const t = cur();
    const dur = t ? t.duration : 0;
    const pos = seekDrag ? seekValue * dur : P.pos;
    const v = dur ? clamp(pos / dur, 0, 1) : 0;
    miniFill.style.width = (v * 100).toFixed(3) + '%';
    for (const s of $$('.seek')) {
      const bar = $('[data-seek]', s);
      if (bar !== seekDrag) bar.style.setProperty('--v', v);
      $('[data-cur]', s).textContent = fmt(pos);
      $('[data-rem]', s).textContent = fmt(dur);
    }
    if (lyOpen()) paintLyrics(false);
  }
  /* Rows, cards and play buttons that belong to the current track or context */
  function syncCurrent() {
    const t = cur(), id = t ? t.id : '', key = t ? P.ctx : '';
    $$('[data-tid]').forEach(el => el.classList.toggle('is-current', el.dataset.tid === id));
    $$('[data-ctxkey]').forEach(el => el.classList.toggle('is-ctx', el.dataset.ctxkey === key));
  }

  /* ---------- Lyrics: in place inside Now Playing ---------- */
  const nowWash = new M.Wash($('#nowFlow'));
  const lyScroll = $('#lyScroll'), lyLines = $('#lyLines');
  const ly = { lines: [], synced: false, idx: -1, userAt: 0 };
  const lyOpen = () => sheets.now.classList.contains('is-ly');
  let lyFlow = null;
  /* The position between the engine's progress reports, for the word-by-word fill */
  function livePos() {
    const t = cur();
    if (!t) return 0;
    if (seekDrag) return seekValue * t.duration;
    return P.playing ? Math.min(t.duration, P.basePos + (performance.now() - P.posAt) / 1000) : P.pos;
  }
  const lyJob = () => { if (lyFlow) lyFlow.update(livePos()); };
  function dropFlow() { if (lyFlow) { lyFlow.destroy(); lyFlow = null; } }
  /* The lines fill the room between the small-cover header and the seek bar */
  function layoutLyrics() {
    const head = $('#nowHead'), sk = $('#nowSeek'), sh = sheets.now.getBoundingClientRect();
    const top = head.offsetTop + head.offsetHeight + 4;
    const bottom = sk.getBoundingClientRect().top - sh.top - 6;
    lyScroll.style.top = top + 'px';
    lyScroll.style.height = Math.max(120, bottom - top) + 'px';
    if (lyFlow) lyFlow.measure();
  }
  function setLyrics(on, animate) {
    const el = sheets.now;
    if (on === lyOpen()) { if (on) layoutLyrics(); return; }
    const art = $('#nowArt'), thumb = $('#nowThumb');
    const big = $('img.cover', art), small = $('img.cover', thumb);
    const canFly = animate && big && small;
    const from = canFly ? M.rectIn(on ? big : small, el) : null;
    el.classList.toggle('is-ly', on);
    $('#btnLyrics').setAttribute('aria-pressed', String(on));
    if (on) { layoutLyrics(); renderLyrics(); M.addJob(lyJob); }
    else { M.removeJob(lyJob); dropFlow(); }
    if (canFly) {
      const to = M.rectIn(on ? small : big, el);
      thumb.classList.add('is-hidden'); art.classList.add('is-hidden');
      M.fly(big.src, from, to, on ? [10, 6] : [6, 10], el).then(() => { thumb.classList.remove('is-hidden'); art.classList.remove('is-hidden'); });
    }
  }
  function lyEmpty(ic, title, text, action = '') {
    dropFlow();
    ly.lines = []; ly.synced = false;
    lyLines.className = 'ly-lines is-empty';
    lyLines.innerHTML = `<div class="ly-empty">${icon(ic)}<p class="ly-empty-title">${title}</p><p class="ly-empty-text">${text}</p>${action}</div>`;
  }
  function renderLyrics() {
    const t = cur();
    if (!t) return;
    ly.idx = -1;
    if (isInstrumental(t)) return lyEmpty('note', tr('lyrics.instrumental'), tr('lyrics.this-track-is-an-instrumental-piece'));
    const k = LYR.get(t.id);
    if (!k || k.state === 'loading') {
      requestLyrics(t);
      dropFlow();
      ly.lines = [];
      lyLines.className = 'ly-lines is-empty';
      lyLines.innerHTML = '<div class="ly-empty"><span class="spinner" aria-hidden="true"></span><p class="ly-empty-title">' + tr('lyrics.finding-lyrics') + '</p></div>';
      return;
    }
    if (k.state === 'error') return lyEmpty('lyrics', tr('lyrics.lyrics-are-unavailable-right-now'), esc(k.message), `<button class="chip" data-act="lyrics-retry">${tr('lyrics.try-again')}</button>`);
    const d = k.data;
    if (!d || !d.lines.length) {
      return lyEmpty('lyrics', tr('lyrics.no-lyrics-found'), settings.lyricsOnline ? tr('lyrics.neither-the-server-nor-the-online-this-track') : tr('lyrics.the-server-has-no-lyrics-this-track'));
    }
    ly.lines = d.lines;
    ly.synced = !!d.synced;
    const lc = langCode(d.lines.map(l => l.text).join('')) || langCode(t.title);
    lyLines.className = 'ly-lines';
    if (lc) lyLines.lang = lc; else lyLines.removeAttribute('lang');
    lyLines.innerHTML = d.lines.map((l, i) => {
      if (!l.text) return ly.synced ? `<p class="ly-line ly-gap" data-act="ly-seek" data-i="${i}" aria-label="${tr('lyrics.instrumental-break')}"><i></i><i></i><i></i></p>` : '<p class="ly-line ly-blank"></p>';
      return `<p class="ly-line${ly.synced ? '' : ' is-static'}" ${ly.synced ? `data-act="ly-seek" data-i="${i}"` : ''}>${esc(l.text)}</p>`;
    }).join('')
      + `<p class="ly-note">${d.source === 'lrclib' ? tr('lyrics.lyrics-from-lrclib-a-public-lyrics') : tr('lyrics.lyrics-from-the-music-file')}</p>`;
    dropFlow();
    lyScroll.scrollTop = 0;
    if (ly.synced) {
      lyFlow = new M.LyricFlow(lyScroll, $$('.ly-line', lyLines), ly.lines.map(l => (l.time == null ? null : l.time)), { extra: $$('.ly-note', lyLines) });
      lyFlow.update(livePos(), true);
    }
  }
  function paintLyrics(jump) { if (lyFlow) lyFlow.update(livePos(), jump); }

  /* ---------- Queue view ---------- */
  const qList = $('#qList');
  function qRow(t, i, isNow) {
    const an = t.artist || t.album.albumArtist;
    const tail = isNow ? EQ
      : `<button class="icon-btn" data-act="q-remove" data-q="${i}" aria-label="${tr('queue.remove-from-queue-short')}">${icon('minus-circle')}</button><span class="icon-btn grip" aria-label="${tr('queue.drag-to-reorder')}">${icon('grip')}</span>`;
    return `<div class="q-row${isNow ? ' is-now' : ''}"${isNow ? '' : ` role="button" tabindex="0" data-act="q-jump" data-q="${i}"`}>${cover(t.album, '', 120)}<div class="row-text"><div class="row-title ell"${lang(t.title)}>${esc(t.title)}</div><div class="row-sub ell"${lang(an)}>${esc(an)} · ${fmt(t.duration)}</div></div>${tail}</div>`;
  }
  function renderQueue() {
    const t = cur();
    if (!t) { qList.innerHTML = `<p class="q-empty">${tr('queue.the-queue-is-empty')}</p>`; return; }
    let html = `<div class="q-head"><h2 class="q-head-title">${tr('playback.now-playing')}</h2></div>${qRow(t, P.idx, true)}`;
    const up = [];
    for (let i = P.idx + 1; i < P.queue.length; i++) up.push(qRow(P.queue[i], i, false));
    const ctx = nowContext();
    const note = ctx.title ? `<span class="q-head-note ell"${lang(ctx.title)}>${tr(CTX_TEXT[ctx.type][1], { name: esc(ctx.title) })}</span>` : '';
    html += `<div class="q-head"><h2 class="q-head-title">${tr('queue.up-next')}</h2>${note}</div>`
      + (up.length ? up.join('') : `<p class="q-empty">${P.repeat === 'all' ? tr('queue.playback-starts-again-from-the-first') : tr('queue.no-more-tracks-after-this-one')}</p>`);
    qList.innerHTML = html;
  }
  /* Reordering by dragging the grip */
  let qDrag = null;
  qList.addEventListener('pointerdown', e => {
    const g = e.target.closest('.grip');
    if (!g) return;
    const row = g.closest('.q-row');
    const rows = $$('.q-row[data-q]', qList);
    qDrag = { row, rows, idx: rows.indexOf(row), to: rows.indexOf(row), y0: e.clientY, h: row.offsetHeight };
    row.classList.add('is-dragging');
    rows.forEach(r => { if (r !== row) r.style.transition = 'transform 160ms cubic-bezier(.16,1,.3,1)'; });
    g.setPointerCapture(e.pointerId);
    e.preventDefault(); e.stopPropagation();
  });
  qList.addEventListener('pointermove', e => {
    if (!qDrag) return;
    const d = qDrag, dy = e.clientY - d.y0;
    d.row.style.transform = `translateY(${dy}px)`;
    d.to = clamp(d.idx + Math.round(dy / d.h), 0, d.rows.length - 1);
    d.rows.forEach((r, j) => {
      if (j === d.idx) return;
      const off = j > d.idx && j <= d.to ? -d.h : j < d.idx && j >= d.to ? d.h : 0;
      r.style.transform = off ? `translateY(${off}px)` : '';
    });
  });
  const endDrag = () => {
    if (!qDrag) return;
    const d = qDrag; qDrag = null;
    if (d.to !== d.idx) {
      const from = +d.rows[d.idx].dataset.q, to = +d.rows[d.to].dataset.q;
      B.player('move', { from, to });
    } else renderQueue();
    suppressClick = true; setTimeout(() => { suppressClick = false; }, 0);
  };
  qList.addEventListener('pointerup', endDrag);
  qList.addEventListener('pointercancel', endDrag);

  /* ---------- Views ---------- */
  const state = { homeCat: ALL, searchQ: '', searchType: 'all', recentSearches: store.get('msearches') || [], libFilter: '', libSort: 'recent' };

  /* One category's part of Home; `preview` keeps the album grid short (drawn beside the page while swiping) */
  function homePane(cat, preview) {
    let html = `<div class="quick">${byRecent(byCat(cat)).slice(0, 8).map(quickItem).join('')}</div>`;
    const grid = list => (preview ? list.slice(0, 24) : list).map(a => albumCard(a)).join('');
    if (cat === ALL) {
      if (CATS.length) {
        for (const c of CATS) {
          const list = byRecent(byCat(c)).slice(0, 12);
          html += shelf(esc(L.categoryLabel(c)), list.map(a => albumCard(a)), `<button class="text-btn" data-act="home-cat" data-cat="${esc(c)}">${tr('page.show-all')}</button>`);
        }
      } else {
        html += `<section><div class="sec-head"><h2 class="sec-title">${tr('library.all-albums')}</h2><span class="sec-note">${tr('count.n-albums-short', { n: albums.length })}</span></div><div class="grid2">${grid(byRecent(albums))}</div></section>`;
      }
    } else {
      const ars = artists.filter(ar => ar.categories.includes(cat) && !L.isVarious(ar.name))
        .sort((x, y) => y.albumObjs.length - x.albumObjs.length).slice(0, 12);
      if (ars.length) html += shelf(tr('library.artists'), ars.map(artistCard));
      const all = byCat(cat).sort((x, y) => (y.year || 0) - (x.year || 0));
      html += `<section><div class="sec-head"><h2 class="sec-title">${tr('library.cat', { cat: esc(L.categoryLabel(cat)) })}</h2><span class="sec-note">${tr('count.n-albums-short', { n: all.length })}</span></div><div class="grid2">${grid(all)}</div></section>`;
    }
    return html;
  }
  function viewHome() {
    const cat = CATS.includes(state.homeCat) ? state.homeCat : ALL;
    const chips = CATS.length ? [ALL, ...CATS].map(c => `<button class="chip${c === cat ? ' is-active' : ''}" data-act="home-cat" data-cat="${esc(c)}" aria-pressed="${c === cat}">${c === ALL ? tr('library.all') : esc(L.categoryLabel(c))}</button>`).join('') : '';
    const html = `<div class="home-head"><img class="wordmark wordmark-dark" src="brand/lockup_on-dark.svg" alt="ZEUS MUSiC"><img class="wordmark wordmark-light" src="brand/lockup_on-light.svg" alt="ZEUS MUSiC"><button class="icon-btn" data-href="settings" aria-label="${tr('nav.settings')}">${icon('gear')}</button></div>`
      + (chips ? `<div class="sticky-chips"><div class="chip-row" role="group" aria-label="${tr('library.categories')}">${chips}</div></div>` : '')
      + `<div class="home-pane">${homePane(cat)}</div>`;
    return { root: true, html };
  }

  function search(q) {
    const n = norm(q);
    if (!n) return { tracks: [], albums: [], artists: [], order: [] };
    const score = (title, all) => { const nt = norm(title); return nt.startsWith(n) ? 3 : nt.includes(' ' + n) ? 2.5 : nt.includes(n) ? 2 : all.includes(n) ? 1 : 0; };
    const tracks = [];
    for (const a of albums) for (const t of a.tracks) { const s = score(t.title, t.n + ' ' + a.n); if (s) tracks.push([t, s]); }
    tracks.sort((x, y) => y[1] - x[1] || x[0].title.length - y[0].title.length);
    const ars = artists.map(ar => [ar, score(ar.name, ar.n)]).filter(x => x[1] > 0).sort((x, y) => y[1] - x[1]);
    const alb = albums.map(a => [a, score(a.title, a.n)]).filter(x => x[1] > 0).sort((x, y) => y[1] - x[1] || x[0].title.length - y[0].title.length);
    /* Groups keep the order tracks, albums, artists unless another group holds a clearly better match */
    const best = { tracks: tracks.length ? tracks[0][1] : 0, albums: alb.length ? alb[0][1] : 0, artists: ars.length ? ars[0][1] : 0 };
    const order = ['tracks', 'albums', 'artists'].sort((x, y) => best[y] - best[x]);
    return { tracks: tracks.map(x => x[0]), albums: alb.map(x => x[0]), artists: ars.map(x => x[0]), order };
  }
  function searchBody(q) {
    if (!q.trim()) {
      let html = '';
      if (state.recentSearches.length) {
        html += `<section><div class="sec-head"><h2 class="sec-title">${tr('search.recent-searches')}</h2><button class="text-btn" data-act="recent-clear">${tr('search.clear')}</button></div>`
          + state.recentSearches.map(s => `<div class="row recent-row" role="button" tabindex="0" data-act="recent-q" data-q="${esc(s)}">${icon('clock', 'i-clock')}<div class="row-text"><div class="row-title ell"${lang(s)}>${esc(s)}</div></div><button class="icon-btn" data-act="recent-remove" data-q="${esc(s)}" aria-label="${tr('search.remove-from-recent-searches')}">${icon('x')}</button></div>`).join('')
          + '</section>';
      }
      const used = new Set();
      const rep = list => { const a = list.filter(x => x.cover && !used.has(x.id)).sort((x, y) => washFor(y).chroma - washFor(x).chroma)[0] || list[0]; if (a) used.add(a.id); return a; };
      const tiles = [...CATS, ALL].map(c => {
        const list = byCat(c), a = rep(list);
        return `<div class="tile" role="link" tabindex="0" data-href="category/${encodeURIComponent(c)}" style="--tile:${washFor(a).top}"><div class="tile-name">${c === ALL ? tr('library.all-albums') : esc(L.categoryLabel(c))}</div><div class="tile-count">${tr('count.n-albums', { n: list.length })}</div>${cover(a, '', 150)}</div>`;
      }).join('');
      const ars = artists.filter(ar => !L.isVarious(ar.name)).sort((x, y) => y.albumObjs.length - x.albumObjs.length || y.trackCount - x.trackCount).slice(0, 12);
      return html + `<section><div class="sec-head"><h2 class="sec-title">${tr('search.browse-categories')}</h2></div><div class="tiles">${tiles}</div></section>`
        + shelf(tr('library.artists'), ars.map(artistCard));
    }
    const res = search(q);
    const total = res.tracks.length + res.albums.length + res.artists.length;
    if (!total) return `<div class="empty">${icon('search')}<p class="empty-title"${lang(q)}>${tr('search.no-results-for-q-short', { q: esc(q) })}</p><p class="empty-text">${tr('search.check-the-spelling-or-try-other')}</p></div>`;
    const type = state.searchType;
    const types = [['all', tr('library.all')], ['tracks', tr('library.tracks')], ['albums', tr('library.albums')], ['artists', tr('library.artists')]];
    const chips = `<div class="chip-row search-chips" role="group" aria-label="${tr('search.result-type')}">${types.map(([k, l]) => `<button class="chip${k === type ? ' is-active' : ''}" data-act="search-type" data-type="${k}" aria-pressed="${k === type}">${l}</button>`).join('')}</div>`;
    const lim = type === 'all' ? 4 : 60;
    const group = (k, title, list, row) => {
      if (!list.length || (type !== 'all' && type !== k)) return '';
      const more = type === 'all' && list.length > lim ? `<button class="text-btn" data-act="search-type" data-type="${k}">${tr('page.show-all')}</button>` : `<span class="sec-note">${tr('count.n-items', { n: list.length })}</span>`;
      return `<section class="result-group"><div class="sec-head"><h2 class="sec-title">${title}</h2>${more}</div>${list.slice(0, lim).map(row).join('')}</section>`;
    };
    const groups = {
      tracks: () => group('tracks', tr('library.tracks'), res.tracks, t => trackRow(t, t.idx, 'album:' + t.album.id, { cover: true, sub: x => `${x.artist || x.album.albumArtist} · ${x.album.title}` })),
      albums: () => group('albums', tr('library.albums'), res.albums, a => albumRow(a, `${tr('library.album')} · ${a.albumArtist}${a.year ? ' · ' + a.year : ''}`)),
      artists: () => group('artists', tr('library.artists'), res.artists, artistRow)
    };
    return chips + res.order.map(k => groups[k]()).join('');
  }
  function viewSearch(arg) {
    if (arg != null && arg !== state.searchQ) { state.searchQ = arg; state.searchType = 'all'; }
    const q = state.searchQ;
    const html = `<div class="large-head"><h1 class="large-title">${tr('nav.search')}</h1></div>`
      + `<div class="search-bar"><label class="field">${icon('search')}<input id="searchInput" type="search" enterkeyhint="search" placeholder="${tr('search.albums-artists-or-tracks')}" value="${esc(q)}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="${tr('nav.search')}"><button class="icon-btn" id="searchClear" data-act="search-clear" aria-label="${tr('search.clear-search')}"${q ? '' : ' hidden'}>${icon('x')}</button></label></div>`
      + `<div id="searchBody">${searchBody(q)}</div>`;
    return { root: true, html, mount: mountSearch };
  }
  const composing = e => e.isComposing || e.keyCode === 229;
  function mountSearch() {
    const input = $('#searchInput');
    /* While an input method is composing, the field holds unfinished text: the search waits for the chosen text */
    input.addEventListener('input', e => { if (!e.isComposing) setSearch(input.value, false); });
    input.addEventListener('compositionend', () => setSearch(input.value, false));
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !composing(e)) { rememberSearch(); input.blur(); } });
  }
  function setSearch(q, rerenderInput) {
    if (q !== state.searchQ) state.searchType = 'all';
    state.searchQ = q;
    const input = $('#searchInput');
    if (rerenderInput && input) input.value = q;
    const clr = $('#searchClear');
    if (clr) clr.hidden = !q;
    $('#searchBody').innerHTML = searchBody(q);
    const route = q ? 'search/' + encodeURIComponent(q) : 'search';
    history.replaceState(null, '', '#' + route);
    nav.base = route; nav.stacks.search[0] = route;
  }
  function rememberSearch() {
    const q = state.searchQ.trim();
    if (q) { state.recentSearches = [q, ...state.recentSearches.filter(x => x !== q)].slice(0, CFG.recentSearches); store.set('msearches', state.recentSearches); }
  }

  function viewAlbum(id) {
    const a = ALB.get(id);
    if (!a) return viewMissing(tr('page.this-album-doesnt-exist-or-has'));
    const key = 'album:' + id, ar = artistOf(a.albumArtist);
    const artist = ar
      ? `<button class="hero-artist" data-href="artist/${encodeURIComponent(ar.id)}"><span class="ell"${lang(a.albumArtist)}>${esc(a.albumArtist)}</span></button>`
      : `<span class="hero-artist"><span class="ell"${lang(a.albumArtist)}>${esc(a.albumArtist)}</span></span>`;
    const multi = a.discs > 1;
    let rows = '';
    if (multi) {
      const discs = new Map();
      a.tracks.forEach((t, i) => { const d = t.disc || 1; if (!discs.has(d)) discs.set(d, []); discs.get(d).push([t, i]); });
      for (const [d, list] of discs) {
        rows += `<div class="disc">${icon('disc')}<span>${tr('count.disc-n', { n: d })}</span><span class="sec-note">${tr('count.n-tracks-short', { n: list.length })} · ${fmtLong(list.reduce((s, x) => s + x[0].duration, 0))}</span></div>`
          + list.map(([t, i]) => trackRow(t, i, key)).join('');
      }
    } else rows = a.tracks.map((t, i) => trackRow(t, i, key)).join('');
    const formats = I18N.list([...new Set(a.tracks.map(t => (t.format || '').toUpperCase()).filter(Boolean))]);
    const more = ar ? ar.albumObjs.filter(x => x.id !== id) : [];
    const html = `<div class="hero"><div class="hero-wash"></div><div class="hero-art">${cover(a, '', 600)}</div>`
      + `<h1 class="hero-title${a.title.length > 44 ? ' is-long' : ''}"${lang(a.title)}>${esc(a.title)}</h1>${artist}`
      + `<div class="hero-meta">${a.year ? a.year + ' · ' : ''}${tr('count.n-tracks-short', { n: a.tracks.length })} · ${fmtLong(a.duration)}</div></div>`
      + `<div class="hero-actions"><button class="icon-btn" data-act="add-to-playlist" data-key="${key}" aria-label="${tr('playlist.add-to-playlist')}">${icon('playlist-add')}</button>`
      + `<button class="icon-btn" data-act="menu" data-menu="${key}" aria-label="${tr('playback.more')}">${icon('more')}</button><span class="spacer"></span>`
      + `<button class="icon-btn shuffle" data-act="play-ctx" data-key="${key}" data-shuffle="1" aria-label="${tr('playback.shuffle-this-album')}">${icon('shuffle')}</button>`
      + `<button class="fab${ctxClass(key)}" data-act="play-ctx" data-key="${key}" data-ctxkey="${key}" aria-label="${tr('playback.play')}">${playIcons}</button></div>`
      + `<div class="tracks">${rows}</div>`
      + `<div class="album-foot">${a.year ? `<div>${tr('count.released-y', { y: a.year })}</div>` : ''}<div>${multi ? `${tr('count.n-discs', { n: a.discs })} · ` : ''}${tr('count.n-tracks', { n: a.tracks.length })} · ${fmtLong(a.duration)}</div>${formats ? `<div>${tr('count.format-list', { list: formats })}</div>` : ''}</div>`
      + (more.length ? shelf(tr('page.more-by-name', { name: esc(a.albumArtist) }), more.slice(0, 10).map(x => albumCard(x, x.year ? String(x.year) : ''))) : '');
    return { title: a.title, washAlbum: a, html };
  }

  function viewArtist(id) {
    const ar = ART.get(id);
    if (!ar) return viewMissing(tr('page.this-artist-doesnt-exist-or-has'));
    const key = 'artist:' + id;
    const colorAlbum = ar.albumObjs.find(a => washFor(a).chroma > .12) || ar.albumObjs[0];
    const html = `<div class="hero artist-hero"><div class="hero-wash"></div><h1 class="artist-name"${lang(ar.name)}>${esc(ar.name)}</h1>`
      + `<div class="hero-meta">${tr('library.artist')} · ${tr('count.n-albums', { n: ar.albumObjs.length })} · ${tr('count.n-tracks', { n: ar.trackCount })}</div></div>`
      + `<div class="hero-actions"><button class="icon-btn" data-act="menu" data-menu="${key}" aria-label="${tr('playback.more')}">${icon('more')}</button><span class="spacer"></span>`
      + `<button class="icon-btn shuffle" data-act="play-ctx" data-key="${key}" data-shuffle="1" aria-label="${tr('playback.shuffle-this-artist')}">${icon('shuffle')}</button>`
      + `<button class="fab${ctxClass(key)}" data-act="play-ctx" data-key="${key}" data-ctxkey="${key}" aria-label="${tr('playback.play')}">${playIcons}</button></div>`
      + `<section><div class="sec-head"><h2 class="sec-title">${tr('library.albums')}</h2><span class="sec-note">${tr('count.n-albums-short', { n: ar.albumObjs.length })}</span></div><div class="grid2">${ar.albumObjs.map(a => albumCard(a, [a.year, a.category && L.categoryLabel(a.category)].filter(Boolean).join(' · '))).join('')}</div></section>`;
    return { title: ar.name, washAlbum: colorAlbum, html };
  }

  function viewPlaylist(id) {
    const p = PL(id);
    if (!p) return viewMissing(tr('page.this-playlist-doesnt-exist-or-has'));
    const key = 'playlist:' + id;
    const empty = !p.tracks.length;
    const rows = empty
      ? `<div class="empty">${icon('playlist')}<p class="empty-title">${tr('page.playlist-empty-short')}</p></div>`
      : p.tracks.map((t, i) => trackRow(t, i, key, { cover: true, sub: x => `${x.artist || x.album.albumArtist} · ${x.album.title}` })).join('');
    const html = `<div class="hero"><div class="hero-wash"></div><div class="hero-art">${mosaic(p)}</div>`
      + `<h1 class="hero-title">${esc(p.title)}</h1>${p.desc ? `<p class="hero-desc">${esc(p.desc)}</p>` : ''}`
      + `<div class="hero-meta" style="margin-top:6px">${tr('library.playlist')} · ${tr('count.n-tracks-short', { n: p.tracks.length })}${empty ? '' : ' · ' + fmtLong(plDuration(p))}</div></div>`
      + `<div class="hero-actions"><button class="icon-btn" data-act="menu" data-menu="${key}" aria-label="${tr('playback.more')}">${icon('more')}</button><span class="spacer"></span>`
      + (empty ? '' : `<button class="icon-btn shuffle" data-act="play-ctx" data-key="${key}" data-shuffle="1" aria-label="${tr('playback.shuffle-this-playlist')}">${icon('shuffle')}</button><button class="fab${ctxClass(key)}" data-act="play-ctx" data-key="${key}" data-ctxkey="${key}" aria-label="${tr('playback.play')}">${playIcons}</button>`)
      + `</div><div class="tracks">${rows}</div>`;
    return { title: p.title, washAlbum: plColorAlbum(p), html };
  }

  function viewCategory(arg) {
    const c = [...CATS, ALL].includes(arg) ? arg : ALL;
    const list = byCat(c).sort((x, y) => (y.year || 0) - (x.year || 0));
    const a = list.filter(x => x.cover).sort((x, y) => washFor(y).chroma - washFor(x).chroma)[0] || list[0];
    const name = c === ALL ? tr('library.all-albums') : L.categoryLabel(c);
    const nArt = artists.filter(ar => c === ALL || ar.categories.includes(c)).length;
    const html = `<div class="hero artist-hero"><div class="hero-wash"></div><h1 class="artist-name">${esc(name)}</h1><div class="hero-meta">${tr('count.n-albums', { n: list.length })} · ${tr('count.n-artists', { n: nArt })}</div></div>`
      + `<section><div class="sec-head" style="margin-top:22px"><h2 class="sec-title">${tr('library.albums')}</h2><span class="sec-note">${tr('page.by-release-year')}</span></div><div class="grid2">${list.map(x => albumCard(x)).join('')}</div></section>`;
    return { title: name, washAlbum: a, html };
  }

  const SORTS = { recent: 'page.recently-played', name: 'sidebar.name', artist: 'library.artists' };   /* labels, translated where shown */
  function libItems() {
    const f = state.libFilter, s = state.libSort;
    const coll = L.collator;
    let items = [];
    if (!f || f === 'playlist') items.push(...playlists.map(p => ({ kind: 'playlist', o: p, name: p.title, by: '' })));
    if (!f || f === 'album') items.push(...byRecent(albums).map(a => ({ kind: 'album', o: a, name: a.title, by: a.albumArtist })));
    if (!f || f === 'artist') items.push(...artists.slice().sort((x, y) => coll.compare(x.name, y.name)).map(ar => ({ kind: 'artist', o: ar, name: ar.name, by: ar.name })));
    if (s === 'name') items.sort((x, y) => coll.compare(x.name, y.name));
    if (s === 'artist') items.sort((x, y) => coll.compare(x.by || '￿', y.by || '￿') || coll.compare(x.name, y.name));
    return items;
  }
  function viewLibrary() {
    const f = state.libFilter;
    const chipDefs = [['playlist', tr('library.playlists')], ['album', tr('library.albums')], ['artist', tr('library.artists')]];
    const chips = f
      ? `<button class="chip chip-x" data-act="lib-chip" data-f="" aria-label="${tr('sidebar.clear-filter')}">${icon('x')}</button><button class="chip is-active" data-act="lib-chip" data-f="" aria-pressed="true">${chipDefs.find(c => c[0] === f)[1]}</button>`
      : chipDefs.map(([k, l]) => `<button class="chip" data-act="lib-chip" data-f="${k}" aria-pressed="false">${l}</button>`).join('');
    const items = libItems();
    const rows = items.map(it => it.kind === 'playlist' ? playlistRow(it.o) : it.kind === 'album' ? albumRow(it.o) : artistRow(it.o)).join('');
    const newRow = f === 'playlist' ? `<div class="row" role="button" tabindex="0" data-act="new-playlist"><div class="cover cover-new">${icon('plus')}</div><div class="row-text"><div class="row-title">${tr('playlist.new-playlist')}</div></div></div>` : '';
    const sortLabel = tr(SORTS[state.libSort]);
    const html = `<div class="large-head"><h1 class="large-title">${tr('nav.library')}</h1><button class="icon-btn" data-act="new-playlist" aria-label="${tr('playlist.new-playlist')}">${icon('plus')}</button></div>`
      + `<div class="chip-row lib-chips" role="group" aria-label="${tr('sidebar.library-filter')}">${chips}</div>`
      + `<div class="lib-sort"><button class="sort-btn" data-act="lib-sort" aria-label="${tr('sidebar.sort-by-name', { name: sortLabel })}">${icon('sort')}<span>${sortLabel}</span></button><span class="lib-count">${tr('count.n-items', { n: items.length })}</span></div>`
      + newRow + rows;
    return { root: true, html };
  }

  /* The preferred and the alternate address; with both set, the one in use is marked */
  function serverRows(s) {
    const list = s.servers || (s.server ? [s.server] : []);
    const row = (label, addr) => `<div class="set-row"><span class="set-label">${label}${list.length > 1 && addr === s.server ? `<span class="set-sub">${tr('settings.in-use')}</span>` : ''}</span><span class="set-value tnum">${addr ? esc(addr) : tr('settings.not-set')}</span></div>`;
    return row(tr('settings.server-address'), list[0] || '') + row(tr('settings.alternate-address'), list[1] || '');
  }

  function viewSettings() {
    const s = B.current || {};
    const seg = ['system', 'dark', 'light'].map((v, i) => `<button class="${settings.theme === v ? 'is-active' : ''}" data-act="set-theme" data-v="${v}" aria-pressed="${settings.theme === v}">${[tr('settings.system'), tr('settings.dark'), tr('settings.light')][i]}</button>`).join('');
    const langSeg = [['system', tr('settings.system'), ''], ['zh', tr('settings.language-chinese'), 'zh-Hans'], ['en', tr('settings.language-english'), 'en']].map(([v, l, lg]) => `<button class="${I18N.pref === v ? 'is-active' : ''}" data-act="set-lang" data-v="${v}" aria-pressed="${I18N.pref === v}"${lg ? ` lang="${lg}"` : ''}>${l}</button>`).join('');
    /* Background colours as swatches, each in the current theme */
    const swatches = `<div class="swatches" role="group" aria-label="${tr('settings.background')}">${window.ZeusPaint.names.map(k => {
      const name = tr(CFG.backgrounds[k].name), on = window.ZeusPaint.chosen() === k;
      const L = window.ZeusPaint.palette(k, 'light'), D = window.ZeusPaint.palette(k, 'dark');
      return `<button class="swatch" data-act="set-background" data-v="${k}" aria-pressed="${on}" aria-label="${name}" style="background:linear-gradient(135deg, ${L.bg} 0 50%, ${D.panel} 50% 100%)"></button>`;
    }).join('')}</div>`;
    const html = `<div class="set-page"><h1 class="set-title-large">${tr('nav.settings')}</h1>`
      + `<section class="set-sec"><h2 class="set-sec-title">${tr('settings.music-server')}</h2><div class="set-group">`
      + serverRows(s)
      + `<div class="set-row"><span class="set-label">${tr('settings.account')}</span><span class="set-value">${esc(s.user || '')}</span></div>`
      + `<div class="set-row"><span class="set-label">${tr('nav.library')}</span><span class="set-value">${tr('count.a-albums-n-tracks', { a: albums.length, n: TRK.size })}</span></div>`
      + `<button class="set-row is-action" data-act="edit-servers">${tr('settings.edit-server-addresses')}</button>`
      + `<button class="set-row is-action" data-act="reload-library">${tr('settings.reload-library')}</button>`
      + `<button class="set-row is-action is-danger" data-act="logout">${tr('settings.disconnect')}</button></div></section>`
      + `<section class="set-sec"><h2 class="set-sec-title">${tr('settings.appearance')}</h2><div class="set-group"><div class="set-row"><div class="seg" role="group" aria-label="${tr('settings.theme')}">${seg}</div></div>`
      + `<div class="set-row"><span class="set-label">${tr('settings.background')}</span>${swatches}</div></div>`
      + `</section>`
      + `<section class="set-sec"><h2 class="set-sec-title">${tr('settings.language')}</h2><div class="set-group"><div class="set-row"><div class="seg" role="group" aria-label="${tr('settings.language')}">${langSeg}</div></div></div>`
      + `</section>`
      + `<section class="set-sec"><h2 class="set-sec-title">${tr('lyrics.lyrics')}</h2><div class="set-group"><div class="set-row"><span class="set-label">${tr('settings.find-lyrics-online')}</span><button class="switch${settings.lyricsOnline ? ' is-on' : ''}" role="switch" aria-checked="${!!settings.lyricsOnline}" data-act="toggle-lyrics-online" aria-label="${tr('settings.find-lyrics-online')}"></button></div></div>`
      + `<p class="set-note">${tr('settings.lyrics-online-privacy')}</p></section>`
      + `<section class="set-sec"><h2 class="set-sec-title">${tr('settings.about')}</h2><div class="set-group"><div class="set-row"><span class="set-label">${esc(PRODUCT.name)}</span><span class="set-value">${esc(PRODUCT.version)}</span></div></div>`
      + `<p class="set-note">${esc(PRODUCT.copyright)} · ${tr('settings.released-under-the-gnu-general-public')}</p></section></div>`;
    return { title: tr('nav.settings'), html };
  }

  function viewMissing(text) {
    return { title: '', html: `<div style="height:var(--nav-h)"></div><div class="empty">${icon('album')}<p class="empty-title">${tr('page.this-page-cant-be-opened')}</p><p class="empty-text">${esc(text)}</p></div>` };
  }

  const VIEWS = { home: viewHome, search: viewSearch, library: viewLibrary, settings: viewSettings, album: viewAlbum, artist: viewArtist, playlist: viewPlaylist, category: viewCategory };

  /* ---------- Routing ---------- */
  const ROOTS = ['home', 'search', 'library'];
  const OVERLAYS = ['nowplaying', 'lyrics', 'queue'];
  const page = $('#page'), scroller = $('#scroller'), view = $('#view'), screenEl = $('#screen');
  const nav = { tab: 'home', stacks: { home: ['home'], search: ['search'], library: ['library'] }, base: null, scroll: new Map(), restore: false, v: null };

  function parseHash(h = location.hash) {
    const s = h.replace(/^#/, '');
    const i = s.indexOf('/');
    const name = i < 0 ? s : s.slice(0, i);
    let arg = i < 0 ? null : s.slice(i + 1);
    try { arg = arg == null ? null : decodeURIComponent(arg); } catch (e) { /* keep raw */ }
    if (!VIEWS[name] && !OVERLAYS.includes(name)) return { name: 'home', arg: null, route: 'home' };
    return { name, arg, route: s };
  }
  const top = st => st[st.length - 1];
  function setHash(route, replace) {
    const h = '#' + route;
    if (location.hash === h) { onRoute(); return; }
    if (replace) location.replace(h); else location.hash = h;
  }
  function go(route) {
    closeActionSheet(true);
    const r = parseHash('#' + route);
    if (ROOTS.includes(r.name)) { nav.tab = r.name; nav.stacks[r.name] = [route]; }
    else if (top(nav.stacks[nav.tab]) !== route) nav.stacks[nav.tab].push(route);
    setHash(route);
  }
  function back() {
    const st = nav.stacks[nav.tab];
    if (st.length > 1) st.pop();
    nav.restore = true; nav.dir = 'back';
    setHash(top(st), true);
  }
  function switchTab(t) {
    if (t === nav.tab) {
      const st = nav.stacks[t];
      if (st.length > 1) { nav.stacks[t] = [st[0]]; nav.restore = true; setHash(st[0], true); }
      else scroller.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    nav.tab = t; nav.restore = true;
    setHash(top(nav.stacks[t]), true);
  }
  function onRoute() {
    if (!started) return;
    const r = parseHash();
    screenEl.scrollTop = 0; screenEl.scrollLeft = 0;
    if (OVERLAYS.includes(r.name)) {
      if (!nav.base) renderBase(top(nav.stacks[nav.tab]));
      showOverlays(r.name);
      return;
    }
    hideOverlays();
    const route = r.route;
    if (ROOTS.includes(r.name)) {
      nav.tab = r.name;
      const st = nav.stacks[r.name];
      if (top(st) !== route) { if (st.length > 1 && st[st.length - 2] === route) { st.pop(); nav.restore = true; } else nav.stacks[r.name] = [route]; }
    } else {
      const st = nav.stacks[nav.tab];
      if (top(st) !== route) { if (st.length > 1 && st[st.length - 2] === route) { st.pop(); nav.restore = true; nav.dir = 'back'; } else st.push(route); }
    }
    if (nav.base === route) { nav.restore = false; updateTabs(); return; }
    renderBase(route);
  }
  function applyWash(album, el = page, v = nav.v) {
    if (!v || v.root || !('washAlbum' in v)) { ['--page-bg', '--w-top', '--w-deep', '--chrome-bg'].forEach(p => el.style.removeProperty(p)); return; }
    const w = tone(album);
    el.style.setProperty('--page-bg', w.top);
    el.style.setProperty('--w-top', w.top);
    el.style.setProperty('--w-deep', w.deep);
    el.style.setProperty('--chrome-bg', w.bar);
  }
  /* The card or tile last tapped before leaving a page. On coming back it eases from its pressed look to rest
     along with the return: with the finger on a swipe back, with the page's spring on the back button. */
  let lastPress = null;
  const PRESS = { card: { scale: .96, dim: .85 }, 'quick-item': { scale: .97 } };
  function pressedIn(root, route) {
    const p = lastPress;
    if (!p || p.route !== route) return null;
    const el = $$(`.${p.cls}[data-href="${CSS.escape(p.href)}"]`, root)[p.i];
    if (!el) return null;
    const c = { el, cls: p.cls };
    el.style.transition = 'none';
    if (c.cls === 'quick-item') {
      el.classList.add('is-press'); c.bgOn = getComputedStyle(el).backgroundColor;
      el.classList.remove('is-press'); c.bgOff = getComputedStyle(el).backgroundColor;
    }
    el.classList.remove('is-press');
    return c;
  }
  /* f: 0 pressed, 1 at rest */
  function pressAt(c, f) {
    const P = PRESS[c.cls];
    c.el.style.transform = `scale(${P.scale + (1 - P.scale) * f})`;
    if (c.cls === 'card') $$('.cover, .mosaic', c.el).forEach(n => { n.style.transition = 'none'; n.style.filter = `brightness(${P.dim + (1 - P.dim) * f})`; });
    else c.el.style.backgroundColor = `color-mix(in srgb, ${c.bgOn} ${Math.round((1 - f) * 100)}%, ${c.bgOff})`;
  }
  function pressClear(c) {
    c.el.style.transition = c.el.style.transform = c.el.style.backgroundColor = '';
    $$('.cover, .mosaic', c.el).forEach(n => { n.style.transition = n.style.filter = ''; });
  }
  function releasePress(route, t) {
    const c = pressedIn(view, route);
    lastPress = null;
    if (!c) return;
    const P = PRESS[c.cls], anims = [c.el.animate([{ transform: `scale(${P.scale})` }, { transform: 'none' }], t)];
    if (c.cls === 'card') $$('.cover, .mosaic', c.el).forEach(n => { n.style.transition = 'none'; anims.push(n.animate([{ filter: `brightness(${P.dim})` }, { filter: 'brightness(1)' }], t)); });
    else anims.push(c.el.animate([{ backgroundColor: c.bgOn }, { backgroundColor: c.bgOff }], t));
    Promise.all(anims.map(a => a.finished)).then(() => pressClear(c), () => pressClear(c));
  }
  function renderBase(route, keepScroll) {
    const returning = nav.restore && !keepScroll;
    if (nav.base) nav.scroll.set(nav.base, scroller.scrollTop);
    const r = parseHash('#' + route);
    const v = (VIEWS[r.name] || viewHome)(r.arg);
    const restoreTo = keepScroll ? scroller.scrollTop : nav.restore ? (nav.scroll.get(route) || 0) : 0;
    const dir = nav.dir; nav.dir = null;
    const forward = !v.root && !nav.restore && !keepScroll && nav.base != null && nav.base !== route;
    const backward = dir === 'back' && !keepScroll && nav.base != null && nav.base !== route;
    const left = nav.base, ghost = forward || backward ? snapshotPage() : null;
    nav.base = route; nav.v = v;
    page.toggleAttribute('data-root', !!v.root);
    applyWash(v.washAlbum);
    const nt = $('#navTitle');
    nt.textContent = v.title || '';
    nt.lang = v.title ? langCode(v.title) : '';
    view.innerHTML = v.html;
    view.className = 'view';
    scroller.scrollTop = restoreTo;
    if (ghost && forward) pushIn(ghost, left);
    else if (ghost) popOut(ghost, route);
    nav.restore = false;
    updateTabs();
    syncCurrent();
    paintPlaying();
    onScroll();
    if (v.mount) v.mount();
    if (returning) releasePress(route, M.timing('snappy', .85));
  }
  function rerender() { if (nav.base) renderBase(nav.base, true); }

  /* ---------- Page transitions: push from the right, back to the right, swipe back from the left edge ---------- */
  const pageGhosts = [];
  function snapshotPage() {
    const el = page.cloneNode(true);
    el.removeAttribute('id'); el.classList.add('ghost');
    el.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
    el.inert = true; el.setAttribute('aria-hidden', 'true');
    return { el, scroll: scroller.scrollTop };
  }
  function placeGhost(g, above) {
    page.parentNode.insertBefore(g.el, above ? page.nextSibling : page);
    const sc = g.el.querySelector('.scroller');
    if (sc) sc.scrollTop = g.scroll;
  }
  function pushIn(g, route) {
    placeGhost(g, false);
    page.classList.add('is-pushed');
    const t = M.timing('snappy');
    page.animate([{ transform: 'translateX(100%)' }, { transform: 'none' }], t);
    g.el.animate([{ transform: 'none', filter: 'brightness(1)' }, { transform: 'translateX(-30%)', filter: 'brightness(.86)' }], t).finished.then(() => {
      page.classList.remove('is-pushed');
      g.el.remove();
      g.route = route;
      pageGhosts.push(g);
      if (pageGhosts.length > 6) pageGhosts.shift();
    }, () => g.el.remove());
  }
  function popOut(g, route) {
    placeGhost(g, true);
    g.el.style.zIndex = 2;
    g.el.style.boxShadow = '-10px 0 30px rgba(0, 0, 0, .22)';
    const t = M.timing('snappy', .85);
    page.animate([{ transform: 'translateX(-30%)', filter: 'brightness(.86)' }, { transform: 'none', filter: 'brightness(1)' }], t);
    g.el.animate([{ transform: 'none' }, { transform: 'translateX(100%)' }], t).finished.then(() => g.el.remove(), () => g.el.remove());
    while (pageGhosts.length && pageGhosts[pageGhosts.length - 1].route === route) pageGhosts.pop();
  }
  /* The previous page drawn afresh, when no copy was kept (after a restart, or more than six pages deep) */
  function drawGhost(route) {
    const r = parseHash('#' + route);
    const v = (VIEWS[r.name] || viewHome)(r.arg);
    const g = snapshotPage();
    g.el.toggleAttribute('data-root', !!v.root);
    ['--chrome-o', '--title-o'].forEach(p => g.el.style.removeProperty(p));
    applyWash(v.washAlbum, g.el, v);
    $('.nav-title', g.el).textContent = v.title || '';
    $('.view', g.el).innerHTML = v.html;
    g.scroll = nav.scroll.get(route) || 0;
    g.route = route; g.v = v;
    return g;
  }
  /* Sideways swipes on the page, both following the finger: back on detail pages (rightward from anywhere;
     the left-edge strip also works over rows that scroll sideways) and between the categories on Home.
     On release the position is projected with the finger's speed: past the commit share of the width the
     swipe completes, otherwise it springs back. Either way the spring starts at the finger's speed. */
  (() => {
    const edge = $('#edge');
    const GS = CFG.gestures;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const OWN = '[data-seek], .shelf-row, input, textarea, select, .grip';
    let s = null, running = null;

    const mode = () => {
      if (!nav.v) return null;
      if (!nav.v.root) return nav.stacks[nav.tab].length >= 2 ? 'back' : null;
      return nav.base === 'home' && CATS.length ? 'pager' : null;
    };
    /* Past the ends the page moves less and less, as iOS rubber-bands */
    const band = (x, w, c) => Math.sign(x) * (1 - 1 / (Math.abs(x) * c / w + 1)) * w;

    /* A touch anywhere while a swipe is still settling lands it at once, before anything else handles the touch */
    document.addEventListener('pointerdown', () => { if (running) running(); }, true);
    page.addEventListener('pointerdown', e => {
      if (s || !started || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const m = mode();
      if (!m) return;
      const fromEdge = m === 'back' && e.target === edge, row = e.target.closest('.chip-row');
      if (!fromEdge && (e.target.closest(OWN) || (row && row.scrollWidth > row.clientWidth + 1))) return;
      s = { m, G: GS[m], id: e.pointerId, x0: e.clientX, y0: e.clientY, fromEdge, on: false, pts: [], x: 0 };
    });
    window.addEventListener('pointermove', e => {
      if (!s || e.pointerId !== s.id) return;
      if (!s.on) {
        const dx = e.clientX - s.x0, dy = e.clientY - s.y0;
        if (Math.hypot(dx, dy) < s.G.startDistance) return;
        const across = Math.abs(dx) >= Math.abs(dy) * s.G.horizontalRatio;
        if (!(s.m === 'back' ? dx > 0 && (s.fromEdge || across) : across) || lpFired) { s = null; return; }
        s.on = true; s.w = screenEl.clientWidth; s.x0 = e.clientX;
        if (s.m === 'back') backBegin(s); else pagerBegin(s);
        try { page.setPointerCapture(e.pointerId); } catch (x) { /* synthetic events */ }
      }
      const now = performance.now();
      s.pts.push([now, e.clientX]);
      while (s.pts.length > 2 && now - s.pts[0][0] > 100) s.pts.shift();
      s.x = e.clientX - s.x0;
      if (s.m === 'back') backPaint(s, s.x); else pagerPaint(s, s.x);
    });
    /* Finger speed in px/s over the last 100 ms; none if the finger rested before lifting */
    const speed = o => {
      const p = o.pts;
      if (p.length < 2 || performance.now() - p[p.length - 1][0] > 60) return 0;
      const a = p[0], b = p[p.length - 1];
      return (b[1] - a[1]) / Math.max(8, b[0] - a[0]) * 1000;
    };
    function end(e, cancelled) {
      if (!s || e.pointerId !== s.id) return;
      const o = s; s = null;
      if (!o.on) return;
      suppressClick = true; setTimeout(() => { suppressClick = false; }, 0);
      if (o.m === 'back') backEnd(o, cancelled ? 0 : speed(o), cancelled); else pagerEnd(o, cancelled ? 0 : speed(o), cancelled);
    }
    window.addEventListener('pointerup', e => end(e, false));
    window.addEventListener('pointercancel', e => end(e, true));

    /* Spring from x to the target, starting at speed v (px/s); it stops on reaching the target */
    function spring(G, x, target, v, paint, done) {
      const side = Math.sign(x - target);
      let t = 0;
      const finish = () => { M.removeJob(job); running = null; done(); };
      const job = dt => {
        for (let left = dt; left > 0; left -= 1 / 240) {
          const h = Math.min(left, 1 / 240);
          v += (-G.springStiffness * (x - target) - G.springDamping * v) * h;
          x += v * h;
        }
        t += dt;
        if (Math.sign(x - target) !== side || Math.abs(x - target) < .5 || t > 1.5) { finish(); return; }
        paint(x);
      };
      if (reduce.matches || !side) { done(); return; }
      running = finish;
      M.addJob(job);
    }

    /* Back: the copy of the previous page underneath becomes the page when it lands */
    function backBegin(o) {
      const st = nav.stacks[nav.tab], prev = st[st.length - 2], kept = pageGhosts[pageGhosts.length - 1];
      o.kept = !!kept && kept.route === prev;
      o.g = o.kept ? kept : drawGhost(prev);
      placeGhost(o.g, false);
      if (!o.kept && o.g.v) paintChrome(o.g.el, $('.scroller', o.g.el), $('.view', o.g.el), o.g.v);
      o.card = pressedIn(o.g.el, prev);
      page.classList.add('is-pushed');
      backPaint(o, 0);
    }
    function backPaint(o, x) {
      x = clamp(x, 0, o.w);
      const f = x / o.w;
      page.style.transform = `translateX(${x}px)`;
      o.g.el.style.transform = `translateX(${-30 + 30 * f}%)`;
      o.g.el.style.filter = `brightness(${.86 + .14 * f})`;
      if (o.card) pressAt(o.card, f);
    }
    function backEnd(o, v, cancelled) {
      const x = clamp(o.x, 0, o.w);
      const commit = !cancelled && x + v * o.G.projectionSeconds >= o.w * o.G.commitShare;
      spring(o.G, x, commit ? o.w : 0, v, p => backPaint(o, p), () => {
        if (commit) {
          const st = nav.stacks[nav.tab];
          st.pop(); nav.restore = true; nav.dir = null;
          lastPress = null;
          renderBase(top(st));
          location.replace('#' + top(st));
          if (o.kept) pageGhosts.pop();
        } else if (o.card) { pressClear(o.card); o.card.el.classList.add('is-press'); }
        page.style.transform = ''; o.g.el.style.transform = ''; o.g.el.style.filter = '';
        page.classList.remove('is-pushed'); o.g.el.remove();
      });
    }

    /* Home: the neighbouring category is drawn beside the current one once the swipe heads its way, level
       with the top of the visible content (just under the category chips when they are pinned) */
    function pagerBegin(o) {
      o.cats = [ALL, ...CATS];
      o.i = Math.max(0, o.cats.indexOf(state.homeCat));
      o.pane = $('.home-pane', view);
      o.sides = {};
      const chips = $('.sticky-chips', view), top0 = scroller.getBoundingClientRect().top;
      const under = chips ? chips.getBoundingClientRect().bottom - top0 : 0;
      o.off = Math.max(0, under - (o.pane.getBoundingClientRect().top - top0));
    }
    function pagerSide(o, d) {
      const j = o.i + d;
      if (j < 0 || j >= o.cats.length) return null;
      if (!o.sides[d]) {
        const el = document.createElement('div');
        el.className = 'home-pane home-side';
        el.style.left = d > 0 ? '100%' : '-100%';
        el.style.top = o.off + 'px';
        el.inert = true; el.setAttribute('aria-hidden', 'true');
        el.innerHTML = homePane(o.cats[j], true);
        o.pane.appendChild(el);
        o.sides[d] = el;
      }
      return o.sides[d];
    }
    function pagerPaint(o, x) {
      const side = x ? pagerSide(o, x < 0 ? 1 : -1) : null;
      o.vis = x && !side ? band(x, o.w, o.G.edgeResistance) : x;
      o.pane.style.transform = `translateX(${o.vis}px)`;
    }
    function pagerEnd(o, v, cancelled) {
      const d = o.x < 0 ? 1 : -1, side = o.x ? pagerSide(o, d) : null;
      const commit = !cancelled && !!side && -d * (o.x + v * o.G.projectionSeconds) >= o.w * o.G.commitShare;
      const from = o.vis || 0, v0 = side || !o.x ? v : v * from / o.x;
      spring(o.G, from, commit ? -d * o.w : 0, v0, p => { o.pane.style.transform = `translateX(${p}px)`; }, () => {
        if (commit) {
          const keep = scroller.scrollTop - o.off;
          state.homeCat = o.cats[o.i + d];
          renderBase(nav.base, true);
          scroller.scrollTop = Math.max(0, keep);
        } else {
          o.pane.style.transform = '';
          Object.values(o.sides).forEach(el => el.remove());
        }
      });
    }
  })();

  /* Cards and tiles show the press a moment after the finger lands, so a swipe across them does not flicker */
  (() => {
    const SEL = '.card, .quick-item';
    let el = null, timer = 0, xy = null;
    const clear = () => { clearTimeout(timer); if (el) el.classList.remove('is-press'); el = null; xy = null; };
    document.addEventListener('pointerdown', e => {
      clear();
      const c = e.target.closest(SEL);
      if (!c || e.target.closest('button')) return;
      el = c; xy = [e.clientX, e.clientY];
      timer = setTimeout(() => { if (el) el.classList.add('is-press'); }, CFG.gestures.pressDelayMs);
    });
    document.addEventListener('pointermove', e => { if (xy && Math.hypot(e.clientX - xy[0], e.clientY - xy[1]) > 8) clear(); });
    document.addEventListener('pointercancel', clear);
    document.addEventListener('pointerup', () => {
      if (!el) return;
      const c = el;
      clearTimeout(timer); el = null; xy = null;
      c.classList.add('is-press');
      setTimeout(() => c.classList.remove('is-press'), CFG.gestures.pressDelayMs);
      const cls = c.classList.contains('card') ? 'card' : 'quick-item', href = c.dataset.href;
      if (href) lastPress = { route: nav.base, cls, href, i: $$(`.${cls}[data-href="${CSS.escape(href)}"]`, view).indexOf(c) };
    });
  })();
  function updateTabs() {
    $$('.tab').forEach(b => { const on = b.dataset.tab === nav.tab; b.classList.toggle('is-active', on); b.setAttribute('aria-current', on ? 'page' : 'false'); });
  }
  /* Detail pages: the bar behind the status bar and back button fills in as the header scrolls away */
  function paintChrome(pg, sc, vw, v) {
    if (!v || v.root) return;
    const st = sc.scrollTop;
    const hero = $('.hero', vw), title = $('.hero-title, .artist-name, .set-title-large', vw);
    const end = hero ? Math.max(80, hero.offsetHeight - 120) : 60;
    pg.style.setProperty('--chrome-o', clamp(st / end, 0, 1).toFixed(3));
    const tt = title ? title.offsetTop + title.offsetHeight - 44 : 200;
    pg.style.setProperty('--title-o', clamp((st - tt) / 36, 0, 1).toFixed(3));
  }
  function onScroll() { paintChrome(page, scroller, view, nav.v); }
  scroller.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('hashchange', onRoute);

  /* ---------- Sheets: now playing, lyrics, queue ---------- */
  const sheets = { now: $('#npSheet'), queue: $('#qSheet') };
  const under = $('#under');
  function openSheet(el, on) {
    el.classList.toggle('is-open', on);
    el.setAttribute('aria-hidden', String(!on));
    el.inert = !on;
    el.style.transform = '';
  }
  /* Now Playing opens from the mini player: the cover flies from the bar to its place while the page behind recedes */
  let flyFromMini = false, washOff = 0;
  function openNow() {
    const el = sheets.now, art = $('#nowArt'), big = $('img.cover', art), small = $('img.cover', miniArt);
    clearTimeout(washOff);
    screenEl.classList.add('is-np');
    mini.classList.add('is-gone');
    nowWash.show(true);
    if (flyFromMini && big && small && !mini.hidden) {
      const lift = el.getBoundingClientRect().top - screenEl.getBoundingClientRect().top;
      const to = M.rectIn(big, screenEl); to.y -= lift;
      art.classList.add('is-hidden');
      M.fly(big.src, M.rectIn(small, screenEl), to, [4, 10], screenEl).then(() => art.classList.remove('is-hidden'));
    }
    flyFromMini = false;
    openSheet(el, true);
  }
  function closeNowSheet() {
    const el = sheets.now, art = $('#nowArt'), thumb = $('#nowThumb');
    const src = $('img.cover', lyOpen() ? thumb : art), small = $('img.cover', miniArt);
    setLyrics(false, false);
    screenEl.classList.remove('is-np');
    under.style.transform = ''; under.style.filter = '';
    mini.classList.remove('is-gone');
    if (src && small && !mini.hidden) {
      const from = M.rectIn(src, screenEl);
      miniArt.classList.add('is-hidden'); art.classList.add('is-hidden');
      M.fly(src.src, from, M.rectIn(small, screenEl), [10, 4], screenEl, M.timing('snappy', .9)).then(() => { miniArt.classList.remove('is-hidden'); art.classList.remove('is-hidden'); });
    }
    washOff = setTimeout(() => nowWash.show(false), 600);
    openSheet(el, false);
  }
  function showOverlays(name) {
    if (!cur()) { startForRoute(name); }
    const wasOpen = sheets.now.classList.contains('is-open');
    renderNow(false);
    if (!wasOpen) openNow();
    const wantLy = name === 'lyrics', wantQ = name === 'queue';
    setLyrics(wantLy, wasOpen);
    if (wantQ && !sheets.queue.classList.contains('is-open')) { renderQueue(); openSheet(sheets.queue, true); $('#qScroll').scrollTop = 0; }
    else if (!wantQ) openSheet(sheets.queue, false);
    closeActionSheet(true);
  }
  function hideOverlays() {
    openSheet(sheets.queue, false);
    if (sheets.now.classList.contains('is-open')) closeNowSheet();
  }
  addEventListener('resize', () => { if (lyOpen()) layoutLyrics(); });
  const closeNow = () => setHash(nav.base || top(nav.stacks[nav.tab]), true);
  const closeSub = () => setHash('nowplaying', true);

  /* Swipe down to close */
  let suppressClick = false;
  function dragToClose(el, handleSel, onClose, onMove) {
    let s = null;
    el.addEventListener('pointerdown', e => {
      if (handleSel && !e.target.closest(handleSel)) return;
      if (e.target.closest('[data-seek], .grip, input, .ly-flow, .ly-scroll')) return;
      s = { y0: e.clientY, t0: performance.now(), dy: 0, id: e.pointerId };
    });
    window.addEventListener('pointermove', e => {
      if (!s || e.pointerId !== s.id) return;
      s.dy = Math.max(0, e.clientY - s.y0);
      if (s.dy > 6) { el.classList.add('is-drag'); el.style.transform = `translateY(${s.dy}px)`; if (onMove) onMove(s.dy); }
    });
    const end = e => {
      if (!s || e.pointerId !== s.id) return;
      const { dy, t0 } = s; s = null;
      const v = dy / Math.max(1, performance.now() - t0);
      const close = dy > 140 || (dy > 40 && v > .6);
      el.classList.remove('is-drag');
      if (!close) el.style.transform = '';
      if (onMove) onMove(null, close);
      if (dy > 6) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
      if (close) onClose();
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }
  /* While Now Playing is dragged down, the page behind comes forward with it */
  let underFrom = null;
  dragToClose(sheets.now, null, closeNow, (dy, closing) => {
    if (dy == null) { underFrom = null; under.style.transition = ''; if (!closing) { under.style.transform = ''; under.style.filter = ''; } return; }
    if (!underFrom) { const m = new DOMMatrix(getComputedStyle(under).transform); underFrom = { y: m.m42, s: m.a }; under.style.transition = 'none'; }
    const f = Math.min(1, dy / screenEl.clientHeight);
    under.style.transform = `translateY(${underFrom.y * (1 - f)}px) scale(${underFrom.s + (1 - underFrom.s) * f})`;
    under.style.filter = `brightness(${.66 + .34 * f})`;
  });
  dragToClose(sheets.queue, '.sheet-top', closeSub);

  /* Seek bars: the position is sent to the engine when the finger lifts */
  let seekAtEnd = false;
  function moveSeek(e) {
    const bar = seekDrag, r = bar.getBoundingClientRect();
    const raw = (e.clientX - r.left) / r.width, over = raw < 0 ? -raw : raw > 1 ? raw - 1 : 0, track = $('.seek-track', bar);
    seekValue = clamp(raw, 0, 1);
    track.style.setProperty('--origin', raw < 0 ? '100%' : '0%');
    track.style.transform = over ? `scaleX(${1 + Math.min(over, .3) * .12})` : '';
    const atEnd = raw <= 0 || raw >= 1;
    if (atEnd && !seekAtEnd) M.haptic('rigid');
    seekAtEnd = atEnd;
    bar.style.setProperty('--v', seekValue);
    paintProgress();
  }
  document.addEventListener('pointerdown', e => {
    const bar = e.target.closest('[data-seek]');
    if (!bar || !cur()) return;
    e.preventDefault(); e.stopPropagation();
    seekDrag = bar; bar.classList.add('is-drag');
    try { bar.setPointerCapture(e.pointerId); } catch (x) { /* synthetic events */ }
    moveSeek(e);
  }, true);
  document.addEventListener('pointermove', e => { if (seekDrag) moveSeek(e); });
  const endSeek = () => {
    if (!seekDrag) return;
    seekDrag.classList.remove('is-drag');
    $('.seek-track', seekDrag).style.transform = '';
    seekDrag = null; seekAtEnd = false;
    const t = cur();
    if (t) seekTo(seekValue * t.duration);
    ly.userAt = 0;
    if (lyOpen()) paintLyrics(true);
  };
  document.addEventListener('pointerup', endSeek);
  document.addEventListener('pointercancel', endSeek);

  /* ---------- Action sheet, dialog, toast ---------- */
  const backdrop = $('#backdrop'), sheetEl = $('#actionSheet'), dialog = $('#dialog'), toastEl = $('#toast');
  let sheetActions = [];
  function openActionSheet({ head = '', title = '', body = '', items = [], foot = '' }) {
    sheetActions = items.map(it => it.run);
    sheetEl.innerHTML = `<div class="as-grab" aria-hidden="true"></div>${head}${title ? `<div class="as-title">${title}</div>` : ''}<div class="as-body">${body}`
      + items.map((it, i) => `<button class="as-item${it.danger ? ' is-danger' : ''}${it.cls ? ' ' + it.cls : ''}" data-act="as" data-i="${i}">${it.art || icon(it.icon)}${it.html || `<span>${tr(it.label)}</span>`}${it.checked ? icon('check', 'as-check') : ''}</button>`).join('')
      + foot + '</div>';
    backdrop.hidden = false; sheetEl.hidden = false;
    void sheetEl.offsetWidth;
    backdrop.classList.add('is-on'); sheetEl.classList.add('is-on');
  }
  function closeActionSheet(instant) {
    if (sheetEl.hidden) return;
    sheetEl.classList.remove('is-on'); backdrop.classList.remove('is-on');
    if (sheetEl.dataset.kind === 'devices') placePicker(false);
    sheetEl.dataset.kind = '';
    const done = () => { if (!sheetEl.classList.contains('is-on')) { sheetEl.hidden = true; if (dialog.hidden) backdrop.hidden = true; } };
    if (instant) done(); else setTimeout(done, 300);
  }
  dragToClose(sheetEl, '.as-grab, .as-head, .as-title', () => closeActionSheet());
  backdrop.addEventListener('click', () => { closeActionSheet(); closeDialog(); });

  const sheetHead = (art, title, sub) => `<div class="as-head">${art}<div class="row-text"><div class="as-head-title ell"${lang(title)}>${esc(title)}</div><div class="as-head-sub ell"${lang(sub)}>${esc(sub)}</div></div></div>`;

  let dialogOk = null;
  /* `fields` gives several inputs (the first one is required); `field` one */
  function openDialog({ title, text = '', field = null, fields = null, ok, okLabel, onOk }) {
    dialogOk = onOk;
    const list = fields || (field ? [field] : []);
    const input = (f, i) => `<label class="field"><input${i ? '' : ' id="dialogInput"'} class="dialog-input" type="${f.type || 'text'}"${f.inputmode ? ` inputmode="${f.inputmode}"` : ''} placeholder="${f.placeholder}" value="${esc(f.value || '')}" maxlength="${f.max || 60}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="${f.placeholder}"></label>`;
    dialog.innerHTML = `<p class="dialog-title">${title}</p>${text ? `<p class="dialog-text">${text}</p>` : ''}`
      + list.map(input).join('') + (list.length ? '<p class="form-error dialog-error" hidden></p>' : '')
      + `<div class="dialog-actions"><button data-act="dialog-cancel">${tr('playlist.cancel')}</button><button data-act="dialog-ok"${list.length && !list[0].value ? ' disabled' : ''}>${okLabel || ok}</button></div>`;
    closeActionSheet(true);
    backdrop.hidden = false; dialog.hidden = false;
    void dialog.offsetWidth;
    backdrop.classList.add('is-on'); dialog.classList.add('is-on');
    const first = $('#dialogInput');
    if (first) {
      const okBtn = $('[data-act="dialog-ok"]', dialog);
      first.addEventListener('input', () => { okBtn.disabled = !first.value.trim(); });
      for (const el of dialog.querySelectorAll('.dialog-input')) el.addEventListener('keydown', e => { if (e.key === 'Enter' && !composing(e) && first.value.trim()) okBtn.click(); });
      setTimeout(() => first.focus(), 60);
    }
  }
  function closeDialog() {
    if (dialog.hidden) return;
    dialog.classList.remove('is-on'); backdrop.classList.remove('is-on');
    setTimeout(() => { dialog.hidden = true; if (sheetEl.hidden) backdrop.hidden = true; }, 200);
  }

  let toastTimer = 0;
  function toast(text) {
    toastEl.textContent = text;
    toastEl.classList.toggle('is-high', OVERLAYS.includes(parseHash().name));
    toastEl.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2400);
  }

  /* ---------- Output devices: this phone, or Bluetooth and AirPlay through the system picker ---------- */
  let route = { name: '', kind: 'phone' };
  const ROUTE_ICON = { phone: 'phone', wired: 'headphones', bluetooth: 'headphones', airplay: 'airplay', car: 'speaker', other: 'speaker' };
  const ROUTE_KIND = { wired: 'device.wired-headphones', bluetooth: 'device.bluetooth-device', airplay: 'device.airplay-device', car: 'device.car-audio', other: 'device.external-device' };   /* translated where shown */
  const routeKind = kind => tr(ROUTE_KIND[kind] || 'device.external-device');
  async function refreshRoute() {
    try {
      const r = await B.invoke('audio_route');
      if (!r) return;
      const changed = r.kind !== route.kind || r.name !== route.name;
      route = r;
      if (changed) paintRoute();
    } catch (e) { /* not available outside the phone */ }
  }
  function paintRoute() {
    const ext = route.kind !== 'phone';
    $$('[data-act="devices"]').forEach(b => {
      b.classList.toggle('is-ext', ext);
      b.setAttribute('aria-label', ext ? tr('device.connect-to-a-device-playing-on', { name: route.name }) : tr('device.connect-to-a-device'));
    });
    const line = $('#nowRoute');
    line.hidden = !ext;
    if (ext) line.innerHTML = `${icon(ROUTE_ICON[route.kind] || 'speaker')}<span class="ell"${lang(route.name)}>${tr('device.playing-on-name', { name: esc(route.name) })}</span>`;
    if (sheetEl.dataset.kind === 'devices' && !sheetEl.hidden) openDevices();
  }
  function openDevices() {
    const t = cur(), ext = route.kind !== 'phone';
    const name = ext ? route.name : tr('device.this-iphone');
    const sub = t ? `${ext ? routeKind(route.kind) : tr('playback.now-playing')} · ${t.title}` : (ext ? routeKind(route.kind) : tr('device.current-device'));
    const body = `<div class="dev-current">${icon(ext ? ROUTE_ICON[route.kind] || 'speaker' : 'phone')}<div class="row-text"><div class="dev-name ell"${lang(name)}>${esc(name)}</div><div class="dev-sub ell"${lang(sub)}>${esc(sub)}</div></div></div>`;
    openActionSheet({
      title: tr('device.connect-to-a-device'), body,
      items: [{ icon: 'airplay', label: 'device.bluetooth-and-airplay', cls: 'dev-picker', run: () => { B.invoke('show_route_picker').catch(() => {}); setTimeout(refreshRoute, 1200); } }]
    });
    sheetEl.dataset.kind = 'devices';
    setTimeout(() => { if (sheetEl.dataset.kind === 'devices') placePicker(true); }, 340);
  }
  /* The system's own device button is laid (nearly invisible) over the Bluetooth and AirPlay item, so a tap
     opens the system sheet directly; tapping the page's button instead asks the app to trigger it. */
  function placePicker(show) {
    const btn = show && sheetEl.querySelector('.dev-picker');
    const r = btn ? btn.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
    B.invoke('place_route_picker', { x: r.left, y: r.top, w: r.width, h: r.height, show: !!btn }).catch(() => {});
  }

  /* ---------- Menus ---------- */
  const tracksOf = key => { const c = getCtx(key); return c ? c.tracks : []; };
  function addNext(list) {
    if (!list.length) return;
    if (!cur()) { B.player('setQueue', { tracks: list.map(toWire), index: 0, play: true }); return; }
    B.player('enqueue', { tracks: list.map(toWire), next: true });
  }
  function addEnd(list) {
    if (!list.length) return;
    if (!cur()) { B.player('setQueue', { tracks: list.map(toWire), index: 0, play: true }); return; }
    B.player('enqueue', { tracks: list.map(toWire), next: false });
  }

  function openTrackMenu(t, key, idx) {
    const an = t.artist || t.album.albumArtist;
    const ar = artistOf(an) || artistOf(t.album.albumArtist);
    const inPl = key && key.startsWith('playlist:') ? PL(key.slice(9)) : null;
    const onAlbum = nav.base === 'album/' + t.album.id && !OVERLAYS.includes(parseHash().name);
    const items = [
      { icon: 'play-next', label: 'queue.play-next', run: () => { addNext([t]); toast(tr('queue.this-track-will-play-next')); } },
      { icon: 'queue', label: 'queue.add-to-queue', run: () => { addEnd([t]); toast(tr('queue.added-to-the-queue')); } },
      { icon: 'playlist-add', label: 'playlist.add-to-playlist', run: () => openPlaylistPicker([t]) }
    ];
    if (inPl) items.push({ icon: 'minus-circle', label: 'playlist.remove-from-this-playlist', run: () => removeFromPlaylist(inPl, t, idx) });
    if (!onAlbum && ALB.has(t.album.id)) items.push({ icon: 'album', label: 'menu.go-to-album', run: () => go('album/' + t.album.id) });
    if (ar) items.push({ icon: 'user', label: 'menu.go-to-artist', run: () => go('artist/' + encodeURIComponent(ar.id)) });
    openActionSheet({ head: sheetHead(cover(t.album, '', 120), t.title, `${an} · ${t.album.title}`), items });
  }
  function openMenu(key) {
    const i = key.indexOf(':'), type = key.slice(0, i), id = key.slice(i + 1);
    if (type === 'album') {
      const a = ALB.get(id);
      if (!a) return;
      const ar = artistOf(a.albumArtist), list = a.tracks;
      const items = [
        { icon: 'play', label: 'playback.play', run: () => playCtx(key, null, { shuffle: false }) },
        { icon: 'shuffle', label: 'playback.shuffle', run: () => playCtx(key, null, { shuffle: true }) },
        { icon: 'play-next', label: 'queue.play-next', run: () => { addNext(list); toast(tr('queue.n-tracks-from-this-album-will', { n: list.length })); } },
        { icon: 'queue', label: 'queue.add-to-queue', run: () => { addEnd(list); toast(tr('queue.added-n-tracks-to-the-queue', { n: list.length })); } },
        { icon: 'playlist-add', label: 'playlist.add-to-playlist', run: () => openPlaylistPicker(list) }
      ];
      if (ar && nav.base !== 'artist/' + encodeURIComponent(ar.id)) items.push({ icon: 'user', label: 'menu.go-to-artist', run: () => go('artist/' + encodeURIComponent(ar.id)) });
      if (nav.base !== 'album/' + id) items.splice(5, 0, { icon: 'album', label: 'menu.go-to-album', run: () => go('album/' + id) });
      openActionSheet({ head: sheetHead(cover(a, '', 120), a.title, `${tr('library.album')} · ${a.albumArtist}`), items });
    } else if (type === 'playlist') {
      const p = PL(id);
      if (!p) return;
      const items = [
        { icon: 'play', label: 'playback.play', run: () => playCtx(key, null, { shuffle: false }) },
        { icon: 'queue', label: 'queue.add-to-queue', run: () => { addEnd(p.tracks); toast(tr('queue.added-n-tracks-to-the-queue', { n: p.tracks.length })); } },
        { icon: 'x', label: 'playlist.delete-playlist', danger: true, run: () => confirmDeletePlaylist(p) }
      ];
      if (!p.tracks.length) items.splice(0, 2);
      openActionSheet({ head: sheetHead(mosaic(p), p.title, `${tr('library.playlist')} · ${tr('count.n-tracks-short', { n: p.tracks.length })}`), items });
    } else if (type === 'artist') {
      const ar = ART.get(id);
      if (!ar) return;
      openActionSheet({
        head: sheetHead(cover(ar.albumObjs[0], 'round', 120), ar.name, `${tr('library.artist')} · ${tr('count.n-albums', { n: ar.albumObjs.length })}`),
        items: [
          { icon: 'play', label: 'playback.play', run: () => playCtx(key, null, { shuffle: false }) },
          { icon: 'shuffle', label: 'playback.shuffle', run: () => playCtx(key, null, { shuffle: true }) },
          ...(nav.base !== 'artist/' + encodeURIComponent(id) ? [{ icon: 'user', label: 'menu.go-to-artist', run: () => go('artist/' + encodeURIComponent(id)) }] : [])
        ]
      });
    }
  }

  /* Playlists live on the server; after each change the playlist is read back from it */
  async function refreshPlaylist(id) {
    const p = await L.loadPlaylist(id, TRK);
    const i = playlists.findIndex(x => x.id === id);
    if (i >= 0) playlists[i] = p; else playlists.unshift(p);
    refreshIfShowing('playlist/' + id);
    if (nav.base === 'library') rerender();
    return p;
  }
  function openPlaylistPicker(list) {
    const items = [{ art: `<div class="cover cover-new">${icon('plus')}</div>`, html: `<span>${tr('playlist.new-playlist')}</span>`, run: () => createPlaylistDialog(list) }];
    for (const p of playlists) {
      items.push({ art: mosaic(p), html: `<span class="row-text"><span class="row-title ell">${esc(p.title)}</span><span class="row-sub">${tr('count.n-tracks-short', { n: p.tracks.length })}</span></span>`, run: () => addToPlaylist(p, list) });
    }
    openActionSheet({ title: list.length === 1 ? tr('playlist.add-to-playlist') : tr('playlist.add-n-tracks-to-playlist', { n: list.length }), items });
  }
  async function addToPlaylist(p, list) {
    const ids = new Set(p.tracks.map(t => t.id));
    const add = list.filter(t => !ids.has(t.id));
    if (!add.length) { toast(list.length === 1 ? tr('playlist.this-track-is-already-in-name', { name: p.title }) : tr('playlist.n-tracks-are-already-in-name', { n: list.length, name: p.title })); return; }
    try {
      await B.api('updatePlaylist', { playlistId: p.id, songIdToAdd: add.map(t => t.id) });
      await refreshPlaylist(p.id);
      toast(add.length === 1 ? tr('playlist.added-to-name', { name: p.title }) : tr('playlist.added-n-tracks-to-name', { n: add.length, name: p.title }));
    } catch (e) { toast(String(e.message || e)); }
  }
  async function removeFromPlaylist(p, t, idx) {
    const index = p.tracks[idx] === t ? idx : p.tracks.indexOf(t);
    if (index < 0) return;
    try {
      const removed = await L.removeFromPlaylist(p.id, p.tracks, index);
      await refreshPlaylist(p.id);
      if (removed) toast(tr('playlist.removed-from-name', { name: p.title }));
    } catch (e) { toast(String(e.message || e)); }
  }
  function refreshIfShowing(route) { if (nav.base === route) rerender(); }
  function createPlaylistDialog(list) {
    openDialog({
      title: tr('playlist.new-playlist'), text: list && list.length ? (list.length === 1 ? tr('playlist.the-selected-track-will-be-added') : tr('playlist.the-n-selected-tracks-will-be', { n: list.length })) : '',
      field: { placeholder: tr('playlist.playlist-name'), value: '' }, ok: tr('playlist.create'),
      onOk: async () => {
        const name = $('#dialogInput').value.trim();
        if (!name) return;
        closeDialog();
        try {
          const body = await B.api('createPlaylist', { name, songId: (list || []).map(t => t.id) });
          let id = body.playlist && body.playlist.id;
          if (!id) {
            const all = await B.api('getPlaylists');
            const found = ((all.playlists && all.playlists.playlist) || []).filter(x => x.name === name).pop();
            id = found && found.id;
          }
          if (!id) { toast(tr('playlist.created-playlist-name', { name })); return; }
          await refreshPlaylist(id);
          if (list && list.length) toast(tr('playlist.created-playlist-name-with-n-tracks', { name, n: list.length }));
          else { toast(tr('playlist.created-playlist-name', { name })); go('playlist/' + id); }
        } catch (e) { toast(String(e.message || e)); }
      }
    });
  }
  function confirmDeletePlaylist(p) {
    openDialog({
      title: tr('playlist.delete-playlist-name', { name: esc(p.title) }), text: tr('playlist.the-playlist-will-be-deleted-tracks'), ok: tr('playlist.delete'),
      onOk: async () => {
        closeDialog();
        try {
          await B.api('deletePlaylist', { id: p.id });
          const i = playlists.indexOf(p);
          if (i >= 0) playlists.splice(i, 1);
          toast(tr('playlist.deleted-playlist-name', { name: p.title }));
          if (nav.base === 'playlist/' + p.id) back(); else if (nav.base === 'library') rerender();
        } catch (e) { toast(String(e.message || e)); }
      }
    });
  }
  function openSortSheet() {
    openActionSheet({
      title: tr('sidebar.sort-by'),
      items: Object.entries(SORTS).map(([k, l]) => ({ icon: k === 'recent' ? 'clock' : k === 'name' ? 'sort' : 'user', label: l, checked: state.libSort === k, run: () => { state.libSort = k; rerender(); } }))
    });
  }
  /* Server addresses: saved when at least one of them answers */
  function editServers() {
    const s = B.current || {}, list = s.servers || [s.server];
    openDialog({
      title: tr('settings.edit-server-addresses'), ok: tr('playlist.save'),
      fields: [
        { placeholder: tr('settings.server-address'), value: list[0] || '', type: 'url', inputmode: 'url', max: 200 },
        { placeholder: tr('settings.alternate-address-optional'), value: list[1] || '', type: 'url', inputmode: 'url', max: 200 }
      ],
      onOk: async () => {
        const okBtn = $('[data-act="dialog-ok"]', dialog), err = $('.dialog-error', dialog), label = okBtn.textContent;
        const values = [...dialog.querySelectorAll('.dialog-input')].map(el => el.value.trim());
        err.hidden = true; okBtn.disabled = true; okBtn.textContent = tr('connect.connecting');
        try {
          const r = await B.setServers(values);
          closeDialog();
          rerender();
          if (r.unreachable.length) toast(tr('settings.saved-address-unreachable', { address: r.unreachable.join(', ') }));
        } catch (ex) {
          err.textContent = String(ex && ex.message || ex); err.hidden = false;
          okBtn.disabled = false; okBtn.textContent = label;
        }
      }
    });
  }
  /* The address in use changed (another network): the settings page shows it */
  document.addEventListener('zeus:session', () => { if (parseHash().name === 'settings') rerender(); });

  function confirmLogout() {
    openDialog({
      title: tr('settings.disconnect-question'), text: tr('settings.you-will-need-to-enter-the'), ok: tr('settings.disconnect'),
      onOk: async () => {
        closeDialog(); B.player('pause');
        try { await B.logout(); } catch (e) { toast(String(e && e.message || e)); return; }
        location.replace('#home'); location.reload();
      }
    });
  }

  /* Language changes render every surface again in the new language */
  I18N.onChange(() => {
    closeActionSheet(true);
    closeDialog();
    if (!started) return;
    repaintTheme();
    paintRoute();
  });

  /* Theme changes repaint everything that carries a colour wash */
  function repaintTheme() {
    lastTrackId = null;
    onTrackChange();
    rerender();
  }

  /* ---------- Actions ---------- */
  /* Skip buttons nudge in their direction */
  function kick(el, dir) {
    if (!el || !el.classList.contains('ctl')) return;
    el.classList.remove('is-kick-r', 'is-kick-l'); void el.offsetWidth; el.classList.add('is-kick-' + dir);
  }
  const ACT = {
    back,
    'home-cat': el => { state.homeCat = el.dataset.cat; renderBase(nav.base); scroller.scrollTop = 0; },
    'toggle-play': () => togglePlay(),
    next: el => { kick(el, 'r'); advance(); },
    prev: el => { kick(el, 'l'); previous(); },
    shuffle: () => toggleShuffle(),
    repeat: () => cycleRepeat(),
    devices: () => { refreshRoute(); openDevices(); },
    'open-now': () => { if (cur()) { flyFromMini = true; setHash('nowplaying'); } },
    'close-now': closeNow,
    'open-lyrics': el => { if (el.disabled) return; if (lyOpen()) closeSub(); else setHash('lyrics'); },
    'lyrics-retry': () => { const t = cur(); if (t) { requestLyrics(t, true); renderLyrics(); } },
    'open-queue': () => setHash('queue'),
    'close-queue': closeSub,
    'now-artist': () => { const t = cur(); if (!t) return; const ar = artistOf(t.artist) || artistOf(t.album.albumArtist); if (ar) go('artist/' + encodeURIComponent(ar.id)); },
    'now-add': () => cur() && openPlaylistPicker([cur()]),
    'now-menu': () => cur() && openTrackMenu(cur(), P.ctx),
    'play-track': el => {
      const key = el.dataset.key, idx = +el.dataset.idx;
      const t = tracksOf(key)[idx];
      if (el.closest('#searchBody')) rememberSearch();
      if (cur() && t && cur().id === t.id && P.ctx === key) { togglePlay(); return; }
      playCtx(key, idx);
    },
    'track-menu': el => { const t = TRK.get(el.dataset.track); if (t) openTrackMenu(t, el.dataset.key, +el.dataset.idx); },
    menu: el => openMenu(el.dataset.menu),
    'play-ctx': el => {
      const key = el.dataset.key, shuf = el.dataset.shuffle === '1';
      if (!shuf && P.ctx === key && cur()) { togglePlay(); return; }
      playCtx(key, null, { shuffle: shuf });
    },
    'add-to-playlist': el => openPlaylistPicker(tracksOf(el.dataset.key)),
    'search-clear': () => { setSearch('', true); const i = $('#searchInput'); if (i) i.focus(); },
    'search-type': el => { state.searchType = el.dataset.type; $('#searchBody').innerHTML = searchBody(state.searchQ); scroller.scrollTop = 0; },
    'recent-q': el => setSearch(el.dataset.q, true),
    'recent-remove': el => { state.recentSearches = state.recentSearches.filter(x => x !== el.dataset.q); store.set('msearches', state.recentSearches); setSearch(state.searchQ, false); },
    'recent-clear': () => { state.recentSearches = []; store.set('msearches', []); setSearch(state.searchQ, false); },
    'lib-chip': el => { state.libFilter = el.dataset.f; rerender(); },
    'lib-sort': () => openSortSheet(),
    'new-playlist': () => createPlaylistDialog(null),
    'q-jump': el => B.player('jump', { index: +el.dataset.q }),
    'q-remove': el => B.player('remove', { index: +el.dataset.q }),
    'ly-seek': el => { const l = ly.lines[+el.dataset.i]; if (l && l.time != null) { ly.userAt = 0; seekTo(l.time + .01); if (lyFlow) lyFlow.update(l.time + .01, true); } },
    'set-theme': el => { settings.theme = el.dataset.v; saveSettings(); resolveTheme(); repaintTheme(); },
    'set-background': el => { settings.background = el.dataset.v; saveSettings(); resolveTheme(); repaintTheme(); },
    'set-lang': el => I18N.setPref(el.dataset.v),
    'toggle-lyrics-online': () => { settings.lyricsOnline = !settings.lyricsOnline; saveSettings(); LYR.clear(); rerender(); const t = cur(); if (t && !isInstrumental(t)) requestLyrics(t); },
    'reload-library': () => loadAndStart(),
    'edit-servers': () => editServers(),
    logout: () => confirmLogout(),
    as: el => { const run = sheetActions[+el.dataset.i]; closeActionSheet(); if (run) setTimeout(run, 10); },
    'dialog-cancel': () => closeDialog(),
    'dialog-ok': () => { if (dialogOk) dialogOk(); }
  };

  document.addEventListener('click', e => {
    if (suppressClick || lpFired) { lpFired = false; e.preventDefault(); e.stopPropagation(); return; }
    if (e.target.closest('#gate')) return;
    const actEl = e.target.closest('[data-act]');
    const hrefEl = e.target.closest('[data-href]');
    const tabEl = e.target.closest('[data-tab]');
    if (actEl && (!hrefEl || hrefEl.contains(actEl))) {
      const f = ACT[actEl.dataset.act];
      if (f) { e.preventDefault(); f(actEl, e); }
      return;
    }
    if (tabEl) { switchTab(tabEl.dataset.tab); return; }
    if (hrefEl) {
      if (hrefEl.closest('#searchBody')) rememberSearch();
      go(hrefEl.dataset.href);
    }
  });
  document.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="link"], [role="button"]:not(button)')) { e.preventDefault(); e.target.click(); }
  });

  /* Long press on albums, artists and playlists opens their menu */
  let lpTimer = 0, lpXY = null, lpFired = false;
  document.addEventListener('pointerdown', e => {
    const el = e.target.closest('[data-menu]');
    if (!el || e.target.closest('button')) return;
    lpXY = [e.clientX, e.clientY];
    clearTimeout(lpTimer);
    lpTimer = setTimeout(() => { lpFired = true; M.haptic('medium'); openMenu(el.dataset.menu); }, 500);
  });
  document.addEventListener('pointermove', e => { if (lpXY && Math.hypot(e.clientX - lpXY[0], e.clientY - lpXY[1]) > 8) { clearTimeout(lpTimer); lpXY = null; } });
  document.addEventListener('pointerup', () => { clearTimeout(lpTimer); lpXY = null; setTimeout(() => { lpFired = false; }, 50); });
  document.addEventListener('contextmenu', e => { const el = e.target.closest('[data-menu]'); if (el) e.preventDefault(); });

  /* ---------- Clock: the position moves between the engine's progress reports ---------- */
  setInterval(() => {
    const t = cur();
    if (P.playing && t && !seekDrag) {
      P.pos = Math.min(t.duration, P.basePos + (performance.now() - P.posAt) / 1000);
      paintProgress();
    }
  }, 250);

  /* ---------- Start ---------- */
  let started = false;
  /* Opening #nowplaying, #lyrics or #queue directly starts the most recent album (used by automated checks) */
  function startForRoute() {
    const a = ALB.get(recent[0]) || albums[0];
    if (a) playCtx('album:' + a.id, 0);
  }
  function start(lib) {
    setLibrary(lib);
    if (!started) {
      started = true;
      B.listen('player:state', applyState);
      B.listen('player:progress', p => { if (p.index === (P.idx < 0 ? null : P.idx)) { setPos(p.position); paintProgress(); } });
      B.listen('player:error', msg => toast(String(msg)));
      B.snapshot().then(s => {
        applyState(s);
        const first = parseHash();
        /* #nowplaying/play starts playback (used by automated checks) */
        if (first.route === 'nowplaying/play' && !P.playing) togglePlay();
        if (ROOTS.includes(first.name)) { nav.tab = first.name; nav.stacks[first.name] = [first.route]; }
        else if (!OVERLAYS.includes(first.name)) nav.stacks.home.push(first.route);
        onRoute();
      });
      refreshRoute();
      setInterval(() => { if (!document.hidden) refreshRoute(); }, 2000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshRoute(); });
    } else {
      nav.base = null;
      onRoute();
    }
    B.invoke('set_dock', { enabled: false }).catch(() => {});
  }

  /* ---------- Connection screen, then the library ---------- */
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
      f.password.blur();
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
    if (act.dataset.act === 'gate-retry') loadAndStart();
    else if (act.dataset.act === 'gate-login') showLogin(B.current);
  });

  resolveTheme();
  gateShow('gateLoading');
  $('#gateLoadingText').textContent = tr('connect.connecting');
  B.session().then(s => (s ? loadAndStart() : showLogin())).catch(() => showLogin());
})();
