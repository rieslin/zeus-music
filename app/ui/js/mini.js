/* ZEUS MUSiC · mini player window. Mirrors the native engine like the main window does. */
(() => {
  'use strict';
  const B = window.Zeus.bridge, L = window.Zeus.library;
  const I18N = window.Zeus.i18n, tr = I18N.t;
  const $ = s => document.querySelector(s);
  const root = document.documentElement;
  const S = { queue: [], idx: -1, playing: false, pos: 0, basePos: 0, posAt: 0, cover: '' };
  const cur = () => S.queue[S.idx] || null;

  const KEY = 'zeus:settings';
  const DEFAULTS = window.Zeus.config.interface.defaults;
  const readSettings = () => { let s = {}; try { s = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { /* defaults */ } return Object.assign({ miniOnTop: DEFAULTS.miniOnTop }, s); };
  const writeSettings = s => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* storage unavailable */ } };

  const langOf = window.Zeus.text.langOf;
  const pad2 = n => String(n).padStart(2, '0');
  const fmt = sec => { sec = Math.max(0, Math.floor(sec || 0)); return `${Math.floor(sec / 60)}:${pad2(sec % 60)}`; };

  /* Wash colour from the cover, matching the album pages */
  function washHex(hex, light) {
    const n = parseInt(String(hex || '#3f3f3f').slice(1), 16);
    let r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    let h = 0, s = 0, l = (mx + mn) / 2;
    if (mx !== mn) { const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn); h = (mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60; }
    const chroma = s * (1 - Math.abs(2 * l - 1));
    if (chroma < .07) s = .04;
    if (light) return `hsl(${h.toFixed(0)} ${(Math.min(s, .42) * 100).toFixed(0)}% 86%)`;
    return `hsl(${h.toFixed(0)} ${(Math.min(s, .58) * 100).toFixed(0)}% ${(Math.min(Math.max(l, .14), .26) * 100).toFixed(0)}%)`;
  }
  async function applyWash(t) {
    const light = root.dataset.theme === 'light';
    let c = t && t.coverArt ? L.cachedColors(t.coverArt) : null;
    if (!c && t && t.coverArt) c = await L.computeColors(t.coverArt);
    if (cur() !== t) return;
    root.style.setProperty('--mw', c ? washHex(c[1] || c[0], light) : window.ZeusPaint.palette(window.ZeusPaint.chosen(), light ? 'light' : 'dark').raised2);
  }

  function renderTrack() {
    const t = cur();
    $('#mTitle').textContent = t ? t.title : tr('playback.not-playing');
    $('#mArtist').textContent = t ? t.artist : '';
    $('#mTitle').lang = t ? langOf(t.title) : '';
    $('#mArtist').lang = t ? langOf(t.artist) : '';
    $('#mTitle').title = t ? t.title : '';
    const art = t && t.coverArt ? t.coverArt : '';
    if (art !== S.cover) {
      S.cover = art;
      $('#mCover').innerHTML = art ? `<img src="${B.coverUrl(art, 600)}" alt="" draggable="false">` : '';
    }
    document.title = t ? `${t.title} · ${t.artist}` : tr('product.zeus-music-mini-player');
    applyWash(t);
    tick();
  }
  function setPos(v) { S.basePos = S.pos = v || 0; S.posAt = performance.now(); }
  function tick() {
    const t = cur();
    const d = t ? t.duration : 0;
    const pct = d ? `${Math.min(100, S.pos / d * 100)}%` : '0';
    $('#mFill').style.width = pct;
    $('#mLine').style.width = pct;
    $('#mCur').textContent = fmt(S.pos);
    $('#mDur').textContent = fmt(d);
  }

  /* Layout: flat bar or square, fixed sizes set by the native side */
  function syncLayoutButton() {
    const square = root.dataset.layout === 'square';
    const b = $('#mLayout');
    b.title = square ? tr('mini.switch-to-bar') : tr('mini.switch-to-square');
    b.setAttribute('aria-label', b.title);
    b.querySelector('use').setAttribute('href', square ? '#i-layout-bar' : '#i-layout-square');
  }
  function setLayout(layout) {
    root.dataset.layout = layout;
    const s = readSettings();
    s.miniLayout = layout;
    writeSettings(s);
    syncLayoutButton();
    B.invoke('set_mini_layout', { layout });
  }
  function applyState(s) {
    const before = cur();
    if (s.queue) S.queue = s.queue;
    S.idx = s.index == null ? -1 : s.index;
    S.playing = !!s.playing;
    setPos(s.position);
    root.classList.toggle('is-playing', S.playing);
    $('#mini').classList.toggle('is-idle', !S.playing);
    const b = $('#mPlay');
    b.title = S.playing ? tr('playback.pause') : tr('playback.play');
    b.setAttribute('aria-label', b.title);
    if (cur() !== before || !before) renderTrack(); else tick();
  }

  setInterval(() => {
    const t = cur();
    if (!S.playing || !t) return;
    S.pos = Math.min(t.duration, S.basePos + (performance.now() - S.posAt) / 1000);
    tick();
  }, 250);

  function syncPin(on) {
    const p = $('#mPin');
    p.setAttribute('aria-pressed', String(on));
    p.title = on ? tr('mini.stop-keeping-on-top') : tr('mini.keep-on-top');
    p.setAttribute('aria-label', p.title);
  }

  document.addEventListener('click', e => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    if (act === 'prev' || act === 'next' || act === 'toggle') B.player(act);
    else if (act === 'expand' || act === 'close') B.closeMini();
    else if (act === 'layout') setLayout(root.dataset.layout === 'square' ? 'bar' : 'square');
    else if (act === 'minimize') B.minimize();
    else if (act === 'pin') {
      const s = readSettings();
      s.miniOnTop = !s.miniOnTop;
      writeSettings(s);
      B.setAlwaysOnTop(s.miniOnTop);
      syncPin(s.miniOnTop);
    }
  });
  $('#mProgress').addEventListener('pointerdown', e => {
    const t = cur();
    if (!t) return;
    const r = e.currentTarget.getBoundingClientRect();
    const sec = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * t.duration;
    setPos(sec); tick();
    B.player('seek', { position: sec });
  });
  document.addEventListener('keydown', e => {
    if (e.code === 'Space') { e.preventDefault(); B.player('toggle'); }
    else if (e.ctrlKey && e.key === 'ArrowRight') B.player('next');
    else if (e.ctrlKey && e.key === 'ArrowLeft') B.player('prev');
  });
  document.addEventListener('contextmenu', e => e.preventDefault());

  syncPin(!!readSettings().miniOnTop);
  syncLayoutButton();
  I18N.onChange(() => {
    syncPin(!!readSettings().miniOnTop);
    syncLayoutButton();
    renderTrack();
    $('#mPlay').title = S.playing ? tr('playback.pause') : tr('playback.play');
    $('#mPlay').setAttribute('aria-label', $('#mPlay').title);
  });
  B.session().then(() => {
    B.listen('player:state', applyState);
    B.listen('player:progress', p => { if (p.index === (S.idx < 0 ? null : S.idx)) { setPos(p.position); tick(); } });
    B.snapshot().then(applyState);
  });
})();
