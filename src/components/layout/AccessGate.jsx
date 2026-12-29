import { useState } from 'react';
import { useSync } from '../../hooks';

/**
 * Shown instead of the app content when the backend requires an access key and this
 * device doesn't have a valid one. The key is checked against the server before it
 * is saved (localStorage), and is never part of the deployed bundle.
 */
export default function AccessGate() {
  const { unlock, pendingCount } = useSync();
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [isChecking, setIsChecking] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setIsChecking(true);
    setError('');
    const res = await unlock(key);
    setIsChecking(false);
    if (!res.ok) setError(res.error);
  };

  return (
    <div className="w-full max-w-md mx-auto h-full flex flex-col items-center justify-center p-6">
      <form
        onSubmit={handleSubmit}
        className="w-full rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-6 sm:p-8 shadow-xl space-y-4"
      >
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-500/15 text-2xl border border-sky-500/30">
          🔒
        </div>
        <div className="text-center">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Enter Access Key</h2>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            Your Google Sheet is protected. Enter the access key set as <code>API_TOKEN</code> in
            the Apps Script project. It is stored only on this device.
          </p>
        </div>

        <div>
          <label htmlFor="access-key" className="sr-only">
            Access key
          </label>
          <input
            id="access-key"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="Access key"
            className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-white outline-none focus:border-sky-500"
          />
          {error && (
            <p role="alert" className="mt-2 text-xs font-semibold text-rose-600 dark:text-rose-400">
              {error}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={isChecking || !key.trim()}
          className="w-full rounded-xl bg-sky-500 py-3 text-xs font-bold text-slate-950 shadow-lg shadow-sky-500/20 hover:bg-sky-400 active:scale-95 transition disabled:opacity-50 disabled:active:scale-100"
        >
          {isChecking ? 'Checking…' : 'Unlock'}
        </button>

        {pendingCount > 0 && (
          <p className="text-center text-[11px] text-amber-600 dark:text-amber-400">
            {pendingCount} change{pendingCount === 1 ? '' : 's'} saved on this device will sync
            after you unlock.
          </p>
        )}
      </form>
    </div>
  );
}
