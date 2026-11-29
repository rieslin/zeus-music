/* ZEUS MUSiC · library loader: albums, songs, playlists and recent albums from the server, as
   { albums, artists, playlists, recent }. Categories need the server to report real file paths. */
(() => {
  'use strict';
  const B = () => window.Zeus.bridge;
  const tr = (s, v) => window.Zeus.i18n.t(s, v);
  const C = window.Zeus.config.library, words = window.Zeus.text.words;
  const PAGE = C.pageSize;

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
  const DISC_DIR = new RegExp(C.discFolder, 'i');
  function albumDir(path) {
    const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
    parts.pop();
    while (parts.length && DISC_DIR.test(parts[parts.length - 1])) parts.pop();
    return parts;
  }

  /* Categories: in a library stored as <category>/<artist>/<album>, the first folder below the
     library root (the folder all albums share) names the category. Libraries laid out otherwise
     have no categories: too few or too many category folders, or too many albums outside them. */
  function assignCategories(albums) {
    const K = C.categories;
    const dirs = albums.map(a => a.dir).filter(d => d.length);
    if (!dirs.length) return;
    let root = dirs[0].length;
    for (const d of dirs) { let i = 0; while (i < root && i < d.length && d[i] === dirs[0][i]) i++; root = i; }
    for (const a of albums) { const rel = a.dir.slice(root); a.category = rel.length >= K.minDepth ? rel[0] : ''; }
    const named = albums.filter(a => a.category);
    const count = new Set(named.map(a => a.category)).size;
    if (count < K.minCount || count > K.maxCount || named.length < albums.length * K.minShare) for (const a of albums) a.category = '';
  }

  /* Category folders with a configured name in the interface language show that name; others as named */
  const categoryLabel = c => {
    const names = C.categories.names[window.Zeus.i18n.lang] || {};
    return Object.prototype.hasOwnProperty.call(names, c) ? names[c] : c;
  };

  /* Categories in display order: most albums first */
  function categories(albums) {
    const n = new Map();
    for (const a of albums) if (a.category) n.set(a.category, (n.get(a.category) || 0) + 1);
    return [...n.keys()].sort((x, y) => n.get(y) - n.get(x) || x.localeCompare(y));
  }

  /* Genre and category words for classical music and soundtracks */
  const CLASSICAL = words(C.classical);
  const SOUNDTRACK = words(C.soundtrack);
  const kindOf = a => (CLASSICAL.test(a.genre) || CLASSICAL.test(a.category) ? 'classical'
    : SOUNDTRACK.test(a.genre) || SOUNDTRACK.test(a.category) ? 'soundtrack' : '');

  /* Instrumental by rule (the pages let a lyrics lookup that has answered take precedence):
     classical albums, instrumental versions, full scores and albums named as instrumental music */
  const INST = C.instrumental;
  const INST_TRACK = words(INST.trackTitle), INST_ALBUM = words(INST.albumTitle), SCORE = words(INST.scoreTitle);
  const instrumentalTitle = title => INST_TRACK.test(title);
  function instrumentalByRule(t) {
    const a = t.album;
    if (a.kind === 'classical' || INST_TRACK.test(t.title)) return true;
    if (a.kind === 'soundtrack' && (SCORE.test(a.title) || a.tracks.length >= INST.scoreMinTracks)) return true;
    return INST_ALBUM.test(a.title);
  }

  /* Compilation artist names ("Various Artists") */
  const isVarious = name => C.variousArtists.includes(name);
  const collator = new Intl.Collator(C.sortLocale);

  /* Recently played albums: newest first, as many as the configuration keeps */
  const pushRecent = (list, id) => [id, ...list.filter(x => x !== id)].slice(0, C.recentAlbums);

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
    step(tr('connect.reading-albums'));
    const rawAlbums = await pages('getAlbumList2', off => ({ type: 'alphabeticalByName', size: PAGE, offset: off }), b => b.albumList2 && b.albumList2.album);
    step(tr('connect.reading-tracks'));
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
    const artists = [...byArtist.values()].sort((x, y) => collator.compare(x.name, y.name));

    step(tr('connect.reading-playlists'));
    const plBody = await B().api('getPlaylists');
    const plList = (plBody.playlists && plBody.playlists.playlist) || [];
    const playlists = await Promise.all(plList.map(async p => {
      const body = await B().api('getPlaylist', { id: p.id });
      return playlistFrom(p, body.playlist && body.playlist.entry, TRK);
    }));

    const recentBody = await B().api('getAlbumList2', { type: 'recent', size: C.recentAlbums });
    const recent = ((recentBody.albumList2 && recentBody.albumList2.album) || []).map(a => a.id);

    return { albums, artists, playlists, recent, hasCategories: albums.some(a => a.category) };
  }

  async function loadPlaylist(id, TRK) {
    const body = await B().api('getPlaylist', { id });
    return playlistFrom(body.playlist, body.playlist && body.playlist.entry, TRK);
  }

  /* Remove one entry of a playlist. The server removes by position, and the playlist there can differ
     from `shown` (its tracks as listed here): changed from another device, or holding tracks that are
     not in the loaded library. The playlist is read again and the entry located in it by track and
     occurrence. Resolves to false when the track is no longer in the playlist. */
  async function removeFromPlaylist(id, shown, index) {
    const want = shown[index] && shown[index].id;
    if (!want) return false;
    const nth = shown.slice(0, index).filter(t => t.id === want).length;
    const body = await B().api('getPlaylist', { id });
    const at = ((body.playlist && body.playlist.entry) || []).map((e, i) => (e.id === want ? i : -1)).filter(i => i >= 0);
    if (!at.length) return false;
    await B().api('updatePlaylist', { playlistId: id, songIndexToRemove: at[Math.min(nth, at.length - 1)] });
    return true;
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
  window.Zeus.library = {
    load, loadPlaylist, removeFromPlaylist, cachedColors, computeColors, categories, categoryLabel,
    instrumentalByRule, instrumentalTitle, isVarious, pushRecent, collator
  };
})();
