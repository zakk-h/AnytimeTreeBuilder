type Reply = { id: number; status?: number; body?: unknown; fatal?: string };
type Pending = { resolve: (response: Response) => void; reject: (reason: Error) => void; cleanup: () => void };

export class BrowserTransport {
  private worker?: Worker;
  private pending = new Map<number, Pending>();
  private sequence = 0;
  private failure?: Error;

  constructor(private makeWorker = () => {
    const url = new URL('./engine-worker.js', document.baseURI);
    if (new URL(location.href).searchParams.get('memory') === '32') url.searchParams.set('memory', '32');
    return new Worker(url);
  }) {}

  private fail(message: string) {
    this.failure = new Error(message);
    this.worker?.terminate();
    for (const request of this.pending.values()) { request.cleanup(); request.reject(this.failure); }
    this.pending.clear();
  }

  request(path: string, init: RequestInit = {}): Promise<Response> {
    if (init.signal?.aborted) return Promise.reject(new DOMException('Request cancelled', 'AbortError'));
    if (this.failure) return Promise.reject(this.failure);
    try {
      if (!this.worker) {
        this.worker = this.makeWorker();
        this.worker.onmessage = ({ data }: MessageEvent<Reply>) => {
          if (data.fatal) { this.fail(data.fatal); return; }
          const request = this.pending.get(data.id);
          if (!request) return;
          this.pending.delete(data.id); request.cleanup();
          request.resolve(new Response(JSON.stringify(data.body), { status: data.status ?? 500, headers: { 'Content-Type': 'application/json' } }));
        };
        this.worker.onerror = () => this.fail('The browser engine stopped. Reload the page to restart it; try a smaller dataset or memory limit.');
        this.worker.onmessageerror = () => this.fail('The browser engine could not read a message. Reload the page to restart it.');
      }
      const url = new URL(path, 'https://local.invalid');
      if (!url.pathname.startsWith('/api/')) throw new Error('Unknown browser engine endpoint');
      const id = ++this.sequence;
      return new Promise((resolve, reject) => {
        const abort = () => { this.pending.delete(id); cleanup(); reject(new DOMException('Request cancelled', 'AbortError')); };
        const cleanup = () => init.signal?.removeEventListener('abort', abort);
        this.pending.set(id, { resolve, reject, cleanup });
        init.signal?.addEventListener('abort', abort, { once: true });
        try {
          this.worker!.postMessage({ id, method: init.method ?? 'GET', path: url.pathname.slice(5), session: url.searchParams.get('session_id') ?? '', body: init.body ?? 'null' });
        } catch (error) { this.pending.delete(id); cleanup(); reject(error); }
      });
    } catch (error) { return Promise.reject(error); }
  }
}

let transport: BrowserTransport | undefined;
export function browserFetch(path: string, init?: RequestInit): Promise<Response> {
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined')
    return Promise.reject(new Error('Open the browser version from its start page in a current browser to enable local training.'));
  transport ??= new BrowserTransport();
  return transport.request(path, init);
}
