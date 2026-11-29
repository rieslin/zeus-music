/* ZEUS MUSiC · motion shared by the desktop and phone pages: spring curves, the flowing colour
   background behind Now Playing and lyrics, the lyrics flow, cover flights and haptics. */
(() => {
  'use strict';
  const root = document.documentElement;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------- Springs as CSS linear() curves ---------- */
  const LINEAR = CSS.supports('transition-timing-function', 'linear(0, 1)');
  function spring(stiffness, damping) {
    const w0 = Math.sqrt(stiffness), z = damping / (2 * w0);
    const x = t => {
      if (z < 1) { const wd = w0 * Math.sqrt(1 - z * z); return 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + (z * w0 / wd) * Math.sin(wd * t)); }
      return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
    };
    let end = 0;
    for (let t = 0; t < 4; t += 1 / 120) if (Math.abs(1 - x(t)) > .0025) end = t;
    end += 1 / 60;
    const pts = [];
    for (let i = 0; i <= 50; i++) pts.push(i === 50 ? 1 : +x(end * i / 50).toFixed(4));
    return { easing: LINEAR ? `linear(${pts.join(', ')})` : 'cubic-bezier(.2, .9, .25, 1.05)', ms: Math.round(end * 1000) };
  }
  /* bouncy: covers and buttons; snappy: sheets and pages; soft: lyrics */
  const SP = { bouncy: spring(260, 21), snappy: spring(340, 34), soft: spring(130, 19) };
  for (const [k, v] of Object.entries(SP)) {
    root.style.setProperty(`--sp-${k}`, v.easing);
    root.style.setProperty(`--sp-${k}-ms`, v.ms + 'ms');
  }
  const timing = (name, scale = 1) => ({ duration: reduce.matches ? 1 : Math.round(SP[name].ms * scale), easing: SP[name].easing });

  /* ---------- One frame loop for everything that moves continuously ---------- */
  const jobs = new Set();
  let last = 0, running = false;
  function loop(now) {
    const dt = Math.min(.1, (now - (last || now)) / 1000);
    last = now;
    for (const f of jobs) f(dt, now);
    if (jobs.size) requestAnimationFrame(loop); else { running = false; last = 0; }
  }
  function addJob(f) { jobs.add(f); if (!running) { running = true; requestAnimationFrame(loop); } }
  const removeJob = f => jobs.delete(f);

  /* ---------- Cover palettes: four colours with distinct hues or lightness, measured once per cover ---------- */
  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    let h = 0, s = 0;
    if (mx !== mn) { const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; }
    return [h, s, l];
  }
  function hslToRgb(h, s, l) {
    const f = n => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
    return [f(0), f(8), f(4)];
  }
  function measure(img) {
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, 32, 32);
    const d = g.getImageData(0, 0, 32, 32).data, bins = new Map();
    for (let i = 0; i < d.length; i += 4) {
      const key = (d[i] >> 5) * 64 + (d[i + 1] >> 5) * 8 + (d[i + 2] >> 5);
      let b = bins.get(key); if (!b) bins.set(key, b = { n: 0, r: 0, g: 0, b: 0 });
      b.n++; b.r += d[i]; b.g += d[i + 1]; b.b += d[i + 2];
    }
    const list = [...bins.values()].filter(b => b.n > 2).map(b => { const [h, s, l] = rgbToHsl([b.r / b.n, b.g / b.n, b.b / b.n]); return { n: b.n, h, s, l }; })
      .sort((x, y) => y.n * (.4 + y.s) - x.n * (.4 + x.s));
    const pick = [];
    for (const b of list) {
      if (pick.length >= 4) break;
      if (pick.every(p => Math.min(Math.abs(p.h - b.h), 1 - Math.abs(p.h - b.h)) > .05 || Math.abs(p.l - b.l) > .22)) pick.push(b);
    }
    if (!pick.length) return null;
    while (pick.length < 4) pick.push(pick[pick.length % 2] || pick[0]);
    return pick;
  }
  const palettes = new Map();
  function palette(coverId) {
    if (!coverId) return Promise.resolve(null);
    if (palettes.has(coverId)) return palettes.get(coverId);
    const p = new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => { try { resolve(measure(img)); } catch (e) { resolve(null); } };
      img.onerror = () => resolve(null);
      img.src = window.Zeus.bridge.coverUrl(coverId, 64);
    }).then(v => { if (!v) palettes.delete(coverId); return v; });
    palettes.set(coverId, p);
    return p;
  }
  /* Dark theme: colours deep enough for white text; light theme: pale tints under dark text */
  function tones(pick, light) {
    const cols = pick.map(b => light
      ? hslToRgb(b.h, Math.min(.7, b.s * .75), clamp(b.l * .3 + .64, .7, .88))
      : hslToRgb(b.h, Math.min(1, b.s * 1.15 + .05), clamp(b.l, .2, .44)));
    const b0 = pick[0];
    const base = light ? hslToRgb(b0.h, Math.min(.35, b0.s * .5), .9) : hslToRgb(b0.h, Math.min(.6, b0.s), clamp(b0.l * .5, .1, .2));
    return { cols, base };
  }

  /* ---------- Flowing colour background: soft blobs of the cover's colours drifting slowly; slower while paused ---------- */
  let GRAIN = '';
  function grain() {
    if (GRAIN) return GRAIN;
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d'), im = g.createImageData(128, 128);
    for (let i = 0; i < im.data.length; i += 4) { const v = Math.random() * 255; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
    g.putImageData(im, 0, 0);
    return (GRAIN = c.toDataURL());
  }
  class Wash {
    constructor(host) {
      this.host = host;
      host.classList.add('flow-wash');
      host.innerHTML = `<canvas width="40" height="40"></canvas><div class="fw-grain" style="background-image:url(${grain()})"></div><div class="fw-shade"></div>`;
      this.ctx = host.firstChild.getContext('2d');
      this.blobs = [0, 1, 2, 3, 4].map(i => ({ sx: .05 + i * .013, sy: .041 + i * .017, px: i * 1.7, py: i * 2.3, r: .62 + (i % 3) * .1, c: i % 4 }));
      this.time = Math.random() * 100; this.speed = 1; this.playing = false; this.on = false; this.acc = 0;
      this.col = null; this.base = null; this.target = null;
      this.job = (dt) => this.frame(dt);
    }
    /* The cover in view; the gradient behind the canvas shows until its colours are known */
    set(coverId, light) {
      const key = coverId + (light ? ':l' : ':d');
      if (key === this.key) return;
      this.key = key;
      palette(coverId).then(pick => {
        if (this.key !== key) return;
        if (!pick) { this.host.classList.remove('is-ready'); return; }
        const { cols, base } = tones(pick, light);
        this.target = { cols, base };
        if (!this.col || this.light !== light) { this.col = cols.map(c => c.slice()); this.base = base.slice(); }
        this.light = light;
        this.host.classList.toggle('is-light', light);
        this.host.classList.add('is-ready');
        this.draw();
      });
    }
    show(on) {
      if (on === this.on) return;
      this.on = on;
      if (on && !reduce.matches) addJob(this.job); else removeJob(this.job);
      if (on) this.draw();
    }
    frame(dt) {
      if (!this.target) return;
      this.speed += ((this.playing ? 1 : .25) - this.speed) * Math.min(1, dt * 2);
      this.time += dt * this.speed;
      const k = Math.min(1, dt * 1.6), T = this.target;
      for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) this.col[i][j] += (T.cols[i][j] - this.col[i][j]) * k;
      for (let j = 0; j < 3; j++) this.base[j] += (T.base[j] - this.base[j]) * k;
      /* 30 frames a second are enough for this slow movement */
      this.acc += dt;
      if (this.acc < 1 / 31) return;
      this.acc = 0;
      this.draw();
    }
    draw() {
      if (!this.col) return;
      const g = this.ctx, W = 40, t = this.time;
      g.fillStyle = `rgb(${this.base.map(Math.round).join(',')})`;
      g.fillRect(0, 0, W, W);
      for (const b of this.blobs) {
        const x = W * (.5 + .46 * Math.sin(t * b.sx * 6.283 + b.px)), y = W * (.5 + .46 * Math.cos(t * b.sy * 6.283 + b.py));
        const [r, gr, bl] = this.col[b.c].map(Math.round), rad = W * b.r;
        const rg = g.createRadialGradient(x, y, 0, x, y, rad);
        rg.addColorStop(0, `rgba(${r},${gr},${bl},.92)`); rg.addColorStop(.55, `rgba(${r},${gr},${bl},.42)`); rg.addColorStop(1, `rgba(${r},${gr},${bl},0)`);
        g.fillStyle = rg; g.fillRect(0, 0, W, W);
      }
    }
  }

  /* ---------- Lyrics flow: the current line sits a third of the way down, farther lines blur, lines
     move one after another when the line changes, and the current line lights up word by word.
     Timed lines only; dragging or scrolling browses freely and returns to the current line after a pause. ---------- */
  const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
  function splitWords(el) {
    const text = el.textContent;
    if (!text.trim()) return;
    const parts = CJK.test(text) ? text.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]|[^\s\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]+|\s+/g) : text.split(/(\s+)/);
    const total = text.replace(/\s/g, '').length || 1;
    let pos = 0;
    el.textContent = '';
    for (const p of parts) {
      if (!p) continue;
      if (/^\s+$/.test(p)) { el.appendChild(document.createTextNode(p)); continue; }
      const s = document.createElement('span');
      s.className = 'w'; s.textContent = p;
      s.dataset.s = (pos / total).toFixed(4); pos += p.length; s.dataset.e = (pos / total).toFixed(4);
      el.appendChild(s);
    }
  }
  class LyricFlow {
    /* viewport: clips the lines; lines: timed line elements in order; extra: elements that move with them (the source note) */
    constructor(viewport, lines, times, { anchor = .32, extra = [] } = {}) {
      this.vp = viewport; this.lines = lines; this.times = times; this.extra = extra; this.anchor = anchor;
      this.idx = -2; this.browse = 0; this.manual = 0; this.vel = 0; this.alive = true;
      viewport.classList.add('ly-flow');
      for (const l of lines) if (!l.classList.contains('ly-gap')) splitWords(l);
      this.words = lines.map(l => [...l.querySelectorAll('.w')]);
      this.onWheel = e => { e.preventDefault(); this.startBrowse(); this.manual -= e.deltaY; this.vel = 0; this.place(true); };
      viewport.addEventListener('wheel', this.onWheel, { passive: false });
      this.onDown = e => {
        if (e.pointerType === 'mouse') return;
        this.drag = { y: e.clientY, m: this.manual, ly: e.clientY, lt: performance.now(), moved: false };
        this.vel = 0;
      };
      this.onMove = e => {
        const d = this.drag; if (!d) return;
        const dy = e.clientY - d.y, now = performance.now();
        if (!d.moved && Math.abs(dy) < 8) return;
        d.moved = true;
        this.startBrowse();
        this.manual = d.m + dy;
        this.vel = (e.clientY - d.ly) / Math.max(1, now - d.lt); d.ly = e.clientY; d.lt = now;
        this.place(true);
      };
      this.onUp = () => { const d = this.drag; this.drag = null; if (d && d.moved) { this.suppress = true; setTimeout(() => { this.suppress = false; }, 0); } };
      this.onClick = e => { if (this.suppress) { e.stopPropagation(); e.preventDefault(); } };
      viewport.addEventListener('pointerdown', this.onDown);
      window.addEventListener('pointermove', this.onMove);
      window.addEventListener('pointerup', this.onUp);
      window.addEventListener('pointercancel', this.onUp);
      viewport.addEventListener('click', this.onClick, true);
      this.job = dt => this.coast(dt);
      this.measure();
    }
    destroy() {
      this.alive = false;
      this.vp.classList.remove('ly-flow', 'is-browse');
      this.vp.removeEventListener('wheel', this.onWheel);
      this.vp.removeEventListener('pointerdown', this.onDown);
      this.vp.removeEventListener('click', this.onClick, true);
      window.removeEventListener('pointermove', this.onMove);
      window.removeEventListener('pointerup', this.onUp);
      window.removeEventListener('pointercancel', this.onUp);
      removeJob(this.job);
    }
    measure() {
      if (!this.lines.length) return;
      this.tops = this.lines.map(l => l.offsetTop);
      this.span = (this.tops[this.tops.length - 1] || 0) - (this.tops[0] || 0);
      this.place(true);
    }
    startBrowse() {
      if (!this.browse) { this.manual = 0; addJob(this.job); }
      this.browse = performance.now();
      this.vp.classList.add('is-browse');
    }
    /* After a flick the lines coast to a stop; a few seconds after the last touch they return to the current line */
    coast(dt) {
      if (!this.alive) return removeJob(this.job);
      if (!this.drag && Math.abs(this.vel) > .01) {
        this.manual += this.vel * dt * 1000;
        this.vel *= Math.pow(.05, dt);
        this.browse = performance.now();
        this.place(true);
      }
      if (!this.drag && performance.now() - this.browse > 2600) {
        this.browse = 0; this.manual = 0; this.vel = 0;
        this.vp.classList.remove('is-browse');
        removeJob(this.job);
        this.place(false);
      }
    }
    place(instant) {
      if (!this.tops) return;
      const H = this.vp.clientHeight, c = Math.max(0, this.idx);
      const cTop = this.tops[c] || 0;
      if (this.browse) this.manual = clamp(this.manual, -(this.span - (cTop - this.tops[0])) - H * .2, cTop - this.tops[0] + H * .2);
      const y = H * this.anchor - cTop + (this.browse ? this.manual : 0);
      this.lines.forEach((el, i) => {
        const d = i - c;
        el.style.setProperty('--y', y + 'px');
        el.style.setProperty('--d', instant || reduce.matches ? '0ms' : (d >= -1 ? Math.min(d + 1, 8) * 42 : 0) + 'ms');
        el.style.setProperty('--b', (d === 0 ? 0 : Math.min(Math.abs(d), 4) * .75) + 'px');
      });
      for (const el of this.extra) { el.style.setProperty('--y', y + 'px'); el.style.setProperty('--d', instant ? '0ms' : '330ms'); }
    }
    /* Called with the playback position; `jump` re-centres at once (a seek, or the view just opened) */
    update(pos, jump) {
      if (!this.lines.length || !this.lines[0].isConnected) return;
      let i = -1;
      for (let k = 0; k < this.times.length; k++) if (this.times[k] != null && this.times[k] <= pos + .05) i = k;
      if (jump) { this.browse = 0; this.manual = 0; this.vel = 0; this.vp.classList.remove('is-browse'); }
      if (i !== this.idx || jump) {
        const prev = this.words[this.idx];
        if (prev) for (const w of prev) w.style.removeProperty('--q');
        this.idx = i;
        this.lines.forEach((el, k) => { el.classList.toggle('is-now', k === i); el.classList.toggle('is-past', k < i); });
        if (!this.browse) this.place(!!jump);
      }
      if (i < 0) return;
      const start = this.times[i], next = this.times.slice(i + 1).find(t => t != null);
      const dur = Math.min(Math.max(.6, ((next != null ? next : start + 6) - start) * .9), 8);
      const p = clamp((pos - start) / dur, 0, 1);
      const el = this.lines[i];
      if (el.classList.contains('ly-gap')) { el.querySelectorAll('i').forEach((dot, k) => dot.classList.toggle('is-lit', p > (k + 1) / 4)); return; }
      for (const w of this.words[i]) {
        const s = +w.dataset.s, e = +w.dataset.e;
        w.style.setProperty('--q', clamp((p * 1.08 - s) / Math.max(.02, e - s), 0, 1).toFixed(3));
      }
    }
  }

  /* ---------- Cover flight: a copy of the cover moves between two places on the screen ---------- */
  function rectIn(el, host) {
    const h = host.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { x: r.left - h.left, y: r.top - h.top, w: r.width, h: r.height };
  }
  function fly(src, from, to, radius, host, t = timing('snappy')) {
    if (!src || !from.w || !to.w || reduce.matches) return Promise.resolve();
    const el = document.createElement('img');
    el.className = 'flyer'; el.src = src; el.alt = ''; el.draggable = false;
    Object.assign(el.style, { left: to.x + 'px', top: to.y + 'px', width: to.w + 'px', height: to.h + 'px', borderRadius: radius[1] + 'px' });
    host.appendChild(el);
    const sx = from.w / to.w, sy = from.h / to.h;
    const a = el.animate([
      { transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${sx}, ${sy})`, borderRadius: `${radius[0] / sx}px` },
      { transform: 'none', borderRadius: `${radius[1]}px` }
    ], t);
    return a.finished.then(() => el.remove(), () => el.remove());
  }

  /* ---------- Haptics (iPhone): play and pause, the ends of the seek bar, long-press menus ---------- */
  function haptic(kind) {
    if (root.dataset.platform !== 'ios' || !window.Zeus.bridge) return;
    window.Zeus.bridge.invoke('haptic', { kind }).catch(() => {});
  }

  window.Zeus = window.Zeus || {};
  window.Zeus.motion = { SP, timing, Wash, LyricFlow, fly, rectIn, haptic, addJob, removeJob };
})();
