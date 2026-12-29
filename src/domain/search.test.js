import { describe, expect, it } from 'vitest';
import { searchTransactions } from './search';

const row = (id, description, amount, date, extra) => ({
  id, description, amount, date, month: 'Nov-2026', section: 'essentials', bankAccount: 'HDFC', flow: 'out', ...extra,
});
const rows = [
  row('petrol', 'Petrol', 500, '12-Nov'),
  row('bike', 'bike petrol', 1200, '02-Nov'),
  row('loan', 'dinner', 1500, '12-Nov', { section: 'p2p', person: 'Asha' }),
  row('500ml', 'Milk 500ml', 30, '20-Nov'),
  row('old', 'Cake', 12, '31-Dec', { month: 'Jan-2027' }),
];
const find = (text) => searchTransactions(rows, text).map((r) => r.id);

describe('search', () => {
  it.each([
    ['PETROL', ['petrol', 'bike']],
    ['  petrol   bike ', ['bike']], // every word, any order
    ['petorl', []], // contains, not fuzzy
    ['asha', ['loan']],
    ['500', ['petrol', '500ml']], // exact amount, or in the description
    ['petrol 500', ['petrol']],
    ['1,200', ['bike']],
    ['₹1200', ['bike']],
    ['12', ['old']], // the amount, not 12-Nov
    ['12-nov', ['petrol', 'loan']],
    ['2-Nov', ['bike']], // not 12-Nov
    ['02-nov', ['bike']],
    ['nov', ['petrol', 'bike', 'loan', '500ml']],
    ['dec-2026', ['old']],
    ['jan', []], // the entry's own date counts, not the tab it sits in
    ['(petrol', []], // no special characters
  ])('%s', (text, expected) => expect(find(text)).toEqual(expected));

  it('returns the same list when blank', () => {
    expect(searchTransactions(rows, '')).toBe(rows);
    expect(searchTransactions(rows, '   ')).toBe(rows);
  });
});
