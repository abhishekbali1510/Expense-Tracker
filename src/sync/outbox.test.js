import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  upsertExpenseToSheet: vi.fn(),
  deleteExpenseFromSheet: vi.fn(),
  saveMonthConfig: vi.fn(),
  savePeopleConfig: vi.fn(),
}));
vi.mock('../services/gasApi', () => api);

const KEY = 'et_outbox_v1';
const ok = { success: true };
const fail = { success: false, error: 'offline' };
const tick = () => vi.advanceTimersByTimeAsync(0);
const add = (id, amount = 1, sheetName = 'Nov-2026') => ({
  type: 'upsertExpense', sheetName, tx: { id, amount, month: sheetName },
});
const del = (rowId, sheetName = 'Nov-2026') => ({ type: 'deleteExpense', sheetName, rowId });
const person = (name) => ({ type: 'savePeople', people: [name], changes: [{ add: name }] });

let store;
const saved = () => JSON.parse(store[KEY] || '[]');
/** Load the module fresh, as when the app opens */
const openApp = async () => {
  vi.resetModules();
  return import('./outbox');
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllTimers(); // retries left over from the previous test
  store = {};
  vi.stubGlobal('localStorage', {
    getItem: (k) => store[k] ?? null,
    setItem: (k, v) => (store[k] = v),
  });
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue(ok));
});

describe('sending', () => {
  it('sends in order and empties the queue', async () => {
    const outbox = await openApp();
    outbox.enqueue(add('a'));
    outbox.enqueue(del('b'));
    await tick();
    expect(api.upsertExpenseToSheet).toHaveBeenCalledWith('Nov-2026', expect.objectContaining({ id: 'a' }));
    expect(api.upsertExpenseToSheet.mock.invocationCallOrder[0]).toBeLessThan(api.deleteExpenseFromSheet.mock.invocationCallOrder[0]);
    expect(outbox.getSnapshot().pending).toBe(0);
    expect(saved()).toEqual([]);
  });

  it('keeps a failed write, blocks later ones, and retries with backoff', async () => {
    api.upsertExpenseToSheet.mockResolvedValueOnce(fail).mockResolvedValueOnce(fail);
    const outbox = await openApp();
    outbox.enqueue(add('a'));
    await tick();
    expect(outbox.getSnapshot()).toMatchObject({ pending: 1, lastError: 'offline' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.upsertExpenseToSheet).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(9999);
    expect(api.upsertExpenseToSheet).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(outbox.getSnapshot()).toMatchObject({ pending: 0, lastError: null });
  });

  it('treats a thrown error as a failed write', async () => {
    api.upsertExpenseToSheet.mockRejectedValueOnce(new Error('boom'));
    const outbox = await openApp();
    outbox.enqueue(add('a'));
    await tick();
    expect(outbox.getSnapshot()).toMatchObject({ pending: 1, lastError: 'boom' });
  });

  it('pauses without a valid key until told to retry', async () => {
    api.upsertExpenseToSheet.mockResolvedValueOnce({ success: false, authRequired: true });
    const outbox = await openApp();
    outbox.enqueue(add('a'));
    await vi.advanceTimersByTimeAsync(120000);
    expect(api.upsertExpenseToSheet).toHaveBeenCalledTimes(1);
    expect(outbox.getSnapshot().authBlocked).toBe(true);
    outbox.retryNow();
    await tick();
    expect(outbox.getSnapshot()).toMatchObject({ pending: 0, authBlocked: false });
  });

  it('sends what the last session left behind when the app opens', async () => {
    store[KEY] = JSON.stringify([{ ...add('a'), id: 'op1' }, { nonsense: true }]);
    const outbox = await openApp();
    await tick();
    expect(api.upsertExpenseToSheet).toHaveBeenCalledTimes(1);
    expect(outbox.getSnapshot().pending).toBe(0);
  });
});

describe('merging pending writes', () => {
  // The first write stays in flight, so the ones after it wait in the queue
  const openBusyApp = async () => {
    api.upsertExpenseToSheet.mockReturnValueOnce(new Promise(() => {}));
    const outbox = await openApp();
    outbox.enqueue(add('busy'));
    await tick();
    return outbox;
  };
  const waiting = () => saved().slice(1);

  it('keeps only the latest edit of a row', async () => {
    const outbox = await openBusyApp();
    outbox.enqueue(add('a', 1));
    outbox.enqueue(add('a', 2));
    expect(waiting()).toMatchObject([{ tx: { id: 'a', amount: 2 } }]);
  });

  it('never changes the write in flight', async () => {
    const outbox = await openBusyApp();
    outbox.enqueue(add('busy', 9));
    expect(saved().map((o) => o.tx.amount)).toEqual([1, 9]);
  });

  it('a delete replaces the pending edit of that row in that month only', async () => {
    const outbox = await openBusyApp();
    outbox.enqueue(add('a', 1, 'Dec-2026'));
    outbox.enqueue(add('a', 1, 'Nov-2026'));
    outbox.enqueue(del('a', 'Nov-2026'));
    expect(waiting().map((o) => [o.type, o.sheetName])).toEqual([['upsertExpense', 'Dec-2026'], ['deleteExpense', 'Nov-2026']]);
  });

  it('keeps the last settings per month, and every people change', async () => {
    const outbox = await openBusyApp();
    outbox.enqueue({ type: 'saveConfig', config: { name: 'Nov-2026', monthlyBase: 1 } });
    outbox.enqueue({ type: 'saveConfig', config: { name: 'nov-2026', monthlyBase: 2 } });
    outbox.enqueue(person('X'));
    outbox.enqueue(person('Y'));
    expect(waiting()).toMatchObject([{ config: { monthlyBase: 2 } }, { changes: [{ add: 'X' }, { add: 'Y' }] }]);
  });
});

describe('refresh while writes are pending', () => {
  beforeEach(() => Object.values(api).forEach((fn) => fn.mockResolvedValue(fail)));

  it('re-applies adds, edits and deletes', async () => {
    const outbox = await openApp();
    outbox.enqueue(add('new'));
    outbox.enqueue(add('edited', 5));
    outbox.enqueue(del('gone'));
    const server = ['edited', 'gone', 'same'].map((id) => ({ id, amount: 1, month: 'Nov-2026' }));
    const rows = outbox.overlayPendingRows(server);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.amount]))).toEqual({ new: 1, edited: 5, same: 1 });
  });

  it('shows an entry moving between months once, in its new month', async () => {
    const outbox = await openApp();
    outbox.enqueue(add('a', 1, 'Dec-2026'));
    outbox.enqueue(del('a', 'Nov-2026'));
    const rows = outbox.overlayPendingRows([{ id: 'a', amount: 1, month: 'Nov-2026' }]);
    expect(rows.map((r) => r.month)).toEqual(['Dec-2026']);
  });

  it('re-applies people changes and settings on top of the server copy', async () => {
    const outbox = await openApp();
    outbox.enqueue(person('X'));
    outbox.enqueue({ type: 'savePeople', people: [], changes: [{ remove: 'asha' }] });
    outbox.enqueue({ type: 'saveConfig', config: { name: 'Nov-2026', monthlyBase: 2 } });
    expect(outbox.overlayPendingPeople(['Asha', 'Y'])).toEqual(['Y', 'X']);
    expect(outbox.overlayPendingConfigs({ 'Nov-2026': { monthlyBase: 1 }, 'Dec-2026': {} })).toMatchObject({ 'Nov-2026': { monthlyBase: 2 }, 'Dec-2026': {} });
  });
});
