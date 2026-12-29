import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  fetchAllConfigs,
  fetchSnapshot,
  isBackendConfigured,
  getApiToken,
  setApiToken,
} from '../services/gasApi';
import {
  subscribe as subscribeOutbox,
  getSnapshot as getOutboxSnapshot,
  getLastWriteAt,
  retryNow as retryOutbox,
} from './outbox';

// How often other devices' changes are picked up while the app stays open. Coming back to the
// app always refreshes at once. Each refresh reads the whole sheet, so keep this infrequent.
const REFRESH_INTERVAL_MS = 120000;

/**
 * 'local'   – no backend configured, data lives only on this device
 * 'locked'  – access key missing or rejected
 * 'syncing' – writes or a foreground refresh in progress
 * 'pending' – unsynced changes waiting for retry (see pendingCount / syncError)
 * 'error'   – last refresh from the sheet failed
 * 'synced'  – everything on this device is saved to the sheet
 */
function getSyncStatus(isLocked, outbox, refreshState) {
  if (!isBackendConfigured) return 'local';
  if (isLocked) return 'locked';
  if (outbox.flushing || refreshState === 'syncing') return 'syncing';
  if (outbox.pending > 0) return 'pending';
  if (refreshState === 'error') return 'error';
  return 'synced';
}

/**
 * Keeps the app in step with the sheet: decides when to refresh, guards against stale
 * results, and tracks the access key. Writes go through the outbox (outbox.js).
 *
 * @param {(snapshot: object) => void} applySnapshot - Receives `{ configs?, people?, rows? }`
 *   when the sheet changed. Must be stable (useCallback).
 */
export function useSheetSync(applySnapshot) {
  const outbox = useSyncExternalStore(subscribeOutbox, getOutboxSnapshot);
  const [refreshState, setRefreshState] = useState('idle'); // 'idle' | 'syncing' | 'ok' | 'error'
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  // Access key: required whenever a backend is configured and this device has no key yet
  const [authRequired, setAuthRequired] = useState(() => isBackendConfigured && !getApiToken());
  const isLocked = authRequired || outbox.authBlocked;

  // The sheet version this device last applied: { rev, at }
  const appliedRef = useRef({ rev: '', at: 0 });
  // The running request: { startedAt, promise }
  const inFlightRef = useRef(null);

  // Fetch everything and apply it if it changed.
  // Returns 'ok' | 'error' | 'stale' | 'locked' | 'local'.
  const loadFromSheet = useCallback(() => {
    // Startup, focus and visibility events can coincide: share one request, unless something
    // was written since it started
    const running = inFlightRef.current;
    if (running && getLastWriteAt() < running.startedAt) return running.promise;

    const startedAt = Date.now();
    const load = async () => {
      // After a local write this device no longer matches `rev`, so ask for everything
      const applied = appliedRef.current;
      const res = await fetchSnapshot(getLastWriteAt() < applied.at ? applied.rev : '');
      if (res.offline) return 'local';
      if (res.authRequired) return 'locked';
      // A write happened while this GET was in flight, so its result may predate that
      // write. Discard it; the next refresh (after the outbox drains) picks up fresh data.
      if (getLastWriteAt() > startedAt) return 'stale';
      if (res.unchanged) return 'ok';

      applySnapshot(res);
      if (res.success) appliedRef.current = { rev: res.rev || '', at: startedAt };
      return res.success ? 'ok' : 'error';
    };
    const promise = load().finally(() => {
      if (inFlightRef.current?.promise === promise) inFlightRef.current = null;
    });
    inFlightRef.current = { startedAt, promise };
    return promise;
  }, [applySnapshot]);

  // Every month is loaded at once, so switching months needs no request
  const refresh = useCallback(
    async ({ silent = false } = {}) => {
      if (!isBackendConfigured) return;
      if (!silent) setRefreshState('syncing');
      const status = await loadFromSheet();
      if (status === 'locked') {
        setAuthRequired(true);
        setRefreshState('idle');
      } else if (status === 'stale') {
        setRefreshState((s) => (s === 'syncing' ? 'idle' : s));
      } else {
        setRefreshState(status);
      }
    },
    [loadFromSheet]
  );

  // When the app opens
  useEffect(() => {
    refresh().finally(() => setIsInitialLoading(false));
  }, [refresh]);

  // Once all queued writes have reached the sheet
  const prevPendingRef = useRef(outbox.pending);
  useEffect(() => {
    if (prevPendingRef.current > 0 && outbox.pending === 0) refresh({ silent: true });
    prevPendingRef.current = outbox.pending;
  }, [outbox.pending, refresh]);

  // When coming back to the app, and regularly while it is visible
  useEffect(() => {
    const syncSilently = () => {
      if (document.visibilityState === 'visible') refresh({ silent: true });
    };
    window.addEventListener('focus', syncSilently);
    document.addEventListener('visibilitychange', syncSilently);
    const intervalId = setInterval(syncSilently, REFRESH_INTERVAL_MS);
    return () => {
      window.removeEventListener('focus', syncSilently);
      document.removeEventListener('visibilitychange', syncSilently);
      clearInterval(intervalId);
    };
  }, [refresh]);

  // Validate the access key against the server before storing it on this device
  const unlock = useCallback(
    async (rawKey) => {
      const key = String(rawKey || '').trim();
      if (!key) return { ok: false, error: 'Enter your access key.' };
      const res = await fetchAllConfigs(key);
      if (res.authRequired) {
        return {
          ok: false,
          error:
            res.error === 'Invalid access key'
              ? 'That access key is not valid.'
              : res.error || 'Access denied.',
        };
      }
      if (!res.success) {
        return { ok: false, error: 'Could not reach Google Sheets. Check your connection.' };
      }
      setApiToken(key);
      setAuthRequired(false);
      retryOutbox();
      inFlightRef.current = null; // a request sent with the old key would lock the app again
      await refresh();
      return { ok: true };
    },
    [refresh]
  );

  // Forget the access key on this device (local data and queued changes are kept)
  const lockDevice = useCallback(() => {
    setApiToken('');
    setAuthRequired(true);
  }, []);

  const retrySync = useCallback(() => {
    retryOutbox();
    refresh();
  }, [refresh]);

  const syncStatus = getSyncStatus(isLocked, outbox, refreshState);
  const { pending: pendingCount, lastError: syncError } = outbox;

  return useMemo(
    () => ({
      syncStatus,
      pendingCount,
      syncError,
      isLocked,
      isInitialLoading,
      unlock,
      lockDevice,
      retrySync,
    }),
    [syncStatus, pendingCount, syncError, isLocked, isInitialLoading, unlock, lockDevice, retrySync]
  );
}
