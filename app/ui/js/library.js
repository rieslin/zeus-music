/* ZEUS MUSiC · library loader. Reads albums, songs, playlists and recent albums from the
   server (Subsonic / OpenSubsonic) and builds the model the interface works with:
   { albums, artists, playlists, recent }. Categories come from the library's folder layout,
   which needs the server to report real file paths. */
(() => {
  'use strict';
  const B = () => window.Zeus.bridge;
  const tr = (s, v) => window.Zeus.i18n.t(s, v);
  const PAGE = 500;

  async function pages(method, params, pick) {
    const out = [];
    for (let off = 0; ; off += PAGE) {
      const body = await B().api(method, Object.assign({}, params(off)));
      const list = pick(body) || [];
      out.push(...list);
      if (list.length < PAGE) break;
    }
    return out;
  }

  /* The folders of an album, from one of its file paths; disc folders (CD1, Disc 2) are part of the album */
  const DISC_DIR = /^(cd|disc|disk|disco|dvd)[\s._-]*\d+$/i;
  function albumDir(path) {
    const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
    parts.pop();
    while (parts.length && DISC_DIR.test(parts[parts.length - 1])) parts.pop();
    return parts;
  }

  /* Categories: in a library stored as <category>/<artist>/<album>, the first folder below the
     library root (the folder all albums share) names the category. Libraries laid out otherwise
     have no categories: fewer than two, more than twenty, or most albums outside such a folder. */
  function assignCategories(albums) {
    const dirs = albums.map(a => a.dir).filter(d => d.length);
    if (!dirs.length) return;
    let root = dirs[0].length;
    for (const d of dirs) { let i = 0; while (i < root && i < d.length && d[i] === dirs[0][i]) i++; root = i; }
    for (const a of albums) { const rel = a.dir.slice(root); a.category = rel.length >= 3 ? rel[0] : ''; }
    const named = albums.filter(a => a.category);
    const count = new Set(named.map(a => a.category)).size;
    if (count < 2 || count > 20 || named.length < albums.length * .8) for (const a of albums) a.category = '';
  }

  /* Category folders named after a common genre show in the interface language; others as named */
  const CATEGORY_NAMES = ['原声', '古典', '流行', '摇滚', '爵士', '民谣', '电子', '说唱', '轻音乐', '新世纪', '世界音乐', '乡村', '蓝调', '金属', '儿童', '有声书'];
  const categoryLabel = c => (CATEGORY_NAMES.includes(c) ? tr(c) : c);

  /* Categories in display order: most albums first */
  function categories(albums) {
    const n = new Map();
    for (const a of albums) if (a.category) n.set(a.category, (n.get(a.category) || 0) + 1);
    return [...n.keys()].sort((x, y) => n.get(y) - n.get(x) || x.localeCompare(y));
  }

  /* Genre and category words, in the languages the interface knows, for classical music and soundtracks */
  const CLASSICAL = /classical|klassik|classique|cl[aá]sica|古典|クラシック/i;
  const SOUNDTRACK = /soundtrack|\bost\b|\bscore\b|game music|原声|配乐|サウンドトラック|サントラ/i;
  const kindOf = a => (CLASSICAL.test(a.genre) || CLASSICAL.test(a.category) ? 'classical'
    : SOUNDTRACK.test(a.genre) || SOUNDTRACK.test(a.category) ? 'soundtrack' : '');

  function trackFrom(s) {
    return {
      id: s.id,
      disc: s.discNumber || 1,
      no: s.track || 0,
      title: s.title || '',
      artist: s.displayArtist || s.artist || '',
      composer: s.displayComposer || '',
      duration: s.duration || 0,
      format: (s.suffix || '').toLowerCase(),
      path: s.path || '',
      albumId: s.albumId,
      playCount: s.playCount || 0
    };
  }

  function playlistFrom(p, entries, TRK) {
    return {
      id: p.id,
      title: p.name || '',
      desc: p.comment || '',
      owner: p.owner || '',
      tracks: (entries || []).map(e => TRK.get(e.id)).filter(Boolean)
    };
  }

  async function load(onStep) {
    const step = t => { if (onStep) onStep(t); };
    step(tr('正在读取专辑'));
    const rawAlbums = await pages('getAlbumList2', off => ({ type: 'alphabeticalByName', size: PAGE, offset: off }), b => b.albumList2 && b.albumList2.album);
    step(tr('正在读取曲目'));
    const songs = await pages('search3', off => ({ query: '', songCount: PAGE, songOffset: off, albumCount: 0, artistCount: 0 }), b => b.searchResult3 && b.searchResult3.song);

    const ALB = new Map();
    for (const a of rawAlbums) {
      ALB.set(a.id, {
        id: a.id,
        title: a.name || '',
        albumArtist: a.displayArtist || a.artist || '',
        artistId: a.artistId || ('name:' + (a.artist || '')),
        year: a.year || 0,
        cover: a.coverArt || '',
        color: '', accent: '',
        genre: a.genre || (a.genres || []).map(g => g.name).join(', '),
        category: '',
        dir: [],
        tracks: []
      });
    }
    const TRK = new Map();
    for (const s of songs) {
      const a = ALB.get(s.albumId);
      if (!a) continue;
      const t = trackFrom(s);
      a.tracks.push(t);
      TRK.set(t.id, t);
      if (!a.dir.length) a.dir = albumDir(s.path);
    }
    const albums = [];
    for (const a of ALB.values()) {
      if (!a.tracks.length) continue;
      a.tracks.sort((x, y) => x.disc - y.disc || x.no - y.no);
      a.discs = Math.max(...a.tracks.map(t => t.disc));
      a.duration = a.tracks.reduce((n, t) => n + t.duration, 0);
      albums.push(a);
    }
    assignCategories(albums);
    for (const a of albums) a.kind = kindOf(a);

    const byArtist = new Map();
    for (const a of albums) {
      let ar = byArtist.get(a.artistId);
      if (!ar) byArtist.set(a.artistId, ar = { id: a.artistId, name: a.albumArtist, albums: [] });
      ar.albums.push(a.id);
    }
    const artists = [...byArtist.values()].sort((x, y) => x.name.localeCompare(y.name, 'zh-Hans-CN'));

    step(tr('正在读取歌单'));
    const plBody = await B().api('getPlaylists');
    const plList = (plBody.playlists && plBody.playlists.playlist) || [];
    const playlists = await Promise.all(plList.map(async p => {
      const body = await B().api('getPlaylist', { id: p.id });
      return playlistFrom(p, body.playlist && body.playlist.entry, TRK);
    }));

    const recentBody = await B().api('getAlbumList2', { type: 'recent', size: 40 });
    const recent = ((recentBody.albumList2 && recentBody.albumList2.album) || []).map(a => a.id);

    return { albums, artists, playlists, recent, hasCategories: albums.some(a => a.category) };
  }

  async function loadPlaylist(id, TRK) {
    const body = await B().api('getPlaylist', { id });
    return playlistFrom(body.playlist, body.playlist && body.playlist.entry, TRK);
  }

  /* Cover colours: dominant and most characterful colour of each cover, computed once from a
     small rendition of the image and cached on this computer. */
  const COLOR_KEY = 'zeus:colors';
  let colorCache = {};
  try { colorCache = JSON.parse(localStorage.getItem(COLOR_KEY)) || {}; } catch (e) { colorCache = {}; }
  let saveTimer = 0;
  function saveColors() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { try { localStorage.setItem(COLOR_KEY, JSON.stringify(colorCache)); } catch (e) { /* storage full */ } }, 800);
  }
  function cachedColors(coverId) { return colorCache[coverId] || null; }

  function measure(img) {
    const n = 32, c = document.createElement('canvas');
    c.width = n; c.height = n;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, n, n);
    const d = g.getImageData(0, 0, n, n).data;
    const bins = new Map();
    for (let i = 0; i < d.length; i += 4) {
      const key = (d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | (d[i + 2] >> 4);
      let b = bins.get(key);
      if (!b) bins.set(key, b = { n: 0, r: 0, g: 0, b: 0 });
      b.n++; b.r += d[i]; b.g += d[i + 1]; b.b += d[i + 2];
    }
    const hex = (r, g, b) => '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
    let dom = null, best = null, bestScore = -1;
    for (const b of bins.values()) {
      const r = b.r / b.n, g = b.g / b.n, bl = b.b / b.n;
      const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl), v = mx / 255, s = mx ? (mx - mn) / mx : 0;
      if (!dom || b.n > dom.n) dom = { n: b.n, c: hex(r, g, bl) };
      const score = b.n * (.25 + s) * (v >= .18 && v <= .95 ? 1 : .3);
      if (score > bestScore) { bestScore = score; best = hex(r, g, bl); }
    }
    return [dom ? dom.c : '#3f3f3f', best || '#3f3f3f'];
  }

  function computeColors(coverId) {
    return new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try { const v = measure(img); colorCache[coverId] = v; saveColors(); resolve(v); }
        catch (e) { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = B().coverUrl(coverId, 64);
    });
  }

  window.Zeus = window.Zeus || {};
  window.Zeus.library = { load, loadPlaylist, cachedColors, computeColors, categories, categoryLabel };
})();
