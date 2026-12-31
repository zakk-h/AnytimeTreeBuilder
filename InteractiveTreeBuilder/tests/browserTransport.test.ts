import assert from 'node:assert/strict';
import test from 'node:test';
import { BrowserTransport } from '../src/browserTransport';

class FakeWorker {
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  messages: any[] = [];
  terminated = false;
  postMessage(message: unknown) { this.messages.push(message); }
  terminate() { this.terminated = true; }
  reply(data: unknown) { this.onmessage?.({ data }); }
}
function fixture() {
  const worker = new FakeWorker();
  return { worker, transport: new BrowserTransport(() => worker as unknown as Worker) };
}
test('local requests keep sessions and JSON in worker messages and match replies out of order', async () => {
  const { worker, transport } = fixture();
  const first = transport.request('/api/node?session_id=abc%20def', { method: 'POST', body: '{"tree":{}}' });
  const second = transport.request('/api/session');
  assert.deepEqual(worker.messages[0], { id: 1, method: 'POST', path: 'node', session: 'abc def', body: '{"tree":{}}' });
  worker.reply({ id: 2, status: 200, body: null });
  worker.reply({ id: 1, status: 503, body: { error: 'Not ready' } });
  assert.equal(await (await second).json(), null);
  assert.equal((await first).status, 503);
  assert.deepEqual(await (await first).json(), { error: 'Not ready' });
});
test('aborting one caller leaves other requests usable and ignores late replies', async () => {
  const { worker, transport } = fixture();
  const controller = new AbortController();
  const aborted = transport.request('/api/node', { signal: controller.signal });
  const rejection = assert.rejects(aborted, { name: 'AbortError' });
  controller.abort(); await rejection;
  worker.reply({ id: 1, status: 200, body: {} });
  const next = transport.request('/api/health');
  worker.reply({ id: 2, status: 200, body: { runtime: 'wasm' } });
  assert.equal((await (await next).json()).runtime, 'wasm');
});
test('worker failure rejects all outstanding and future requests', async () => {
  const { worker, transport } = fixture();
  const first = assert.rejects(transport.request('/api/health'), /out of memory/);
  const second = assert.rejects(transport.request('/api/session'), /out of memory/);
  worker.reply({ fatal: 'out of memory' });
  await Promise.all([first, second]);
  assert.equal(worker.terminated, true);
  await assert.rejects(transport.request('/api/session'), /out of memory/);
});
