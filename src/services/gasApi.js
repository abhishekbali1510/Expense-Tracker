/**
 * Google Apps Script Web App API Service
 *
 * Communicates with the serverless Google Sheets backend using REST/JSON payloads
 * formatted for the human-readable ledger columns:
 * Row ID | Date | Section | Description | Bank Account | Amount | Flow | Person | Budget Impact
 *
 * Every request carries the per-device access key (see getApiToken). The backend rejects
 * requests without a valid key with `{ code: 'UNAUTHORIZED' }`, surfaced here as
 * `{ success: false, authRequired: true }`.
 */
import { LS_KEYS } from '../config/constants';
import { DEFAULT_BANK, DEFAULT_SECTION } from '../config/defaults';
import { OPENING_IMPACT } from '../domain/transactions';

const GAS_URL = import.meta.env.VITE_GAS_WEBAPP_URL || '';

/** True when a real Apps Script URL is configured (otherwise the app runs local-only). */
export const isBackendConfigured = Boolean(GAS_URL) && !GAS_URL.includes('YOUR_DEPLOYMENT_ID');

// ── Access key (stored per device, never bundled into the build) ──
export function getApiToken() {
  try {
    return localStorage.getItem(LS_KEYS.API_TOKEN) || '';
  } catch {
    return '';
  }
}

export function setApiToken(token) {
  try {
    if (token) localStorage.setItem(LS_KEYS.API_TOKEN, token);
    else localStorage.removeItem(LS_KEYS.API_TOKEN);
  } catch {
    // Storage unavailable: the key lives only for this session's requests
  }
}

const AUTH_REQUIRED = Object.freeze({
  success: false,
  authRequired: true,
  error: 'Access key required',
});

function normalizeResponse(data) {
  if (data && data.code === 'UNAUTHORIZED') {
    return { ...data, success: false, authRequired: true };
  }
  return { success: true, ...data };
}

/**
 * Format a transaction row into the standardized Google Sheet ledger structure.
 *
 * @param {object} item
 * @returns {object} Standardized row payload
 */
export function formatRowForSheet(item) {
  return {
    rowId: item.id || `row_${Date.now()}`,
    date: item.date || '',
    section: item.section || DEFAULT_SECTION,
    description: item.description || '',
    bankAccount: item.bankAccount || DEFAULT_BANK,
    amount: Number(item.amount) || 0,
    flow: item.flow || 'out', // 'in' or 'out' for P2P
    person: item.person || '',
    // Opening balances are marked in this column (see normalizeTransaction)
    budgetImpact:
      item.kind === 'opening' && item.budgetImpact !== 'savings'
        ? OPENING_IMPACT
        : item.budgetImpact || '',
  };
}

/**
 * Execute a POST request against the Google Apps Script Web App.
 * Uses Content-Type: text/plain;charset=utf-8 (no CORS preflight) and redirect: "follow".
 *
 * @param {string} action
 * @param {object} payload - Action-specific payload
 * @param {string} [tokenOverride] - Key to use instead of the stored one
 * @returns {Promise<{success: boolean, authRequired?: boolean, offline?: boolean, network?: boolean, message?: string, error?: string}>}
 */
export async function postToGAS(action, payload = {}, tokenOverride) {
  if (!isBackendConfigured) {
    return {
      success: true,
      offline: true,
      message: 'Saved locally. Google Apps Script Web App URL not configured yet.',
    };
  }

  const token = tokenOverride ?? getApiToken();
  if (!token) return AUTH_REQUIRED;

  try {
    const res = await fetch(GAS_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action,
        token,
        timestamp: new Date().toISOString(),
        ...payload,
      }),
    });

    if (!res.ok) {
      throw new Error(`HTTP Error from GAS: ${res.status} ${res.statusText}`);
    }

    return normalizeResponse(await res.json());
  } catch (err) {
    console.warn(`[GAS Sync Warning] Failed to reach Google Sheets (${action}):`, err);
    return {
      success: false,
      network: true,
      error: err.message,
    };
  }
}

/**
 * Execute a GET request against the Apps Script Web App.
 *
 * @param {object} params - Query parameters (action, sheetName, …)
 * @param {object} emptyResult - Shape returned for local-only mode and on failure
 * @param {string} [tokenOverride]
 */
async function getFromGAS(params, emptyResult, tokenOverride) {
  if (!isBackendConfigured) {
    return { success: true, offline: true, ...emptyResult };
  }

  const token = tokenOverride ?? getApiToken();
  if (!token) return { ...emptyResult, ...AUTH_REQUIRED };

  try {
    const url = new URL(GAS_URL);
    Object.entries({ ...params, token }).forEach(([k, v]) => url.searchParams.set(k, v));

    const res = await fetch(url.toString(), {
      method: 'GET',
      redirect: 'follow',
      cache: 'no-store',
    });

    if (!res.ok) throw new Error(`GAS GET ${params.action} failed: ${res.status}`);
    return { ...emptyResult, ...normalizeResponse(await res.json()) };
  } catch (err) {
    console.warn(`[GAS Fetch Warning] ${params.action} failed:`, err);
    return { ...emptyResult, success: false, network: true, error: err.message };
  }
}

/**
 * Insert or replace an expense row (by Row ID) in a monthly sheet tab (e.g., "Nov-2026").
 * Idempotent on the server, so it is safe to retry.
 *
 * @param {string} tabName - Target sheet tab name (e.g. "Nov-2026")
 * @param {object} expense - Transaction item
 */
export async function upsertExpenseToSheet(tabName, expense) {
  return postToGAS('upsertExpense', {
    sheetName: tabName,
    row: formatRowForSheet(expense),
  });
}

/**
 * Remove an expense row from a sheet tab by its Row ID (idempotent on the server).
 *
 * @param {string} tabName
 * @param {string} rowId
 */
export async function deleteExpenseFromSheet(tabName, rowId) {
  return postToGAS('deleteExpense', {
    sheetName: tabName,
    rowId,
  });
}

// Set once the deployed script turns out to be older than `getSnapshot`
let lacksSnapshot = false;

/**
 * Fetch everything the app shows in one request: month configs, people and every entry.
 *
 * @param {string} [knownRev] - `rev` of the copy already held. If nothing changed since, the
 *   answer is just `{ success: true, unchanged: true }`.
 * @returns {Promise<object>} `{ success, rev?, unchanged?, configs?, people?, rows? }`. `rows` is
 *   present only if every month could be read, since carry-forwards need the full ledger.
 */
export async function fetchSnapshot(knownRev) {
  if (!lacksSnapshot) {
    const params = { action: 'getSnapshot' };
    if (knownRev) params.rev = knownRev;
    const res = await getFromGAS(params, {});
    if (res.error !== 'Unknown GET action') return res;
    lacksSnapshot = true;
  }

  // Script deployed before `getSnapshot` existed: read month by month, plus `getAllP2P` for
  // rows in tabs without a config
  const cfgRes = await fetchAllConfigs();
  if (!cfgRes.success) return { ...cfgRes, configs: undefined };
  const { configs, people } = cfgRes;
  const [p2pRes, ...monthResults] = await Promise.all([
    getFromGAS({ action: 'getAllP2P' }, { rows: [] }),
    ...Object.keys(configs).map((m) =>
      getFromGAS({ action: 'getExpenses', sheetName: m }, { rows: [] })
    ),
  ]);
  const failed = [p2pRes, ...monthResults].find((r) => !r.success);
  if (failed) return { ...failed, configs, people, rows: undefined };
  const rows = monthResults.flatMap((r) => r.rows);
  const seen = new Set(rows.map((r) => r.id));
  return {
    success: true,
    configs,
    people,
    rows: [...rows, ...p2pRes.rows.filter((r) => !seen.has(r.id))],
  };
}

/**
 * Fetch all monthly configurations from the "Config" sheet tab (doGet).
 *
 * @param {string} [tokenOverride] - Used to validate a newly entered access key
 */
export function fetchAllConfigs(tokenOverride) {
  return getFromGAS({ action: 'getConfigs' }, { configs: {}, people: [] }, tokenOverride);
}

/**
 * Save or update a month's configuration in the "Config" sheet tab (doPost).
 *
 * @param {object} config - Month config object
 */
export async function saveMonthConfig(config) {
  return postToGAS('saveConfig', { config });
}

/**
 * Save the P2P people list inside the "Config" sheet tab (doPost).
 *
 * @param {string[]} people - Full list, used if the sheet has no list yet (or by older scripts)
 * @param {Array<{add?: string, remove?: string}>} [changes] - What changed on this device. The
 *   server applies these to the list in the sheet, keeping names added by other devices.
 */
export async function savePeopleConfig(people, changes) {
  return postToGAS('savePeople', { people, changes });
}
