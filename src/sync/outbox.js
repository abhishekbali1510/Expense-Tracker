/**
 * Outbox: a persistent queue of writes that have not yet reached Google Sheets.
 *
 * - Every local mutation is enqueued here first and stored in localStorage, so a write
 *   survives network failures, Apps Script errors, closed tabs and reloads.
 * - Ops are sent one at a time, in order. A failed op stays at the head of the queue
 *   and is retried with backoff (and on `online` / focus), never dropped.
 * - The server endpoints are idempotent (upsert by Row ID, delete-if-present), so
 *   retrying after a lost response cannot create duplicates.
 * - refreshFromSheet overlays pending ops on top of fetched data (overlayPendingRows),
 *   so a background refresh can no longer wipe a change that is still waiting to sync.
 *
 * Op shapes:
 *   { type: 'upsertExpense', sheetName, tx }       – full local transaction record
 *   { type: 'deleteExpense', sheetName, rowId }
 *   { type: 'saveConfig',    config }
 *   { type: 'savePeople',    people }
 */
import { LS_KEYS } from '../config/constants';
import { readJSON, isPlainObject } from '../utils/storage';
import {
  upsertExpenseToSheet,
  deleteExpenseFromSheet,
  saveMonthConfig,
  savePeopleConfig,
} from '../services/gasApi';

const RETRY_DELAYS_MS = [3000, 10000, 30000, 60000];

const isValidOp = (op) =>
  isPlainObject(op) &&
  Boolean(op.id) &&
  ((op.type === 'upsertExpense' && isPlainObject(op.tx)) ||
    (op.type === 'deleteExpense' && Boolean(op.rowId)) ||
    (op.type === 'saveConfig' && isPlainObject(op.config)) ||
    (op.type === 'savePeople' && Array.isArray(op.people)));

function loadQueue() {
  const saved = readJSON(LS_KEYS.OUTBOX, [], Array.isArray);
  return saved.filter(isValidOp);
}

let queue = loadQueue();
let inFlightId = null;
let flushing = false;
let lastError = null;
let authBlocked = false;
let lastWriteAt = 0;
let retryTimer = null;
let retryAttempt = 0;
const listeners = new Set();

let snapshot = buildSnapshot();

function buildSnapshot() {
  return {
    pending: queue.length,
    flushing,
    lastError,
    authBlocked,
  };
}

function persist() {
  try {
    localStorage.setItem(LS_KEYS.OUTBOX, JSON.stringify(queue));
  } catch (err) {
    console.error('[Outbox] Failed to persist queue:', err);
  }
}

function notify() {
  snapshot = buildSnapshot();
  listeners.forEach((fn) => fn());
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getSnapshot() {
  return snapshot;
}

export function getPendingOps() {
  return queue;
}

/** Timestamp of the last local write or successful server write (for stale-GET detection). */
export function getLastWriteAt() {
  return lastWriteAt;
}

/** Same P2P person: case and surrounding spaces are ignored. */
export const samePerson = (a, b) =>
  String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

const sameSheet = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

function makeId() {
  return `op_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Add an op to the queue, coalescing with pending ops for the same target.
 * The op currently in flight is never modified.
 */
export function enqueue(op) {
  const isPending = (o) => o.id !== inFlightId;
  let next = queue;

  if (op.type === 'upsertExpense') {
    const idx = next.findIndex(
      (o) =>
        isPending(o) &&
        o.type === 'upsertExpense' &&
        o.tx.id === op.tx.id &&
        sameSheet(o.sheetName, op.sheetName)
    );
    if (idx !== -1) {
      next = next.map((o, i) => (i === idx ? { ...o, tx: op.tx } : o));
    } else {
      next = [...next, { ...op, id: makeId(), createdAt: Date.now() }];
    }
  } else if (op.type === 'deleteExpense') {
    // Any pending upsert of this row is superseded by the delete
    next = next.filter(
      (o) =>
        !(
          isPending(o) &&
          o.type === 'upsertExpense' &&
          o.tx.id === op.rowId &&
          sameSheet(o.sheetName, op.sheetName)
        )
    );
    next = [...next, { ...op, id: makeId(), createdAt: Date.now() }];
  } else if (op.type === 'saveConfig') {
    next = next.filter(
      (o) => !(isPending(o) && o.type === 'saveConfig' && sameSheet(o.config.name, op.config.name))
    );
    next = [...next, { ...op, id: makeId(), createdAt: Date.now() }];
  } else if (op.type === 'savePeople') {
    // Keep every add/remove, since the server applies them one by one
    const merge = (o) => isPending(o) && o.type === 'savePeople' && Array.isArray(o.changes);
    const changes = [...next.filter(merge).flatMap((o) => o.changes), ...op.changes];
    next = next.filter((o) => !merge(o));
    next = [...next, { ...op, changes, id: makeId(), createdAt: Date.now() }];
  } else {
    throw new Error(`Unknown outbox op type: ${op.type}`);
  }

  queue = next;
  lastWriteAt = Date.now();
  persist();
  notify();
  flush();
}

function sendOp(op) {
  switch (op.type) {
    case 'upsertExpense':
      return upsertExpenseToSheet(op.sheetName, op.tx);
    case 'deleteExpense':
      return deleteExpenseFromSheet(op.sheetName, op.rowId);
    case 'saveConfig':
      return saveMonthConfig(op.config);
    case 'savePeople':
      return savePeopleConfig(op.people, op.changes);
    default:
      return Promise.resolve({ success: false, error: `Unknown op type ${op.type}` });
  }
}

function scheduleRetry() {
  if (retryTimer || queue.length === 0 || authBlocked) return;
  const delay = RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)];
  retryAttempt += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    flush();
  }, delay);
}

/** Send queued ops in order until the queue is empty or an op fails. */
export async function flush() {
  if (flushing || queue.length === 0 || authBlocked) return;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  flushing = true;
  notify();

  try {
    while (queue.length > 0) {
      const op = queue[0];
      inFlightId = op.id;
      let res;
      try {
        res = await sendOp(op);
      } catch (err) {
        res = { success: false, error: err.message };
      }
      inFlightId = null;

      if (res.success) {
        queue = queue.filter((o) => o.id !== op.id);
        lastWriteAt = Date.now();
        lastError = null;
        retryAttempt = 0;
        persist();
        notify();
        continue;
      }

      if (res.authRequired) {
        authBlocked = true;
        lastError = res.error || 'Access key required';
      } else {
        lastError = res.error || 'Sync failed';
      }
      break;
    }
  } finally {
    inFlightId = null;
    flushing = false;
    notify();
    scheduleRetry();
  }
}

/** Retry now (manual "Retry" button, coming back online, or a new access key). */
export function retryNow() {
  authBlocked = false;
  retryAttempt = 0;
  notify();
  flush();
}

if (typeof window !== 'undefined') {
  flush(); // send anything left over from the last session
  window.addEventListener('online', retryNow);
  window.addEventListener('focus', () => {
    if (queue.length > 0 && !flushing) flush();
  });
}

/**
 * Apply pending expense ops on top of rows fetched from the sheet, so rows that are
 * still waiting to sync are neither lost nor resurrected by a refresh. Rows are matched by
 * ID and month, because an entry moving between months is an upsert plus a delete of one ID.
 *
 * @param {Array} rows - Rows fetched from the server (already normalized)
 */
export function overlayPendingRows(rows) {
  let result = rows;
  for (const op of queue) {
    if (op.type === 'upsertExpense') {
      const isRow = (r) => r.id === op.tx.id && sameSheet(r.month, op.sheetName);
      result = result.some(isRow)
        ? result.map((r) => (isRow(r) ? op.tx : r))
        : [op.tx, ...result];
    } else if (op.type === 'deleteExpense') {
      result = result.filter((r) => !(r.id === op.rowId && sameSheet(r.month, op.sheetName)));
    }
  }
  return result;
}

/** Latest pending config per month name (lower-cased key). */
export function getPendingConfigs() {
  const map = {};
  queue.forEach((o) => {
    if (o.type === 'saveConfig') map[String(o.config.name).toLowerCase()] = o.config;
  });
  return map;
}

/** The server's people list with adds/removes that are still waiting to sync applied on top. */
export function overlayPendingPeople(serverPeople) {
  return queue
    .filter((o) => o.type === 'savePeople')
    .reduce((list, op) => {
      // Queued by an older app version: holds the full list only
      if (!Array.isArray(op.changes)) return op.people;
      return op.changes.reduce((acc, c) => {
        if (c.remove) return acc.filter((p) => !samePerson(p, c.remove));
        return acc.some((p) => samePerson(p, c.add)) ? acc : [...acc, c.add];
      }, list);
    }, serverPeople);
}

export { sameSheet };
