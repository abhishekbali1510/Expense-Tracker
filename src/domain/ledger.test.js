import { describe, expect, it } from 'vitest';
import { formatRowForSheet } from '../services/gasApi';
import {
  findMonthForDate,
  findTransferPartner,
  getTransferPartnerId,
  toInputDate,
  validateNewMonthName,
} from '../utils/helpers';
import { cleanPeopleList, computePeopleMetrics } from './people';
import { normalizeTransaction } from './transactions';

const p2p = (values) => ({
  id: 'x', date: '10-Nov', month: 'Nov-2026', section: 'p2p', bankAccount: 'HDFC', amount: 100, flow: 'out', person: 'Asha', ...values,
});

describe('people', () => {
  it('net is what they owe you, matching names loosely', () => {
    const rows = [p2p({ amount: 500 }), p2p({ amount: 200, flow: 'in', person: ' asha ' }), p2p({ person: 'Ravi' }), p2p({ section: 'wants' })];
    expect(computePeopleMetrics(['Asha'], rows, 'Nov-2026').Asha).toMatchObject({ outflow: 500, inflow: 200, net: 300, count: 2 });
  });

  it('drops bank names, blanks and non-text values', () => {
    expect(cleanPeopleList(['Asha', 'hdfc', '', null, 5])).toEqual(['Asha']);
    expect(cleanPeopleList(undefined)).toEqual([]);
  });
});

describe('opening balances', () => {
  it('survive the round trip through the sheet, even with another description', () => {
    const cell = formatRowForSheet(p2p({ kind: 'opening', budgetImpact: 'none', description: 'old loan' }));
    expect(cell.budgetImpact).toBe('opening');
    expect(normalizeTransaction({ ...p2p({}), ...cell })).toMatchObject({ kind: 'opening', budgetImpact: 'none' });
  });

  it('are recognised by description in older rows', () => {
    expect(normalizeTransaction(p2p({ description: 'Previous / Opening Balance' })).kind).toBe('opening');
    expect(normalizeTransaction(p2p({ description: 'lunch' })).kind).toBeUndefined();
  });

  it('keep an explicit savings choice', () => {
    expect(formatRowForSheet(p2p({ kind: 'opening', budgetImpact: 'savings' })).budgetImpact).toBe('savings');
  });
});

describe('dates and months', () => {
  it('an entry belongs to the month of its date', () => {
    expect(findMonthForDate('2026-12-31', ['Dec-2026', 'Jan-2027'])).toEqual({ key: 'Dec-2026', exists: true });
    expect(findMonthForDate('2027-02-01', ['Jan-2027'])).toEqual({ key: 'Feb-2027', exists: false });
  });

  it('picks the year nearest to the tab', () => {
    expect(toInputDate('31-Dec', 'Jan-2027')).toBe('2026-12-31');
    expect(toInputDate('01-Jan', 'Dec-2026')).toBe('2027-01-01');
  });

  it('checks new month names', () => {
    expect(validateNewMonthName('nov-2026', [])).toEqual({ key: 'Nov-2026', error: '' });
    expect(validateNewMonthName('Nov-2026', ['Nov-2026']).error).toMatch(/already exists/);
    expect(validateNewMonthName('Foo-2026', []).error).not.toBe('');
  });
});

describe('transfer halves', () => {
  it('are linked by their IDs', () => {
    expect(getTransferPartnerId('tx_1_out_ab')).toBe('tx_1_in_ab');
    expect(getTransferPartnerId('tx_1_ab')).toBeNull();
    const other = { id: 'tx_1_in_ab' };
    expect(findTransferPartner({ id: 'tx_1_out_ab' }, [other])).toBe(other);
  });
});
