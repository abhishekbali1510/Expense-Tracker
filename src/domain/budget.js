/** Monthly budget and bank calculations. Pure functions: no React, storage or network. */
import { BANKS, getBank } from '../config/banks';
import { BUCKET_DEFINITIONS } from '../config/budgetConfig';
import { DEFAULT_PERCENTAGES } from '../config/defaults';
import { monthKeyToIndex, normalizeMonthKey } from '../utils/helpers';
import { isSection, rowsOfMonth } from './transactions';

/**
 * @typedef {import('../types').Transaction} Transaction
 * @typedef {import('../types').MonthConfig} MonthConfig
 */

const amountOf = (tx) => Number(tx.amount) || 0;

/**
 * Whether a P2P entry counts against the Savings budget. Only banks with `p2pUsesSavings`
 * do, unless the entry opts out or is an opening balance.
 *
 * @param {Transaction} tx
 */
export function usesSavings(tx) {
  if (!getBank(tx.bankAccount)?.p2pUsesSavings) return false;
  if (tx.budgetImpact === 'none') return false;
  if (tx.budgetImpact === 'savings') return true;
  return tx.kind !== 'opening';
}

/**
 * Per budget: Remaining = Allocated + Carry − Spent
 *
 * @param {MonthConfig} config
 * @param {Transaction[]} rows - Entries of that month
 */
export function computeSectionMetrics(config, rows) {
  const metrics = {};
  BUCKET_DEFINITIONS.forEach((def) => {
    const { key } = def;
    const percent = config.percentages?.[key] ?? DEFAULT_PERCENTAGES[key];
    const allocated = Math.round(((config.monthlyBase || 0) * percent) / 100);
    const prevCarry = config.prevCarries?.[key] ?? 0;
    const transactions = rows.filter(
      (tx) =>
        isSection(tx, key) || (key === 'savings' && isSection(tx, 'p2p') && usesSavings(tx))
    );
    const spent = transactions.reduce(
      (sum, tx) => (tx.flow === 'in' ? sum - amountOf(tx) : sum + amountOf(tx)),
      0
    );
    metrics[key] = {
      ...def,
      percent,
      allocated,
      prevCarry,
      spent,
      remaining: allocated + prevCarry - spent,
      transactions,
    };
  });
  return metrics;
}

/**
 * Per bank: Balance = Starting balance + Carry + Income (income bank only) ± entries
 *
 * @param {MonthConfig} config
 * @param {Transaction[]} rows - Entries of that month
 */
export function computeBankBalances(config, rows) {
  return Object.fromEntries(
    BANKS.map((bank) => {
      const startingBalance = Number(config.banks?.[bank.key]?.balance) || 0;
      const prevCarry = Number(config.banks?.[bank.key]?.prevCarry) || 0;
      const income = bank.receivesIncome ? Number(config.monthlyBase) || 0 : 0;
      const balance = rows
        .filter((tx) => getBank(tx.bankAccount) === bank)
        .reduce(
          (sum, tx) => (tx.flow === 'in' ? sum + amountOf(tx) : sum - amountOf(tx)),
          startingBalance + prevCarry + income
        );
      return [bank.key, { ...bank, balance, prevCarry, startingBalance, income }];
    })
  );
}

/**
 * Closing figures of a month, which are the next month's carry-forwards.
 *
 * @param {MonthConfig} config
 * @param {Transaction[]} rows - Entries of that month
 */
export function computeMonthClosing(config, rows) {
  const sections = computeSectionMetrics(config, rows);
  const banks = computeBankBalances(config, rows);
  return {
    prevCarries: /** @type {MonthConfig['prevCarries']} */ (
      Object.fromEntries(Object.entries(sections).map(([key, s]) => [key, s.remaining]))
    ),
    /** @type {Record<string, number>} */
    banks: Object.fromEntries(Object.entries(banks).map(([key, b]) => [key, b.balance])),
  };
}

/**
 * Month configs with automatic carry-forwards: every month that has an earlier month opens
 * with that month's closing figures, oldest first, so a change anywhere flows through to all
 * later months. The first month keeps its saved carries, since there is nothing before it.
 *
 * Nothing is written back: the carries saved in the sheet are only used for the first month,
 * and as a stand-in until every month's entries are loaded (`isLedgerComplete`).
 * Automatic months are marked with `carryFrom` (the month the figures come from).
 *
 * @param {Record<string, MonthConfig>} configs
 * @param {Transaction[]} transactions
 * @param {boolean} isLedgerComplete
 */
export function withAutoCarries(configs, transactions, isLedgerComplete) {
  const result = { ...configs };
  Object.keys(configs)
    .filter((k) => monthKeyToIndex(k) !== null)
    .sort((a, b) => monthKeyToIndex(a) - monthKeyToIndex(b))
    .forEach((key, i, keys) => {
      if (i === 0) return;
      const carryFrom = keys[i - 1];
      const config = configs[key];
      if (!isLedgerComplete) {
        result[key] = { ...config, carryFrom };
        return;
      }
      const closing = computeMonthClosing(result[carryFrom], rowsOfMonth(transactions, carryFrom));
      result[key] = {
        ...config,
        carryFrom,
        prevCarries: closing.prevCarries,
        banks: Object.fromEntries(
          BANKS.map((b) => [
            b.key,
            { balance: 0, ...config.banks?.[b.key], prevCarry: closing.banks[b.key] },
          ])
        ),
      };
    });
  return result;
}

/**
 * Key configs by their canonical month name.
 *
 * @param {Record<string, any>} rawConfigs
 * @returns {Record<string, MonthConfig>}
 */
export function normalizeConfigsMap(rawConfigs) {
  /** @type {Record<string, MonthConfig>} */
  const normalized = {};
  for (const [k, v] of Object.entries(rawConfigs || {})) {
    const key = normalizeMonthKey(v?.name || k);
    if (key) normalized[key] = { ...v, name: key };
  }
  return normalized;
}
