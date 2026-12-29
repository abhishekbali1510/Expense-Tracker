import { formatDisplayDate, toInputDate } from '../utils/helpers';

/** @typedef {import('../types').Transaction} Transaction */

/**
 * @param {Transaction} tx
 * @param {string} word - Lower case
 */
function matchesWord(tx, word) {
  const text = `${tx.description || ''}\n${tx.person || ''}`.toLowerCase();
  if (text.includes(word)) return true;

  // A plain number is an amount, never a date: "12" shouldn't list everything from 12-Nov
  const number = word.replace(/[₹,]/g, '');
  if (/^\d+(\.\d+)?$/.test(number)) return Number(tx.amount) === Number(number);

  // "12-nov-2026". The year comes from the month tab, since dates are stored without one.
  const year = toInputDate(tx.date, tx.month).slice(0, 4);
  const date = `${formatDisplayDate(tx.date)}-${year}`.toLowerCase();
  // With a day, the day must match exactly: "2-nov" is not 12-Nov
  if (/^\d{1,2}-/.test(word)) return date.startsWith(word.replace(/^\d-/, '0$&'));
  return date.includes(word);
}

/**
 * Entries that match every typed word, in any order. Looks at description, person, exact
 * amount and date. Capitals are ignored. A blank search returns all entries.
 *
 * @param {Transaction[]} transactions
 * @param {string} searchText
 */
export function searchTransactions(transactions, searchText) {
  const words = searchText.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return transactions;
  return transactions.filter((tx) => words.every((word) => matchesWord(tx, word)));
}
