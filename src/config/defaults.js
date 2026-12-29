/** Default values used when something hasn't been set. The only place they are defined. */
import { BANKS } from './banks';

export const DEFAULT_SECTION = 'essentials';
export const DEFAULT_BANK = BANKS[0].key;

/** Budget split in %. Must add up to 100. */
export const DEFAULT_PERCENTAGES = Object.freeze({ essentials: 50, savings: 30, wants: 10, invest: 10 });

export const NO_CARRIES = Object.freeze({ essentials: 0, savings: 0, wants: 0, invest: 0 });

/**
 * A complete month config, with defaults for whatever isn't given.
 *
 * @param {string} name
 * @param {Partial<import('../types').MonthConfig>} [values]
 * @returns {import('../types').MonthConfig}
 */
export function createMonthConfig(name, values = {}) {
  return {
    name,
    monthlyBase: Number(values.monthlyBase) || 0,
    percentages: values.percentages || { ...DEFAULT_PERCENTAGES },
    prevCarries: values.prevCarries || { ...NO_CARRIES },
    banks:
      values.banks ||
      Object.fromEntries(BANKS.map((b) => [b.key, { balance: 0, prevCarry: 0 }])),
  };
}
