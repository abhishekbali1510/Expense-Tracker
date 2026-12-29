/**
 * Shapes of the app's data, for editor hints and checking (see jsconfig.json).
 *
 * @typedef {'essentials' | 'savings' | 'wants' | 'invest'} BucketKey
 *
 * @typedef {object} Transaction One row of a monthly tab
 * @property {string} id - Row ID. Transfer halves share a pattern: `tx_<time>_out_<rand>` / `_in_`
 * @property {string} date - Display date without a year, e.g. "12-Nov"
 * @property {string} month - Tab the row is in, e.g. "Nov-2026". Gives the year.
 * @property {string} section - A BucketKey, "p2p" or "transfer"
 * @property {string} [description]
 * @property {string} bankAccount - Bank key, or "None" for off-the-books P2P
 * @property {number} amount - Always positive; `flow` gives the direction
 * @property {'in' | 'out'} flow
 * @property {string} [person] - P2P counterparty
 * @property {'savings' | 'none' | ''} [budgetImpact] - P2P only: whether it counts against Savings
 * @property {'opening'} [kind] - "opening": a P2P balance from before the app was used
 * @property {string} [transferPairId] - Local only, not saved in the sheet
 *
 * @typedef {object} BankConfig
 * @property {number} balance - Starting balance, added on top of the carry
 * @property {number} prevCarry
 *
 * @typedef {object} MonthConfig Settings of one month
 * @property {string} name - "MMM-YYYY"
 * @property {number} monthlyBase - Monthly income
 * @property {Record<BucketKey, number>} percentages - Budget split, adds up to 100
 * @property {Record<BucketKey, number>} prevCarries
 * @property {Record<string, BankConfig>} banks - By bank key
 * @property {string} [carryFrom] - Calculated: the month the carries come from. Never saved.
 *
 * @typedef {object} Bank
 * @property {string} key
 * @property {string} name
 * @property {string} subtitle
 * @property {string} description
 * @property {boolean} receivesIncome
 * @property {boolean} p2pUsesSavings
 * @property {{ text: string, dot: string, badge: string, card: string }} colors - Tailwind classes
 *
 * @typedef {{ add?: string, remove?: string }} PeopleChange
 */
export {};
