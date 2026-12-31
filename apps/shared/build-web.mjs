// Makes the native apps' copy of the web app: the published index.html, unchanged, plus our hooks.
// Usage: node build-web.mjs <windows|android> <output folder>
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , platform, out] = process.argv;
const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '../..');
const read = p => readFileSync(p, 'utf8');
mkdirSync(out, { recursive: true });

// The reminder rules are the server's own (decide.ts), so both always ask at the same moments.
const rules = stripTypeScriptTypes(read(join(root, 'supabase/functions/checkin/decide.ts'))).replace(/^export /gm, '');
const decide = `const Rules = (() => {\n${rules}\nreturn { counting, lastEnd, decide, askAbout, outdated, pastSpan };\n})();\n`;

let html = read(join(root, 'index.html'));
const put = (mark, text, before) => {
  if (html.split(mark).length !== 2) throw new Error('index.html changed: expected exactly one ' + mark);
  html = html.replace(mark, () => before ? text + mark : mark + text);
};
put('<link rel="manifest" href="manifest.webmanifest">', '\n<script src="pre.js"></script>');
put('</body>', `<script src="decide.js"></script>\n<script src="native.js"></script>\n<script src="${platform}.js"></script>\n`, true);
writeFileSync(join(out, 'index.html'), html);
writeFileSync(join(out, 'decide.js'), decide);
for (const f of ['pre.js', 'native.js', `${platform}.js`]) copyFileSync(join(here, f), join(out, f));
if (platform === 'windows') copyFileSync(join(here, 'quick.html'), join(out, 'quick.html'));
for (const f of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png']) copyFileSync(join(root, f), join(out, f));
