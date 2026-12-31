#!/usr/bin/env node
// Build tools are needed by maintainers only; visitors download static assets.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'browser');
const output = join(root, 'dist', 'browser');
const build = join(root, 'build', 'browser');
const frontend = join(root, 'InteractiveTreeBuilder');
const args = new Set(process.argv.slice(2));
for (const arg of args) if (arg !== '--engine-ready') throw new Error(`Unknown option: ${arg}`);
function run(command, argv, cwd = root, env = process.env) {
  const result = spawnSync(command, argv, { cwd, env, stdio: 'inherit', shell: process.platform === 'win32' && command === 'npm' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status ?? result.signal})`);
}
if (!args.has('--engine-ready')) {
  const jobs = process.env.BUILD_JOBS ?? '2';
  if (!/^\d+$/.test(jobs) || Number(jobs) < 1 || Number(jobs) > 64) throw new Error('BUILD_JOBS must be from 1 to 64');
  run('emcmake', ['cmake', '-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release']);
  run('cmake', ['--build', build, '--parallel', jobs]);
  run('emcmake', ['cmake', '-S', source, '-B', `${build}64`, '-DCMAKE_BUILD_TYPE=Release', '-DARBORENUM_MEMORY64=ON']);
  run('cmake', ['--build', `${build}64`, '--parallel', jobs]);
}
for (const directory of [build, `${build}64`]) if (!existsSync(join(directory, 'arbor-browser.wasm'))) throw new Error('Build both WebAssembly engines first');
run('npm', ['ci'], frontend);
run('npm', ['run', 'typecheck'], frontend);
run('npm', ['test'], frontend);
run('npm', ['run', 'build', '--', '--outDir', '../build/browser-ui', '--emptyOutDir'], frontend, { ...process.env, VITE_BROWSER_ENGINE: '1' });
run(process.execPath, [join(root, 'scripts', 'frontend-notices.mjs')]);
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
// A fresh direct link needs the same isolation setup as the bare site URL.
const main = readFileSync(join(root, 'build', 'browser-ui', 'index.html'), 'utf8');
if (!main.includes('<head>')) throw new Error('The built UI is missing its head element');
const bootstrap = '<script>if(!globalThis.crossOriginIsolated){const start=new URL("./index.html",location.href);start.search=location.search;location.replace(start);}</script>';
writeFileSync(join(output, 'main.html'), main.replace('<head>', `<head>${bootstrap}`));
for (const file of readdirSync(build)) if (/^arbor-browser\.(js|wasm|worker\.js)$/.test(file)) cpSync(join(build, file), join(output, file));
mkdirSync(join(output, 'memory64'));
for (const file of readdirSync(`${build}64`)) if (/^arbor-browser\.(js|wasm|worker\.js)$/.test(file)) cpSync(join(`${build}64`, file), join(output, 'memory64', file));
for (const file of ['index.html', 'start.js', 'engine-worker.js']) cpSync(join(source, file), join(output, file));
mkdirSync(join(output, 'licenses'));
const sdk = spawnSync('em-config', ['EMSCRIPTEN_ROOT'], { encoding: 'utf8' });
if (sdk.status !== 0) throw new Error('Activate the Emscripten SDK to package runtime license notices');
const emscripten = sdk.stdout.trim();
for (const [from, to] of [
  ['LICENSE', 'Emscripten.LICENSE'],
  ['system/lib/libc/musl/COPYRIGHT', 'musl.COPYRIGHT'],
  ['system/lib/libcxx/LICENSE.TXT', 'libcxx.LICENSE'],
  ['system/lib/libcxxabi/LICENSE.TXT', 'libcxxabi.LICENSE'],
  ['system/lib/compiler-rt/LICENSE.TXT', 'compiler-rt.LICENSE'],
]) cpSync(join(emscripten, from), join(output, 'licenses', to));
for (const [from, to] of [
  ['ArborEnum/native/vendor/json.LICENSE', 'json.LICENSE'],
  ['build/browser/_deps/xgboost-src/LICENSE', 'XGBoost.LICENSE'],
  ['build/browser/_deps/xgboost-src/dmlc-core/LICENSE', 'dmlc-core.LICENSE'],
  ['InteractiveTreeBuilder/dist/THIRD_PARTY_NOTICES.txt', 'THIRD_PARTY_NOTICES.txt'],
]) cpSync(join(root, from), join(output, 'licenses', to));
cpSync(join(root, 'PROVENANCE.md'), join(output, 'PROVENANCE.md'));
cpSync(join(source, 'README.md'), join(output, 'README.md'));
const files = readdirSync(output, { recursive: true }).filter(file => !file.startsWith('.') && statSync(join(output, file)).isFile()).sort();
const hash = createHash('sha256');
for (const file of files) hash.update(file).update(readFileSync(join(output, file)));
const version = hash.digest('hex').slice(0, 16);
const worker = readFileSync(join(source, 'service-worker.js'), 'utf8')
  .replace('__ARBOREXPLORER_CACHE__', `arborexplorer-browser-${version}`)
  .replace('__ARBOREXPLORER_FILES__', JSON.stringify(files.map(file => `./${file}`)));
writeFileSync(join(output, 'service-worker.js'), worker);
// Static hosts that support _headers can isolate on the very first visit.
writeFileSync(join(output, '_headers'), '/*\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Resource-Policy: same-origin\n');
writeFileSync(join(output, '.nojekyll'), '');
run('cmake', ['-E', 'tar', 'cf', join(root, 'dist', 'ArborExplorer-browser.zip'), '--format=zip', 'browser'], join(root, 'dist'));
console.log(`Browser edition: ${output}\nStatic website only; datasets and calculations stay on each visitor's computer.`);
