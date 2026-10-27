/* ZEUS MUSiC · taskbar player strip (Windows) and menu bar panel (macOS): mirrors the engine state
   like the mini player does. */
(() => {
  'use strict';
  const B = window.Zeus.bridge;
  const I18N = window.Zeus.i18n, tr = I18N.t;
  const $ = s => document.querySelector(s);
  const root = document.documentElement;
  const S = { queue: [], idx: -1, playing: false, pos: 0, basePos: 0, posAt: 0, cover: '' };
  const cur = () => S.queue[S.idx] || null;
  const KANA = /[぀-ヿㇰ-ㇿｦ-ﾟ]/;
  const HANT = /[靜親節劉媽優們個這來時說國會對學發後點過開關為與從長門愛樂歡聽臺灣衛蘭彥勝夢憶戀風雲裡麼誰傳讓]/;
  const langOf = s => (KANA.test(s) ? 'ja' : HANT.test(s) ? 'zh-Hant' : '');

  function render() {
    const t = cur();
    $('#dTitle').textContent = t ? t.title : '';
    $('#dArtist').textContent = t ? t.artist : '';
    $('#dTitle').lang = t ? langOf(t.title) : '';
    $('#dArtist').lang = t ? langOf(t.artist) : '';
    $('.d-open').title = t ? `${t.title} · ${t.artist}\n${tr('打开 ZEUS MUSiC')}` : tr('打开 ZEUS MUSiC');
    const art = t && t.coverArt ? t.coverArt : '';
    if (art !== S.cover) {
      S.cover = art;
      $('#dCover').innerHTML = art ? `<img src="${B.coverUrl(art, 120)}" alt="" draggable="false">` : '';
    }
    tick();
  }
  function setPos(v) { S.basePos = S.pos = v || 0; S.posAt = performance.now(); }
  function tick() {
    const t = cur();
    $('#dFill').style.width = t && t.duration ? `${Math.min(100, S.pos / t.duration * 100)}%` : '0';
  }
  function applyState(s) {
    const before = cur();
    if (s.queue) S.queue = s.queue;
    S.idx = s.index == null ? -1 : s.index;
    S.playing = !!s.playing;
    setPos(s.position);
    root.classList.toggle('is-playing', S.playing);
    const b = $('#dPlay');
    b.title = S.playing ? tr('暂停') : tr('播放');
    b.setAttribute('aria-label', b.title);
    if (cur() !== before || !before) render(); else tick();
  }
  setInterval(() => {
    const t = cur();
    if (!S.playing || !t) return;
    S.pos = Math.min(t.duration, S.basePos + (performance.now() - S.posAt) / 1000);
    tick();
  }, 500);

  document.addEventListener('click', e => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    if (act === 'open') B.invoke('show_main');
    else B.player(act);
  });
  document.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('wheel', e => e.preventDefault(), { passive: false });

  I18N.onChange(() => {
    render();
    $('#dPlay').title = S.playing ? tr('暂停') : tr('播放');
    $('#dPlay').setAttribute('aria-label', $('#dPlay').title);
  });
  B.invoke('dock_theme').then(light => { root.dataset.taskbar = light ? 'light' : 'dark'; });
  B.listen('dock:theme', light => { root.dataset.taskbar = light ? 'light' : 'dark'; });
  B.session().then(() => {
    B.listen('player:state', applyState);
    B.listen('player:progress', p => { if (p.index === (S.idx < 0 ? null : S.idx)) { setPos(p.position); tick(); } });
    B.snapshot().then(applyState);
  });
})();
