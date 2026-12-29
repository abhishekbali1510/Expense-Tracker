/**
 * The bank accounts used by the app. This list is the only place banks are defined.
 *
 * To add one, append an entry here. Its balance and carry get their own columns in the
 * sheet's Config tab the next time a month's settings are saved.
 *
 * @type {import('../types').Bank[]}
 */
export const BANKS = [
  {
    key: 'HDFC', // stored in the sheet's "Bank Account" column, so don't change it later
    name: 'HDFC Bank',
    subtitle: 'Primary & Invest',
    description: 'Primary salary & investments account',
    receivesIncome: true, // the monthly base income is credited here
    p2pUsesSavings: true, // P2P from this bank counts against the Savings budget
    colors: {
      text: 'text-blue-600 dark:text-blue-400',
      dot: 'bg-blue-500 dark:bg-blue-400',
      badge: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20',
      card: 'border-blue-200 dark:border-blue-500/20 from-blue-50 dark:from-blue-950/40 hover:border-blue-400 dark:hover:border-blue-500',
    },
  },
  {
    key: 'SBI',
    name: 'SBI Bank',
    subtitle: 'Daily UPI & Stocks',
    description: 'Daily UPI & stocks account',
    receivesIncome: false,
    p2pUsesSavings: false,
    colors: {
      text: 'text-cyan-600 dark:text-cyan-400',
      dot: 'bg-cyan-500 dark:bg-cyan-400',
      badge: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20',
      card: 'border-cyan-200 dark:border-cyan-500/20 from-cyan-50 dark:from-cyan-950/40 hover:border-cyan-400 dark:hover:border-cyan-500',
    },
  },
];

export const BANK_KEYS = BANKS.map((b) => b.key);

/** "Bank" of entries that touch no account */
export const NO_BANK = 'None';

/**
 * Find a bank by its key (case and surrounding spaces ignored).
 *
 * @param {string} [key]
 */
export function getBank(key) {
  const wanted = String(key || '').trim().toUpperCase();
  return BANKS.find((b) => b.key.toUpperCase() === wanted);
}
