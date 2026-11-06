'use strict';

// Builds a single self-contained HTML file of PayMyBill that runs entirely in
// the browser with a simulated API (demo/mock-api.js). Usage: npm run build:demo
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const html = read('public/index.html');
const css = read('public/styles.css');
const mock = read('demo/mock-api.js');
const app = read('public/app.js');

for (const [name, src] of [['mock-api.js', mock], ['app.js', app]]) {
  if (/<\/script/i.test(src)) throw new Error(`${name} contains "</script" and cannot be inlined`);
}

const body = html
  .match(/<body>([\s\S]*)<\/body>/)[1]
  .replace(/\s*<script src="\/app\.js"><\/script>/, '')
  .replace('<header class="topbar">', '<div id="demo-bar" class="demo-bar"></div>\n  <header class="topbar">');

const demoCss = `
body { padding-left: 0; padding-right: 0; }
.topbar, .container { padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); }
.demo-bar { background: var(--primary-soft); border-bottom: 1px solid var(--border); padding: 8px max(16px, env(safe-area-inset-right, 0px)) 8px max(16px, env(safe-area-inset-left, 0px)); }
.demo-inner { max-width: 1080px; margin: 0 auto; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: .88rem; }
.demo-tag { background: var(--accent); color: var(--bg); font-weight: 800; font-size: .72rem; letter-spacing: .08em; text-transform: uppercase; padding: 3px 8px; border-radius: 6px; }
.demo-label { color: var(--muted); margin-right: 2px; }
.demo-acc, .demo-reset { font: inherit; font-size: .86rem; cursor: pointer; border-radius: 999px; padding: 5px 12px; border: 1px solid var(--border); background: var(--surface); color: var(--text); }
.demo-acc small { color: var(--muted); font-size: .76rem; }
.demo-acc.on { background: var(--primary); color: var(--primary-ink); border-color: var(--primary); }
.demo-acc.on small { color: inherit; opacity: .8; }
.demo-reset { margin-left: auto; background: transparent; }
.demo-acc:focus-visible, .demo-reset:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
`;

const out = `<title>PayMyBill</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>
${css}
${demoCss}
</style>
${body.trim()}
<script>
${mock}
</script>
<script>
${app}
</script>
`;

const target = path.join(__dirname, 'paymybill-demo.html');
fs.writeFileSync(target, out);
console.log(`Demo scritta in ${path.relative(root, target)} (${(out.length / 1024).toFixed(0)} KB)`);
