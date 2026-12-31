(async () => {
  const status = document.getElementById('status');
  const key = `arborexplorer-isolation:${location.pathname}`;
  try {
    if (location.protocol === 'file:') throw new Error('Open the browser edition using its website link. Extracted files cannot start local training by double-clicking; no desktop app is needed.');
    if (!isSecureContext || !('serviceWorker' in navigator)) throw new Error('Open this site over HTTPS in a browser with service workers enabled.');
    // Installing the service worker also caches the entire static application
    // for subsequent offline visits. No dataset is written to that cache.
    await navigator.serviceWorker.register('./service-worker.js', { scope: './', updateViaCache: 'none' });
    await navigator.serviceWorker.ready;
    if (globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined') {
      sessionStorage.removeItem(key);
      const studio = new URL('./studio.html', location.href);
      studio.search = location.search;
      location.replace(studio);
      return;
    }
    if (sessionStorage.getItem(key)) throw new Error('Your browser could not enable local training. Try a current browser with cookies and service workers allowed for this site.');
    sessionStorage.setItem(key, '1');
    if (!navigator.serviceWorker.controller) await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Browser setup timed out. Reload the start page to try again.')), 30000);
      navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(timeout); resolve(); }, { once: true });
    });
    location.reload();
  } catch (error) {
    sessionStorage.removeItem(key);
    status.textContent = error.message ?? String(error);
  }
})();
