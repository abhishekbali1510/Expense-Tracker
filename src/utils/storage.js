/**
 * Read a JSON value from localStorage without ever throwing.
 *
 * Missing, unreadable, malformed or wrongly shaped data returns `fallback`, so one bad
 * value can't stop the app from starting. The bad raw text is copied to `<key>_corrupt`
 * first, because the caller will normally overwrite the original key.
 *
 * @param {string} key
 * @param {*} fallback
 * @param {(value: any) => boolean} [isValid] - Shape check for the parsed value
 */
export function readJSON(key, fallback, isValid = () => true) {
  let raw = null;
  try {
    raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const value = JSON.parse(raw);
    if (isValid(value)) return value;
    throw new Error('unexpected data shape');
  } catch (err) {
    console.warn(`[Storage] Ignoring unreadable "${key}":`, err);
    try {
      if (raw) localStorage.setItem(`${key}_corrupt`, raw);
    } catch {
      // Storage full or blocked: the backup copy is best effort
    }
    return fallback;
  }
}

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
