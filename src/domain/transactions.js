import { formatDisplayDate } from '../utils/helpers';

/** @typedef {import('../types').Transaction} Transaction */

export const OPENING_BALANCE_LABEL = 'Previous / Opening Balance';

/** Budget Impact cell value that marks an opening balance in the sheet */
export const OPENING_IMPACT = 'opening';

/**
 * Same monthly tab, ignoring case.
 *
 * @param {string} [a]
 * @param {string} [b]
 */
export const sameSheet = (a, b) =>
  String(a || '').toLowerCase() === String(b || '').toLowerCase();

/**
 * Same section, ignoring case.
 *
 * @param {Partial<Transaction> | null | undefined} tx
 * @param {string} section
 */
export const isSection = (tx, section) =>
  String(tx?.section || '').trim().toLowerCase() === section;

/**
 * @param {Transaction[]} transactions
 * @param {string} month
 */
export const rowsOfMonth = (transactions, month) =>
  transactions.filter((tx) => sameSheet(tx.month, month));

/**
 * Bring a row from the sheet or local storage into the app's shape.
 *
 * Opening balances are marked in the Budget Impact column. Rows saved before that marker
 * existed are recognised by their description, and only here.
 *
 * @param {any} row
 * @returns {Transaction}
 */
export function normalizeTransaction(row) {
  const tx = { ...row, date: formatDisplayDate(row.date) };
  if (tx.budgetImpact === OPENING_IMPACT) {
    tx.kind = 'opening';
    tx.budgetImpact = 'none';
  } else if (isSection(tx, 'p2p') && tx.description === OPENING_BALANCE_LABEL) {
    tx.kind = 'opening';
  }
  return tx;
}
