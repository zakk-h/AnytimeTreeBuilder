import { readNativeResponse } from './nativeResponse';
import { trainingFetch } from './trainingTransport';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Play, RefreshCw, Square, X, Table2 } from 'lucide-react';
import type { ArborEnumBuilderMeta } from './arborenumPayload';
import './liveEnumeration.css';
import { parseCsv, toDataset } from './liveDataset';
import { DEFAULT_TRAINING_SETTINGS, nativeTrainingSettings, trainingSettingsError } from './trainingSettings';
import { TrainingFields } from './TrainingFields';
import { BudgetControl } from './BudgetControl';

export type Status = {
  task?: 'classification' | 'regression' | 'logistic'; session_id: string; phase: string; error: string; stop_requested: boolean;
  checkpoint: number; ready: boolean; elapsed_seconds: number;
  active_budget: number; requested_budget: number; graph_budget: number; root_minimum: number; sample_count: number;
};
const finished = (s: Status) => ['finished', 'stopped', 'failed'].includes(s.phase);

async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T | null> {
  const response = await trainingFetch(path, { signal, ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  if (response.status === 204) return null;
  const result = await readNativeResponse(response, path.split('?')[0]);
  if (!response.ok) throw new Error(result.error ?? `Native service returned ${response.status}.`);
  return result;
}

export function LiveEnumerationPanel({ onReady, onConnect, onPrepare, onRefresh, querying, canRefresh, open, onClose, onAvailable }: {
  onReady: (sessionId: string, meta: ArborEnumBuilderMeta) => void;
  onConnect: (sessionId: string) => void;
  onPrepare: () => void;
  onRefresh: () => void;
  querying: boolean;
  canRefresh: boolean;
  open: boolean;
  onClose: () => void;
  onAvailable: (available: boolean) => void;
}) {
  const [available, setAvailable] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [filename, setFilename] = useState('');
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState({ ...DEFAULT_TRAINING_SETTINGS });
  const settingsError = trainingSettingsError(settings);
  const sessionRef = useRef(''), readyRef = useRef(false);
  const draftRef = useRef(false), fileRead = useRef(0);
  const dialog = useRef<HTMLElement>(null);
  const callbacks = useRef({ onReady, onConnect, onAvailable, onRefresh }); callbacks.current = { onReady, onConnect, onAvailable, onRefresh };
  const observedBudget = useRef<{ session: string; value: number } | null>(null);

  const receiveBudgetStatus = useCallback((current: Status) => {
    setStatus(current);
    if (!current.ready) return;
    const value = current.requested_budget >= 0 ? current.requested_budget : current.active_budget;
    const previous = observedBudget.current;
    observedBudget.current = { session: current.session_id, value };
    if (previous?.session === current.session_id && previous.value !== value) callbacks.current.onRefresh();
  }, []);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [open]);

  useEffect(() => {
    if (!/^https?:$/.test(location.protocol)) return;
    let discovered = false;
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const poll = async () => {
      try {
        if (!discovered) {
          const health = await api<{ service: string }>('/api/health', undefined, controller.signal);
          if (health?.service !== 'arborenum-native-builder' || disposed) return;
          discovered = true;
          setAvailable(true); callbacks.current.onAvailable(true);
        }
        const observedSession = sessionRef.current;
        const current = await api<Status>('/api/session', undefined, controller.signal);
        if (disposed || sessionRef.current !== observedSession) return;
        if (current) receiveBudgetStatus(current); else setStatus(current);
        if (current && !draftRef.current) {
          if (sessionRef.current !== current.session_id) {
            sessionRef.current = current.session_id; readyRef.current = false;
            callbacks.current.onConnect(current.session_id);
          }
          if (current.ready && !readyRef.current) {
            const meta = await api<ArborEnumBuilderMeta>(`/api/meta?session_id=${current.session_id}`, undefined, controller.signal);
            if (!disposed && !draftRef.current && meta && sessionRef.current === current.session_id) {
              readyRef.current = true; callbacks.current.onReady(current.session_id, meta);
              setError('');
            }
          }
          if (current.error) setError(current.error);
        }
      } catch (e) {
        if (!disposed && (sessionRef.current || import.meta.env?.VITE_BROWSER_ENGINE === '1')) { setError(e instanceof Error ? e.message : 'Lost connection to the native service.'); }
      } finally { if (!disposed && discovered) timer = setTimeout(poll, 500); }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); controller.abort(); };
  }, []);
  if (!available) return error ? <p className="upload-error live-error" role="alert">{error}</p> : null;
  const running = status && !finished(status);
  const launch = async () => {
    if (!rows) return;
    setBusy(true); setError('');
    try {
      const dataset = toDataset(rows, target, settings.task, settings.task === 'logistic' ? settings.base_logit_column : '');
      draftRef.current = true;
      onPrepare();
      const current = await api<Status>('/api/session', { ...dataset, task: settings.task, settings: nativeTrainingSettings(settings) });
      if (current) {
        sessionRef.current = current.session_id; readyRef.current = false;
        draftRef.current = false;
        setStatus(current); onClose();
        callbacks.current.onConnect(current.session_id);
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not launch enumeration.'); }
    finally { setBusy(false); }
  };
  return <div className="live-enumeration">
    {status && <>
      <span className="live-progress" role="status">{status.stop_requested && !finished(status) ? 'Stopping…' : status.phase} · {Math.floor(status.elapsed_seconds)}s{!status.ready && ' · waiting for first feasible tree'}</span>
      {status.ready && status.sample_count > 0 && <BudgetControl key={status.session_id} status={status} onStatus={receiveBudgetStatus}/>}
      <button className="ghost-button" disabled={querying || !status.ready || !canRefresh} onClick={onRefresh}><RefreshCw size={15} className={querying ? 'live-spin' : ''} /> {querying ? 'Updating options…' : 'Update options'}</button>
      {running && <button className="ghost-button" disabled={status.stop_requested} onClick={async () => {
        try { const current = await api<Status>(`/api/stop?session_id=${status.session_id}`, {}); if (current) setStatus(current); }
        catch (e) { setError(String(e)); }
      }}><Square size={14} /> Stop</button>}
    </>}
    {error && <p className="upload-error live-error" role="alert">{error}</p>}
    {open && <div className="live-overlay" onClick={() => !busy && onClose()}>
      <section ref={dialog} className="live-dialog" role="dialog" aria-modal="true" aria-labelledby="live-title" onClick={e => e.stopPropagation()} onKeyDown={event => {
        if (event.key === 'Escape' && !busy) { event.stopPropagation(); onClose(); }
        if (event.key !== 'Tab') return;
        const items = [...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), summary')].filter(item => item.getClientRects().length > 0);
        const first = items[0], last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
        <button className="ghost-button live-close" aria-label="Close enumeration setup" disabled={busy} onClick={() => onClose()}><X size={18}/></button>
        <div className="dialog-eyebrow"><Table2 size={16} /> DATASET IMPORT</div>
        <h2 id="live-title">Explore the Rashomon set as it grows.</h2>
        <p>Choose a CSV, target column, and classification, regression or logistic loss task. True/False values become 1/0; other text categories become named binary indicators.</p>
        <label className="live-file">Dataset CSV<input type="file" accept=".csv,text/csv" disabled={busy} onChange={async e => {
          const file = e.target.files?.[0]; if (!file) return;
          const sequence = ++fileRead.current;
          draftRef.current = true;
          onPrepare(); setRows(null); setFilename(file.name); setTarget(''); setError('');
          try {
            const parsed = parseCsv(await file.text());
            if (sequence !== fileRead.current) return;
            setRows(parsed); setTarget(parsed[0].includes('label') ? 'label' : parsed[0][parsed[0].length - 1]);
          } catch (e) { if (sequence === fileRead.current) setError(String(e)); }
        }}/></label>
        {rows && <><p>{filename} · {(rows.length - 1).toLocaleString()} rows · {rows[0].length - 1} features</p><label>Target column<select aria-label="Target column" value={target} onChange={e => setTarget(e.target.value)}>{rows[0].map(name => <option key={name}>{name}</option>)}</select></label></>}
        <TrainingFields value={settings} onChange={setSettings}/>
        {settingsError && <p role="alert" className="upload-error">{settingsError}</p>}
        {running && <p>Stop the current enumeration before starting another dataset.</p>}
        {error && <p role="alert" className="upload-error">{error}</p>}
        <button className="primary-button" disabled={!rows || busy || !!running || !!settingsError} onClick={() => void launch()}><Play size={16}/> {busy ? 'Starting…' : 'Start ArborEnum'}</button>
      </section>
    </div>}
  </div>;
}
