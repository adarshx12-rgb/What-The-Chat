// Compiles the homepage stylesheet: assets/home.tailwind.css + the classes
// used in index.html -> assets/home.css (committed, so the site still needs
// no build step to run). Run `npm run css` after changing either file.
//
// Tailwind is installed into .css-build/ (gitignored) on first run, so the
// root package.json stays free of dependencies.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '4.3.3'; // same version the homepage used via the browser runtime
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = join(root, '.css-build');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (cmd, args) => execFileSync(cmd, args, { cwd: work, stdio: 'inherit', shell: process.platform === 'win32' });

mkdirSync(work, { recursive: true });
if (!existsSync(join(work, 'node_modules', '@tailwindcss', 'cli'))) {
  writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'css-build', private: true }) + '\n');
  run(npm, ['install', '--no-audit', '--no-fund', `tailwindcss@${VERSION}`, `@tailwindcss/cli@${VERSION}`]);
}

const theme = readFileSync(join(root, 'assets', 'home.tailwind.css'), 'utf8');
writeFileSync(join(work, 'input.css'),
  '@import "tailwindcss" source(none);\n@source "../index.html";\n' + theme);

const out = join(root, 'assets', 'home.css');
run(process.execPath.includes(' ') ? `"${process.execPath}"` : process.execPath,
  [join('node_modules', '@tailwindcss', 'cli', 'dist', 'index.mjs'), '-i', 'input.css', '-o', out, '--minify']);
console.log(`assets/home.css: ${(statSync(out).size / 1024).toFixed(1)} KB`);
