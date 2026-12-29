import { getBank } from '../config/banks';
import { sortTransactionsDesc } from '../utils/helpers';
import { isSection } from './transactions';

/**
 * Same P2P person: case and surrounding spaces are ignored.
 *
 * @param {string} [a]
 * @param {string} [b]
 */
export const samePerson = (a, b) =>
  String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * Drop blanks and bank names (legacy transfers stored the other bank as the person).
 *
 * @param {any} list
 * @returns {string[]}
 */
export const cleanPeopleList = (list) =>
  (Array.isArray(list) ? list : []).filter((p) => typeof p === 'string' && p && !getBank(p));

/**
 * What each person owes. `net` > 0: they owe you. `net` < 0: you owe them.
 *
 * @param {string[]} people
 * @param {import('../types').Transaction[]} transactions
 * @param {string} activeMonth - Used to sort rows that have no month
 */
export function computePeopleMetrics(people, transactions, activeMonth) {
  const p2pRows = transactions.filter((tx) => isSection(tx, 'p2p'));

  return Object.fromEntries(
    people.map((name) => {
      const rows = p2pRows.filter((tx) => samePerson(tx.person, name));
      const total = (flow) =>
        rows
          .filter((tx) => tx.flow === flow)
          .reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
      const inflow = total('in');
      const outflow = total('out');
      return [
        name,
        {
          name,
          transactions: sortTransactionsDesc(rows, activeMonth),
          inflow,
          outflow,
          net: outflow - inflow,
          count: rows.length,
        },
      ];
    })
  );
}
