/* Runs in a dedicated browser worker. Dataset messages never leave this worker
 * hierarchy: only the static JS/Wasm assets are fetched from the website. */
const pending = new Map();
let timer;
let failure;
const ready = (async () => {
  if (!self.crossOriginIsolated) throw new Error('Local training needs browser isolation. Reopen the start page.');
  // A tiny module declares a shared 64-bit memory, without allocating it. Old
  // browsers select the 4 GB build before fetching or instantiating any engine.
  const memory64 = new URL(self.location.href).searchParams.get('memory') !== '32' && WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,5,6,1,7,1,128,128,16]));
  const folder = memory64 ? './memory64/' : './';
  importScripts(`${folder}arbor-browser.js`);
  return await createArborEngine({
    mainScriptUrlOrBlob: new URL(`${folder}arbor-browser.js`, self.location.href).href,
    locateFile: path => new URL(folder + path, self.location.href).href,
    onAbort: () => fatal('The browser engine ran out of resources. Reload and try a smaller dataset or memory limit.'),
  });
})();
function fatal(message) {
  if (failure) return;
  failure = message;
  clearTimeout(timer);
  pending.clear();
  self.postMessage({ fatal: message });
}
// Mark initialization errors handled even before the first UI request arrives.
ready.catch(error => fatal(`Could not start local training: ${error.message ?? error}`));
async function poll() {
  if (failure) return;
  try {
    const engine = await ready;
    for (const [job, id] of pending) {
      const pointer = engine._arbor_poll(job);
      if (pointer) {
        const reply = JSON.parse(engine.UTF8ToString(Number(pointer)));
        pending.delete(job);
        self.postMessage({ id, ...reply });
      }
    }
    timer = pending.size ? setTimeout(poll, 15) : undefined;
  } catch (error) { fatal(`Local training failed: ${error.message ?? error}`); }
}
self.onmessage = async ({ data }) => {
  try {
    const engine = await ready;
    if (failure) return;
    const job = engine.ccall('arbor_submit', 'number', ['string', 'string', 'string', 'string'], [data.method, data.path, data.session, data.body]);
    if (!job) { self.postMessage({ id: data.id, status: 503, body: { error: 'The local engine is busy; try again shortly.' } }); return; }
    pending.set(job, data.id);
    if (timer === undefined) timer = setTimeout(poll, 0);
  } catch (error) { fatal(`Local training failed: ${error.message ?? error}`); }
};
