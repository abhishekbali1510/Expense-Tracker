import { describe, expect, it } from 'vitest';
import { BANKS } from '../config/banks';
import { createMonthConfig, DEFAULT_PERCENTAGES } from '../config/defaults';
import {
  computeBankBalances,
  computeMonthClosing,
  computeSectionMetrics,
  withAutoCarries,
} from './budget';

const month = (name, values) => createMonthConfig(name, { monthlyBase: 100000, ...values });
const tx = (values) => ({
  id: 'x', date: '10-Nov', month: 'Nov-2026', section: 'essentials', bankAccount: 'HDFC', amount: 100, flow: 'out', ...values,
});
const p2p = (values) => tx({ section: 'p2p', person: 'Asha', ...values });
const savingsSpent = (row) => computeSectionMetrics(month('Nov-2026'), [row]).savings.spent;

describe('budgets', () => {
  it('Remaining = Allocated + Carry − Spent', () => {
    const config = month('Nov-2026', { prevCarries: { essentials: -500, savings: 0, wants: 0, invest: 0 } });
    const { essentials } = computeSectionMetrics(config, [tx({ amount: 1000 })]);
    expect(essentials).toMatchObject({ allocated: 50000, prevCarry: -500, spent: 1000, remaining: 48500 });
  });

  it('refunds reduce Spent', () => {
    const rows = [tx({ amount: 1000 }), tx({ amount: 300, flow: 'in' })];
    expect(computeSectionMetrics(month('Nov-2026'), rows).essentials.spent).toBe(700);
  });

  it('uses the default split when a percentage is missing', () => {
    const config = { ...month('Nov-2026'), percentages: undefined };
    const metrics = computeSectionMetrics(config, []);
    Object.entries(DEFAULT_PERCENTAGES).forEach(([key, pct]) => expect(metrics[key].percent).toBe(pct));
  });

  it('transfers touch no budget', () => {
    const metrics = computeSectionMetrics(month('Nov-2026'), [tx({ section: 'transfer' })]);
    expect(Object.values(metrics).every((m) => m.spent === 0)).toBe(true);
  });
});

describe('P2P and Savings', () => {
  it.each([
    ['HDFC, given', p2p({}), 100],
    ['HDFC, received', p2p({ flow: 'in' }), -100],
    ['SBI', p2p({ bankAccount: 'SBI' }), 0],
    ['SBI, even if marked savings', p2p({ bankAccount: 'SBI', budgetImpact: 'savings' }), 0],
    ['cash', p2p({ bankAccount: 'None' }), 0],
    ['HDFC, opted out', p2p({ budgetImpact: 'none' }), 0],
    ['HDFC opening balance', p2p({ kind: 'opening' }), 0],
    ['HDFC opening balance marked savings', p2p({ kind: 'opening', budgetImpact: 'savings' }), 100],
  ])('%s', (_, row, expected) => expect(savingsSpent(row)).toBe(expected));
});

describe('bank balances', () => {
  it('adds income to HDFC only, plus starting balance, carry and entries', () => {
    const config = month('Nov-2026', { banks: { HDFC: { balance: 10, prevCarry: 5 }, SBI: { balance: 20, prevCarry: -5 } } });
    const rows = [
      tx({ amount: 1000 }),
      tx({ section: 'transfer', amount: 400 }),
      tx({ section: 'transfer', amount: 400, bankAccount: 'sbi', flow: 'in' }),
      p2p({ bankAccount: 'None', amount: 999 }),
    ];
    const banks = computeBankBalances(config, rows);
    expect(banks.HDFC.balance).toBe(100000 + 15 - 1400);
    expect(banks.SBI.balance).toBe(15 + 400);
  });

  it('covers every configured bank, including one the month has no settings for', () => {
    const extra = { key: 'ICICI', receivesIncome: false, p2pUsesSavings: false };
    BANKS.push(extra);
    try {
      const rows = [tx({ bankAccount: 'ICICI', amount: 50 })];
      const configs = { 'Nov-2026': month('Nov-2026'), 'Dec-2026': month('Dec-2026') };
      delete configs['Nov-2026'].banks.ICICI;
      expect(computeBankBalances(configs['Nov-2026'], rows).ICICI.balance).toBe(-50);
      expect(withAutoCarries(configs, rows, true)['Dec-2026'].banks.ICICI.prevCarry).toBe(-50);
    } finally {
      BANKS.pop();
    }
  });
});

describe('automatic carry-forward', () => {
  const configs = {
    'Jan-2027': month('Jan-2027'), // unsorted on purpose
    'Nov-2026': month('Nov-2026', { banks: { HDFC: { balance: 0, prevCarry: 5000 }, SBI: { balance: 0, prevCarry: 300 } } }),
    'Dec-2026': month('Dec-2026', { banks: { HDFC: { balance: 7, prevCarry: 99 }, SBI: { balance: 0, prevCarry: 99 } } }),
  };
  const rows = [tx({ amount: 1000 }), tx({ month: 'dec-2026', amount: 50, section: 'wants', bankAccount: 'SBI' })];

  it('chains through every later month', () => {
    const live = withAutoCarries(configs, rows, true);
    expect(live['Dec-2026']).toMatchObject({ carryFrom: 'Nov-2026', banks: { HDFC: { balance: 7, prevCarry: 104000 }, SBI: { prevCarry: 300 } } });
    expect(live['Jan-2027'].banks.HDFC.prevCarry).toBe(204007);
    expect(live['Jan-2027'].banks.SBI.prevCarry).toBe(250);
    expect(live['Jan-2027'].prevCarries).toEqual({ essentials: 99000, savings: 60000, wants: 19950, invest: 20000 });
  });

  it('keeps the first month as typed and leaves the input unchanged', () => {
    const before = JSON.stringify(configs);
    const live = withAutoCarries(configs, rows, true);
    expect(live['Nov-2026']).toBe(configs['Nov-2026']);
    expect(JSON.stringify(configs)).toBe(before);
  });

  it('keeps the saved carries until every month is loaded', () => {
    const live = withAutoCarries(configs, rows, false);
    expect(live['Dec-2026'].banks.HDFC.prevCarry).toBe(99);
    expect(live['Dec-2026'].carryFrom).toBe('Nov-2026');
  });

  it('closing figures match the month on screen', () => {
    const closing = computeMonthClosing(configs['Nov-2026'], [rows[0]]);
    expect(closing.banks).toEqual({ HDFC: 104000, SBI: 300 });
    expect(closing.prevCarries.essentials).toBe(49000);
  });
});
