import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox } from 'playwright';

const root = process.env.BROWSER_SITE_DIR ? resolve(process.env.BROWSER_SITE_DIR) : resolve(dirname(fileURLToPath(import.meta.url)), '../../dist/browser');
const requests = [];
const server = createServer(async (req, res) => {
  requests.push({ method: req.method, url: req.url });
  // Deliberately no isolation headers: exercise the GitHub Pages path. Also use
  // a subdirectory to catch absolute asset URLs and incorrect worker scopes.
  const url = new URL(req.url, 'http://localhost');
  if (!url.pathname.startsWith('/portable/')) { res.writeHead(404).end(); return; }
  const path = resolve(root, decodeURIComponent(url.pathname.slice('/portable/'.length)) || 'index.html');
  if (!path.startsWith(root + '/') && path !== root) { res.writeHead(403).end(); return; }
  try {
    const data = await readFile(path);
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' }[extname(path)] ?? 'text/plain';
    res.writeHead(200, { 'Content-Type': mime }); res.end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/portable/`;
const browsers = (process.env.BROWSER_TESTS ?? 'chromium,firefox').split(',');
const forced32 = process.env.BROWSER_MEMORY === '32';
const startURL = base + (forced32 ? '?memory=32' : '');
try {
  for (const name of browsers) {
    const browser = await ({ chromium, firefox }[name]).launch({ headless: true, args: name === 'chromium' ? ['--no-sandbox'] : [] });
    try {
      const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
      const page = await context.newPage();
      const errors = [], network = [];
      page.on('pageerror', error => errors.push(String(error)));
      page.on('request', req => network.push(req.url()));
      page.on('console', message => { if (message.type() === 'error') console.error(`${name}: ${message.text()}`); });
      await page.goto(startURL);
      await page.waitForURL(/\/main\.html/, { timeout: 90000 });
      assert.equal(await page.evaluate(() => crossOriginIsolated), true);
      console.log(`${name}: start page, asset cache, subdirectory isolation passed`);

      const result = await page.evaluate(async forced32 => {
        const worker = new Worker(`./engine-worker.js${forced32 ? '?memory=32' : ''}`);
        let sequence = 0;
        const pending = new Map();
        worker.onmessage = ({ data }) => {
          if (data.fatal) { for (const request of pending.values()) request.reject(new Error(data.fatal)); pending.clear(); return; }
          const request = pending.get(data.id); if (!request) return;
          pending.delete(data.id); request.resolve(data);
        };
        worker.onerror = event => { for (const request of pending.values()) request.reject(new Error(event.message)); pending.clear(); };
        const api = (path, body, session = '') => new Promise((resolve, reject) => {
          const id = ++sequence;
          const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout: ${path}`)); }, 60000);
          pending.set(id, { resolve: value => { clearTimeout(timeout); resolve(value); }, reject: error => { clearTimeout(timeout); reject(error); } });
          worker.postMessage({ id, path, session, method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body ?? null) });
        });
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const until = async (fn, condition) => {
          const deadline = performance.now() + 45000;
          while (true) { const value = await fn(); if (condition(value)) return value; if (performance.now() > deadline) throw new Error(JSON.stringify(value)); await new Promise(resolve => setTimeout(resolve, 30)); }
        };
        try {
          const health = (await api('health')).body;
          check(health.runtime === 'wasm', 'Not a WebAssembly engine');
          check(health.maximum_memory_mb === (forced32 ? 4096 : 16384), `Wrong memory build: ${JSON.stringify(health)}`);
          check((await api('session')).body === null, 'New engine has a session');
          const tree = { uid: 0, kind: 'choice' };
          const summaries = [];
          for (const task of ['classification', 'regression', 'logistic']) {
            const data = { task, feature_names: ['x'], class_names: task === 'regression' ? [] : ['no', 'yes'], X: [[0],[1],[2],[3],[4],[5],[6],[7]], y: task === 'regression' ? [0,0,1,1,4,4,5,5] : [0,0,0,0,1,1,1,1], settings: { memory_limit_mb: -1, depth_budget: 2, runtime_limit_seconds: 5, max_refinement_rounds: 1, xgboost_estimators: 2, rashomon_mult: 1, second_rashomon_mult: 1 } };
            const start = await api('session', data);
            check(start.status === 202, JSON.stringify(start));
            const id = start.body.session_id;
            const status = await until(() => api('session'), r => r.body.ready || r.body.phase === 'failed');
            check(status.body.ready && !status.body.error, JSON.stringify(status));
            const meta = await api('meta', undefined, id);
            check(meta.body.task === task && meta.body.warm_start.boosted_rounds === 2, JSON.stringify(meta));
            const node = await api('node', { tree, active_uid: 0 }, id);
            check(node.status === 200 && node.body.options.uid === 0, JSON.stringify(node));
            check((await api('budget', { budget: node.body.root_budget }, id)).status === 202, 'Budget update failed');
            for (const mode of ['optimal', 'random', 'constrained']) {
              const completed = await api('complete', { tree, active_uid: 0, next_uid: 1, mode, ...(mode === 'constrained' ? { constraint: { mode: 'avoid', forbiddenInternalFeatures: [] } } : {}), seed: 1 }, id);
              check(completed.status === 200 && completed.body.tree.kind !== 'choice', JSON.stringify(completed));
            }
            const token = `${task}-analysis`;
            check((await api('analysis-start', { tree, analysis_token: token }, id)).status === 202, 'Analysis did not start');
            const analysis = await until(() => api('analysis-result', { token }, id), r => ['complete', 'failed'].includes(r.body.state));
            check(analysis.body.state === 'complete' && analysis.body.result.exact, JSON.stringify(analysis));
            const cancelledToken = `${task}-cancelled`;
            await api('cancel-query', { token: cancelledToken }, id);
            await api('analysis-start', { tree, analysis_token: cancelledToken }, id);
            const cancelled = await until(() => api('analysis-result', { token: cancelledToken }, id), r => r.body.state === 'failed');
            check(/cancelled/i.test(cancelled.body.error), 'Analysis cancellation failed');
            check((await api('stop', {}, id)).status === 202, 'Stop failed');
            await until(() => api('session'), r => ['finished', 'stopped'].includes(r.body.phase));
            check((await api('node', { tree, active_uid: 0 }, id)).status === 200, 'Stopped graph lost');
            check((await api('node', { tree, active_uid: 0 }, 'old-session')).status === 409, 'Stale session accepted');
            summaries.push({ task, tree_count: analysis.body.result.tree_count });
          }
          const invalid = await api('session', { settings: { memory_limit_mb: 20000 } });
          check(invalid.status === 400, 'Unsupported memory limit accepted');
          return summaries;
        } finally { worker.terminate(); }
      }, forced32);
      console.log(`${name}: C++ XGBoost, all three tasks, node queries, optimal/random/constrained completion, exact analysis, Stop and session replacement passed`, result);

      // Exercise the real UI transport as well as the C++ worker protocol.
      await page.getByRole('button', { name: 'Upload', exact: true }).click();
      await page.getByRole('menuitem', { name: /Upload dataset/ }).click({ timeout: 60000 });
      await page.locator('.live-file input').setInputFiles({ name: 'tiny.csv', mimeType: 'text/csv', buffer: Buffer.from('x,target\n0,0\n1,0\n2,0\n3,0\n4,1\n5,1\n6,1\n7,1\n') });
      await page.getByRole('button', { name: 'Start ArborEnum', exact: true }).click();
      await page.waitForFunction(() => window.ARBORENUM_CURRENT_BUILDER_PAYLOAD?.graph?.metadata?.session_id, null, { timeout: 60000 });
      await page.waitForFunction(() => !document.querySelector('.native-query-status'));
      assert.equal(await page.locator('.upload-error:visible').count(), 0);
      await page.getByRole('button', { name: 'Optimal', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('.native-query-status'));
      assert.equal(await page.locator('.upload-error:visible').count(), 0);
      assert.equal(network.some(url => url.includes('/api/')), false, 'Training made an HTTP API request');
      assert.equal(network.some(url => !url.startsWith(base)), false, 'Application requested an external service');
      assert.deepEqual(errors, []);
      console.log(`${name}: CSV upload and completion through UI passed; no API or external requests`);

      const directContext = await browser.newContext();
      const direct = await directContext.newPage();
      await direct.goto(new URL(`main.html${forced32 ? '?memory=32' : ''}`, base).href);
      await direct.waitForFunction(() => crossOriginIsolated, null, { timeout: 90000 });
      await direct.waitForURL(/\/main\.html/, { timeout: 30000 });
      await direct.getByRole('button', { name: 'Upload', exact: true }).click();
      await direct.getByRole('menuitem', { name: /Upload dataset/ }).click({ timeout: 60000 });
      console.log(`${name}: fresh direct main.html link completes browser setup`);
      await directContext.close();

      // A fresh tab gets a separate engine, including when all network is off.
      await context.setOffline(true);
      const offline = await context.newPage();
      await offline.goto(startURL);
      await offline.waitForURL(/\/main\.html/, { timeout: 30000 });
      await offline.getByRole('button', { name: 'Upload', exact: true }).click();
      await offline.getByRole('menuitem', { name: /Upload dataset/ }).click({ timeout: 60000 });
      assert.equal(await offline.locator('.live-file input').count(), 1);
      assert.equal(await offline.locator('.live-progress').count(), 0, 'Tabs shared a session');
      console.log(`${name}: offline startup and independent tab engines passed`);
      await context.close();
    } finally { await browser.close(); }
  }
  assert.equal(requests.some(req => req.method !== 'GET' || req.url.includes('/api/')), false, 'Static host received computation traffic');
  console.log('Browser edition integration tests passed');
} finally { await new Promise(resolve => server.close(resolve)); }
