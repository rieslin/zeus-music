// Interface text check: collects every Chinese source string the pages show and, with --check,
// lists those missing from ui/js/i18n-en.js, unused entries, and placeholders that differ.
// Usage: node app/tools/check-i18n.mjs --check
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const UI = fileURLToPath(new URL('../ui/', import.meta.url));
const HAN = /[一-鿿]/;
const keys = new Map();
const add = (k, where) => { if (k && HAN.test(k)) { if (!keys.has(k)) keys.set(k, where); } };
for (const f of ['app.js', 'mobile.js', 'mini.js', 'dock.js', 'bridge.js', 'library.js']) {
  const s = fs.readFileSync(UI + 'js/' + f, 'utf8');
  for (const m of s.matchAll(/\btr\('((?:[^'\\]|\\.)*)'/g)) add(m[1], f);
  for (const m of s.matchAll(/label: '([^']*)'/g)) add(m[1], f + ' label');
  for (const line of s.split('\n')) if (/const (SORTS|ROUTE_KIND|DEV_KIND|CATEGORY_NAMES) =/.test(line)) for (const m of line.matchAll(/'([^']*)'/g)) add(m[1], f + ' table');
}
add('全部', 'category');
for (const f of ['index.html', 'mobile.html', 'mini.html', 'menubar.html', 'dock.html']) {
  let s = fs.readFileSync(UI + f, 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/<script>[\s\S]*?<\/script>/g, '');
  for (const m of s.matchAll(/>([^<>]+)</g)) add(m[1].trim(), f);
  for (const m of s.matchAll(/(?:title|aria-label|placeholder|alt|data-tip|data-mac-label)="([^"]*)"/g)) add(m[1], f + ' attr');
  const t = s.match(/<title>([^<]*)<\/title>/); if (t) add(t[1], f + ' title');
}
if (process.argv.includes('--check')) {
  globalThis.window = {};
  eval(fs.readFileSync(UI + 'js/i18n-en.js', 'utf8'));
  const EN = window.Zeus.EN;
  const missing = [...keys].filter(([k]) => !Object.prototype.hasOwnProperty.call(EN, k));
  const unused = Object.keys(EN).filter(k => !keys.has(k));
  console.log('keys', keys.size, 'missing', missing.length, 'unused', unused.length);
  for (const [k, w] of missing) console.log('MISSING', JSON.stringify(k), w);
  for (const k of unused) console.log('UNUSED', JSON.stringify(k));
  // placeholders must match
  for (const [k] of keys) {
    const e = EN[k]; if (typeof e !== 'string') continue;
    const a = (k.match(/\{\w+\}/g) || []).sort().join(), b = (e.match(/\{\w+\}/g) || []).sort().join();
    if (a !== b) console.log('PLACEHOLDERS', JSON.stringify(k), '→', JSON.stringify(e));
  }
} else for (const [k, w] of keys) console.log(JSON.stringify(k), '//', w);
