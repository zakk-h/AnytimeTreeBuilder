import { browserFetch } from './browserTransport';

/** Browser builds send API-shaped messages to a local WebAssembly worker. */
export function trainingFetch(path: string, init?: RequestInit): Promise<Response> {
  return import.meta.env?.VITE_BROWSER_ENGINE === '1' ? browserFetch(path, init) : fetch(path, init);
}
