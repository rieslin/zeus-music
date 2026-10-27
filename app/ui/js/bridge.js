/* ZEUS MUSiC · bridge to the native side (Tauri): connection, player engine, lyrics, windows.
   Shared by the main window and the mini player. */
(() => {
  'use strict';
  const T = window.__TAURI__;
  const tr = window.Zeus.i18n.t;
  const invoke = (cmd, args) => T.core.invoke(cmd, args);
  const win = () => T.window.getCurrentWindow();

  let session = null;

  const bridge = {
    invoke,
    /* Program version, from the application configuration */
    version: '',
    listen: (event, fn) => T.event.listen(event, e => fn(e.payload)),

    /* Connection */
    async session() { session = await invoke('get_session'); return session; },
    async login(server, user, password) { session = await invoke('login', { server, user, password }); return session; },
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
      catch (e) { throw new Error(tr('无法连接到音乐服务器，请检查网络。')); }
      if (!res.ok) throw new Error(tr('服务器返回错误（HTTP {code}）。', { code: res.status }));
      const body = (await res.json())['subsonic-response'];
      if (!body || body.status !== 'ok') throw new Error((body && body.error && body.error.message) || tr('服务器返回未知错误。'));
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

  T.app.getVersion().then(v => { bridge.version = v; }).catch(() => {});

  window.Zeus = window.Zeus || {};
  window.Zeus.bridge = bridge;

})();
