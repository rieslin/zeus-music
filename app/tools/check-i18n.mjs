// Interface text check. All interface text lives in app/i18n/zh.json and en.json; the code refers to
// it by key. Lists, and exits with an error when there are any:
//   keys the code uses that the tables lack, entries no code uses, keys found in only one table,
//   {placeholders} that differ between the languages, spoken wording or addressing the reader in the
//   Chinese text, and Chinese text written into the code instead of the tables.
// Usage: node app/tools/check-i18n.mjs
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('../', import.meta.url));
const read = p => fs.readFileSync(APP + p, 'utf8').replace(/^﻿/, '');
const zh = JSON.parse(read('i18n/zh.json'));
const en = JSON.parse(read('i18n/en.json'));
const has = k => Object.prototype.hasOwnProperty.call(zh, k);
const issues = [];
const report = (kind, text) => issues.push(kind + ' ' + text);

const files = dir => fs.readdirSync(APP + dir).filter(f => /\.(js|html|rs)$/.test(f)).map(f => dir + f);
const sources = [...files('ui/'), ...files('ui/js/'), ...files('src-tauri/src/')];
const ATTRS = ['aria-label', 'title', 'placeholder', 'alt', 'data-tip', 'data-mac-label'];
const used = new Set();
const KEY = /^[a-z]+\.[a-z0-9-]+$/;

for (const f of sources) {
  const text = read(f);
  // comments removed, line breaks kept so line numbers stay right
  const blank = m => m.replace(/[^\n]/g, '');
  const code = f.endsWith('.html')
    ? text.replace(/<!--[\s\S]*?-->/g, blank)
    : text.replace(/#\[cfg\(test\)\][\s\S]*$/, '').replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[^:'"])\/\/.*$/gm, '$1');
  // Keys the code asks for by name
  const asked = [];
  if (f.endsWith('.js')) for (const m of code.matchAll(/\btr\('([^']*)'|\blabel: '([^']*)'/g)) asked.push(m[1] || m[2]);
  if (f.endsWith('.rs')) for (const m of code.matchAll(/\btrf?\("([^"]*)"/g)) asked.push(m[1]);
  if (f.endsWith('.html')) {
    for (const m of code.matchAll(/\bdata-t="([^"]*)"/g)) asked.push(m[1]);
    for (const m of code.matchAll(new RegExp(`(?<![\\w-])(?:${ATTRS.join('|')})="([^"]*)"`, 'g'))) if (KEY.test(m[1])) asked.push(m[1]);
    const t = code.match(/<title>([^<]*)<\/title>/);
    if (t && KEY.test(t[1])) asked.push(t[1]);
  }
  for (const k of asked) { used.add(k); if (!has(k)) report('MISSING', `${k} (${f})`); }
  // Any other literal naming a key (tables of keys, fallbacks) counts as a use
  for (const m of code.matchAll(/['"]([a-z]+\.[a-z0-9-]+)['"]/g)) if (has(m[1])) used.add(m[1]);
  // Chinese text belongs in the tables
  code.split('\n').forEach((line, i) => { if (/[㐀-鿿]/.test(line)) report('TEXT IN CODE', `${f}:${i + 1}: ${line.trim().slice(0, 100)}`); });
}
used.add('format.list-separator');   // i18n.js joins lists with it
// The configuration names text by key too (the background colours)
for (const m of read('config/defaults.json').matchAll(/"([a-z]+\.[a-z0-9-]+)"/g)) if (has(m[1])) used.add(m[1]);

for (const k of Object.keys(zh)) if (!used.has(k)) report('UNUSED', k);
for (const k of Object.keys(zh)) if (!(k in en)) report('ONLY IN zh.json', k);
for (const k of Object.keys(en)) if (!(k in zh)) report('ONLY IN en.json', k);

// The same values are filled in both languages; {n:one|other} picks an English plural by the count n
const names = s => [...new Set([...String(s).matchAll(/\{(\w+)(?::[^{}]*)?\}/g)].map(m => m[1]))].sort().join();
for (const k of Object.keys(zh)) if (k in en && names(zh[k]) !== names(en[k])) report('PLACEHOLDERS', `${k}: ${zh[k]} / ${en[k]}`);

// Formal written Chinese: no spoken wording, and the reader is not addressed (迷你 is "mini", not "you")
const SPOKEN = /一下|放回|吧|呢|啦|哦|搞|弄|看看|去掉|连不上|悄悄|拍板/;
for (const [k, v] of Object.entries(zh)) {
  if (SPOKEN.test(v)) report('SPOKEN', `${k}: ${v}`);
  if (/(?<!迷)你|您/.test(v)) report('ADDRESSES THE READER', `${k}: ${v}`);
}

console.log(`entries ${Object.keys(zh).length}, used ${used.size}, issues ${issues.length}`);
for (const line of issues) console.log(line);
process.exitCode = issues.length ? 1 : 0;
