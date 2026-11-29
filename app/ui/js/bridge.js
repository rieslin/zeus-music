/* ZEUS MUSiC · bridge to the native side (Tauri): connection, player engine, lyrics, windows.
   Shared by the main window and the mini player. */
(() => {
  'use strict';
  const T = window.__TAURI__;
  const tr = window.Zeus.i18n.t;
  const invoke = (cmd, args) => T.core.invoke(cmd, args);
  const win = () => T.window.getCurrentWindow();

  let session = null;

  /* Another address of the server is in use: later requests and images that failed use it */
  function adopt(next) {
    const before = session;
    session = next;
    if (!before || !next || before.server === next.server) return;
    const rebase = url => {
      for (const s of next.servers) if (s !== next.server && url.startsWith(s + '/')) return next.server + url.slice(s.length);
      return url;
    };
    for (const img of document.images) { const to = rebase(img.src); if (to !== img.src) img.src = to; }
    document.dispatchEvent(new CustomEvent('zeus:session', { detail: next }));
  }
  T.event.listen('session:changed', e => adopt(e.payload));

  /* A request failed at `failed`: the native side checks the addresses again (failures at the same moment share one check) */
  let rechecking = null;
  function recheck(failed) {
    if (!rechecking) rechecking = invoke('recheck_server', { failed: failed || null }).then(s => { if (s) adopt(s); return session; }).finally(() => { rechecking = null; });
    return rechecking;
  }
  document.addEventListener('error', e => {
    const img = e.target;
    if (!session || !(img instanceof HTMLImageElement) || !img.src.startsWith(session.server + '/')) return;
    const failed = session.server;
    recheck(failed).then(s => { if (s && s.server !== failed && img.src.startsWith(failed + '/')) img.src = s.server + img.src.slice(failed.length); });
  }, true);
  /* Back to the app (another network may be in use now) */
  document.addEventListener('visibilitychange', () => { if (!document.hidden && session) recheck(); });

  const bridge = {
    invoke,
    listen: (event, fn) => T.event.listen(event, e => fn(e.payload)),

    /* Connection */
    async session() { session = await invoke('get_session'); return session; },
    async login(servers, user, password) { session = await invoke('login', { servers, user, password }); return session; },
    async setServers(servers) { const r = await invoke('set_servers', { servers }); adopt(r.session); return r; },
    async logout() { await invoke('logout'); session = null; },
    get current() { return session; },

    /* Server URLs. The auth query carries a salted token, never the password. */
    restUrl(method, params) {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(params || {})) {
        if (Array.isArray(v)) v.forEach(x => p.append(k, x)); else if (v != null) p.set(k, v);
      }
      p.set('f', 'json');
      return `${session.server}/rest/${method}?${session.auth}&${p}`;
    },
    coverUrl(id, size) {
      if (!session || !id) return '';
      return `${session.server}/rest/getCoverArt?${session.auth}&id=${encodeURIComponent(id)}&size=${size || 300}`;
    },
    async api(method, params) {
      let res;
      try { res = await fetch(bridge.restUrl(method, params)); }
      catch (e) {
        const failed = session && session.server;
        const now = await recheck(failed).catch(() => null);
        if (!now || now.server === failed) throw new Error(tr('connect.unable-to-connect-to-the-music'));
        try { res = await fetch(bridge.restUrl(method, params)); }
        catch (e2) { throw new Error(tr('connect.unable-to-connect-to-the-music')); }
      }
      if (!res.ok) throw new Error(tr('connect.the-server-returned-an-error-http', { code: res.status }));
      const body = (await res.json())['subsonic-response'];
      if (!body || body.status !== 'ok') throw new Error((body && body.error && body.error.message) || tr('connect.the-server-returned-an-unknown-error'));
      return body;
    },

    /* Player engine */
    player: (type, data) => invoke('player', { cmd: Object.assign({ type }, data || {}) }),
    snapshot: () => invoke('player_snapshot'),

    /* Lyrics */
    lyrics: query => invoke('lyrics', { query }),

    /* Windows */
    openMini: (onTop, layout) => invoke('open_mini', { onTop: !!onTop, layout: layout === 'square' ? 'square' : 'bar' }),
    closeMini: () => invoke('close_mini'),
    minimize: () => win().minimize(),
    toggleMaximize: () => win().toggleMaximize(),
    isMaximized: () => win().isMaximized(),
    close: () => win().close(),
    setAlwaysOnTop: on => win().setAlwaysOnTop(!!on),
    onResized: fn => win().onResized(fn)
  };

  window.Zeus = window.Zeus || {};
  window.Zeus.bridge = bridge;

})();
