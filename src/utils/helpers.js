/**
 * Shared utility helpers for currency formatting, date manipulation, and ID generation.
 */

/**
 * Format a number into Indian Rupee format (e.g., ₹1,42,900 or -₹8,997).
 *
 * @param {number} amount
 * @param {object} [options]
 * @param {boolean} [options.showSign=false] - If true, prepends '+' for positive amounts
 * @param {boolean} [options.compact=false]  - Format with compact notation if desired
 * @returns {string}
 */
export function formatCurrency(amount, options = {}) {
  const { showSign = false } = options;
  if (amount === undefined || amount === null || isNaN(amount)) return '₹0';

  const num = Number(amount);
  const isNegative = num < 0;
  const absNum = Math.abs(num);

  const formattedAbs = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
    minimumFractionDigits: 0,
  }).format(absNum);

  if (isNegative) {
    return `-${formattedAbs}`;
  }

  if (showSign && num > 0) {
    return `+${formattedAbs}`;
  }

  return formattedAbs;
}

/**
 * Format a Date object or date string into short display format e.g. "11-Nov".
 *
 * @param {Date|string} date
 * @returns {string}
 */
export function formatDisplayDate(date) {
  if (!date) return '';
  const str = String(date).trim();
  if (/^\d{1,2}-[A-Za-z]{3}$/.test(str)) return str;

  const d = typeof date === 'string' ? new Date(str) : date;
  if (isNaN(d.getTime())) return str;

  const day = String(d.getDate()).padStart(2, '0');
  const month = d.toLocaleDateString('en-US', { month: 'short' });
  return `${day}-${month}`;
}

/**
 * Format date into sheet-tab name format e.g. "Nov-2026".
 *
 * @param {Date|string} date
 * @returns {string}
 */
export function toSheetName(date = new Date()) {
  const d = typeof date === 'string' ? new Date(date) : date;
  const month = d.toLocaleDateString('en-IN', { month: 'short' });
  const year = d.getFullYear();
  return `${month}-${year}`;
}

/**
 * Normalize a month key that Google Sheets may have auto-parsed into a Date string
 * (e.g., "Sun Nov 01 2026 00:00:00 GMT+0530 (India Standard Time)") back into "Nov-2026".
 *
 * @param {string} raw
 * @returns {string}
 */
export function normalizeMonthKey(raw) {
  if (!raw) return '';
  const str = String(raw).trim();
  if (/^[A-Za-z]{3}-\d{4}$/.test(str)) return str;

  const parsed = new Date(str);
  if (!isNaN(parsed.getTime()) && (str.includes('GMT') || /^\d{4}-\d{2}-\d{2}/.test(str))) {
    const month = parsed.toLocaleDateString('en-US', { month: 'short' });
    const year = parsed.getFullYear();
    return `${month}-${year}`;
  }
  return str;
}

/**
 * Convert a display date (e.g., "12-Nov"), ISO date, or Date into "YYYY-MM-DD" for <input type="date">.
 *
 * @param {string|Date} value
 * @param {string} [referenceMonth] - Optional "MMM-YYYY" string (e.g., "Nov-2026") for year fallback
 * @returns {string}
 */
export function toInputDate(value, referenceMonth = '') {
  const formatLocalYMD = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  if (!value) return formatLocalYMD(new Date());
  if (value instanceof Date && !isNaN(value.getTime())) return formatLocalYMD(value);

  const str = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;

  // Handle "DD-MMM" e.g. "12-Nov"
  const shortMatch = str.match(/^(\d{1,2})-([A-Za-z]{3})$/);
  if (shortMatch) {
    const day = Number(shortMatch[1]);
    const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const monthIdx = monthNames.indexOf(shortMatch[2].toLowerCase());
    if (monthIdx !== -1) {
      const yearMatch = String(referenceMonth).match(/(\d{4})$/);
      let year = yearMatch ? Number(yearMatch[1]) : new Date().getFullYear();
      // Older rows may sit in a neighbouring month's tab. Pick the year closest to the tab's
      // month, so "31-Dec" in Jan-2027 means Dec 2026, not Dec 2027.
      const refIdx = monthNames.indexOf(String(referenceMonth).slice(0, 3).toLowerCase());
      if (yearMatch && refIdx !== -1) {
        if (monthIdx - refIdx > 6) year -= 1;
        else if (refIdx - monthIdx > 6) year += 1;
      }
      return formatLocalYMD(new Date(year, monthIdx, day));
    }
  }

  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) return formatLocalYMD(parsed);

  return formatLocalYMD(new Date());
}

/**
 * Convert "YYYY-MM-DD" from <input type="date"> into display format "12-Nov".
 *
 * @param {string} ymd
 * @returns {string}
 */
export function fromInputDate(ymd) {
  if (!ymd) return formatDisplayDate(new Date());
  const match = String(ymd).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const localDate = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return formatDisplayDate(localDate);
  }
  return formatDisplayDate(ymd);
}

/**
 * Extract numeric creation timestamp from a row/tx ID (e.g. "row_1794495..._abc").
 *
 * @param {string} id
 * @returns {number}
 */
function getCreatedTimestamp(id) {
  const match = String(id || '').match(/^(?:row|tx)_(\d+)/);
  return match ? Number(match[1]) : 0;
}

/**
 * Sort transactions by date descending, then by creation order descending (newest added first).
 *
 * @param {Array} list
 * @param {string} [fallbackMonth]
 * @returns {Array}
 */
export function sortTransactionsDesc(list, fallbackMonth = '') {
  return [...list].sort((a, b) => {
    const dateA = toInputDate(a.date, a.month || fallbackMonth);
    const dateB = toInputDate(b.date, b.month || fallbackMonth);
    if (dateA !== dateB) {
      return dateB.localeCompare(dateA);
    }
    return getCreatedTimestamp(b.id) - getCreatedTimestamp(a.id);
  });
}

const TRANSFER_ID_RE = /^tx_(\d+)_(out|in)_([a-z0-9]+)$/i;

/**
 * Row ID of the other half of a self-transfer, derived from the shared ID pattern
 * `tx_<time>_out_<rand>` / `tx_<time>_in_<rand>`. The pattern survives the round trip
 * through Google Sheets, unlike `transferPairId`, which is only kept locally.
 *
 * @param {string} id
 * @returns {string|null}
 */
export function getTransferPartnerId(id) {
  const match = String(id || '').match(TRANSFER_ID_RE);
  if (!match) return null;
  const [, time, leg, rand] = match;
  return `tx_${time}_${leg.toLowerCase() === 'out' ? 'in' : 'out'}_${rand}`;
}

/**
 * Find the other half of a self-transfer in a list of transactions.
 * Matches by the ID pattern first, then by a locally stored `transferPairId`.
 *
 * @param {object} tx
 * @param {Array} transactions
 * @returns {object|null}
 */
export function findTransferPartner(tx, transactions) {
  if (!tx) return null;
  const partnerId = getTransferPartnerId(tx.id);
  if (partnerId) {
    const byId = transactions.find((t) => t.id === partnerId);
    if (byId) return byId;
  }
  if (tx.transferPairId) {
    return (
      transactions.find((t) => t.transferPairId === tx.transferPairId && t.id !== tx.id) || null
    );
  }
  return null;
}

/**
 * Generate a unique row ID for Google Sheets synchronization.
 *
 * @returns {string}
 */
export function generateRowId() {
  return `row_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
}

const MONTH_ABBRS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Convert a "MMM-YYYY" month key into a sortable index (year * 12 + monthIdx), or null if invalid.
 *
 * @param {string} key
 * @returns {number|null}
 */
export function monthKeyToIndex(key) {
  const match = String(normalizeMonthKey(key) || '').match(/^([A-Za-z]{3})-(\d{4})$/);
  if (!match) return null;
  const monthIdx = MONTH_ABBRS.indexOf(match[1].toLowerCase());
  if (monthIdx === -1) return null;
  return Number(match[2]) * 12 + monthIdx;
}

/**
 * Convert a month index (year * 12 + monthIdx) back into "MMM-YYYY".
 *
 * @param {number} index
 * @returns {string}
 */
export function indexToMonthKey(index) {
  const year = Math.floor(index / 12);
  const abbr = MONTH_ABBRS[index % 12];
  return `${abbr.charAt(0).toUpperCase()}${abbr.slice(1)}-${year}`;
}

/**
 * Find which month an entry belongs to, based only on its date.
 *
 * @param {string} ymd - "YYYY-MM-DD" from <input type="date">
 * @param {string[]} existingKeys - Months that are set up
 * @returns {{ key: string, exists: boolean }} `key` is empty when the date is invalid
 */
export function findMonthForDate(ymd, existingKeys = []) {
  const match = String(ymd || '').match(/^(\d{4})-(\d{2})-\d{2}$/);
  if (!match) return { key: '', exists: false };
  const index = Number(match[1]) * 12 + Number(match[2]) - 1;
  const existing = existingKeys.find((k) => monthKeyToIndex(k) === index);
  return { key: existing || indexToMonthKey(index), exists: Boolean(existing) };
}

/**
 * Check a name typed for a new month and convert it to the canonical "MMM-YYYY" key
 * (e.g. "nov-2026" → "Nov-2026").
 *
 * @param {string} name
 * @param {string[]} existingKeys
 * @returns {{ key: string, error: string }} `error` is empty when the name can be used
 */
export function validateNewMonthName(name, existingKeys = []) {
  const trimmed = String(name || '').trim();
  const index = /^[A-Za-z]{3}-\d{4}$/.test(trimmed) ? monthKeyToIndex(trimmed) : null;
  if (index === null) {
    return { key: '', error: 'Use the format MMM-YYYY, for example Nov-2026.' };
  }
  const key = indexToMonthKey(index);
  if (existingKeys.some((k) => monthKeyToIndex(k) === index)) {
    return { key, error: `${key} already exists. Select it and use Edit to change it.` };
  }
  return { key, error: '' };
}

/**
 * Find the latest existing month strictly before `monthKey`.
 *
 * @param {string} monthKey
 * @param {string[]} existingKeys
 * @returns {string|null}
 */
export function findPreviousMonthKey(monthKey, existingKeys = []) {
  const target = monthKeyToIndex(monthKey);
  if (target === null) return null;
  let best = null;
  let bestIdx = -Infinity;
  existingKeys.forEach((k) => {
    const idx = monthKeyToIndex(k);
    if (idx !== null && idx < target && idx > bestIdx) {
      best = k;
      bestIdx = idx;
    }
  });
  return best;
}

/**
 * Suggest the month right after the latest existing month (or the current calendar month).
 *
 * @param {string[]} existingKeys
 * @returns {string}
 */
export function suggestNextMonthKey(existingKeys = []) {
  const indices = existingKeys.map(monthKeyToIndex).filter((i) => i !== null);
  if (indices.length === 0) {
    const now = new Date();
    return indexToMonthKey(now.getFullYear() * 12 + now.getMonth());
  }
  return indexToMonthKey(Math.max(...indices) + 1);
}
