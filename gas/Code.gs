const EXPENSE_HEADERS = [
  'Row ID', 'Date', 'Section', 'Description', 'Bank Account', 'Amount', 'Flow', 'Person', 'Budget Impact'
];

const CONFIG_SHEET_NAME = 'Config';
const PEOPLE_ROW_KEY = '__PEOPLE__';
const MONTH_TAB_PATTERN = /^[A-Za-z]{3}-\d{4}$/;
const CONFIG_HEADERS = [
  'Month', 'Monthly Base', 'Essentials %', 'Savings %', 'Wants %', 'Invest %',
  'Ess Carry', 'Sav Carry', 'Wants Carry', 'Invest Carry',
  'HDFC Balance', 'HDFC Carry', 'SBI Balance', 'SBI Carry'
];

// Banks other than HDFC and SBI get their own "<KEY> Balance" / "<KEY> Carry" columns after
// the fixed ones. Returns [{ key, field, col }] (col is 0-based) read from the header row.
function extraBankColumns(headerRow) {
  const columns = [];
  headerRow.forEach((header, col) => {
    const match = String(header).trim().match(/^(.+) (Balance|Carry)$/);
    if (col < CONFIG_HEADERS.length || !match) return;
    columns.push({ key: match[1], field: match[2] === 'Balance' ? 'balance' : 'prevCarry', col });
  });
  return columns;
}

// Add header cells for banks that have no columns yet, then write their values for one month
function saveExtraBanks(sheet, rowIndex, banks) {
  const extra = Object.keys(banks || {}).filter((key) => key !== 'HDFC' && key !== 'SBI');
  if (extra.length === 0) return;
  let width = Math.max(sheet.getLastColumn(), CONFIG_HEADERS.length);
  const columns = extraBankColumns(sheet.getRange(1, 1, 1, width).getValues()[0]);
  extra.forEach((key) => {
    [['Balance', 'balance'], ['Carry', 'prevCarry']].forEach(([label, field]) => {
      let column = columns.find((c) => c.key === key && c.field === field);
      if (!column) {
        column = { key, field, col: width };
        width += 1;
        sheet.getRange(1, column.col + 1, 1, 1).setValues([[key + ' ' + label]]).setFontWeight('bold').setBackground('#f1f5f9');
      }
      sheet.getRange(rowIndex, column.col + 1, 1, 1).setValues([[Number(banks[key][field]) || 0]]);
    });
  });
}

function getOrCreateSheet(ss, sheetName, headers) {
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#f1f5f9');
    sheet.setFrozenRows(1);
  } else {
    // Ensure all headers (including column N: SBI Carry) are present and formatted
    const currentHeaders = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
    let needsUpdate = false;
    for (let h = 0; h < headers.length; h++) {
      if (!currentHeaders[h] || String(currentHeaders[h]).trim() !== headers[h]) {
        needsUpdate = true;
        break;
      }
    }
    if (needsUpdate) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold').setBackground('#f1f5f9');
      sheet.setFrozenRows(1);
    }
  }
  return sheet;
}

function normalizeMonthKey(val, ss) {
  if (!val) return '';
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  if (val instanceof Date) {
    try {
      const tz = ss ? ss.getSpreadsheetTimeZone() : Session.getScriptTimeZone();
      return Utilities.formatDate(val, tz, 'MMM-yyyy');
    } catch (e) {
      const midDay = new Date(val.getTime() + 12 * 60 * 60 * 1000);
      return monthNames[midDay.getUTCMonth()] + '-' + midDay.getUTCFullYear();
    }
  }

  let str = String(val).trim();
  if (str.startsWith("'")) str = str.substring(1).trim();

  // Match format "MMM-YYYY" e.g. "Nov-2026", "nov-2026"
  const mMatch = str.match(/^([A-Za-z]{3})-(\d{4})$/);
  if (mMatch) {
    const m = mMatch[1].charAt(0).toUpperCase() + mMatch[1].slice(1).toLowerCase();
    return m + '-' + mMatch[2];
  }

  // Parse string dates (e.g. "Sun Nov 01 2026...", "2026-11-01", etc.)
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    try {
      const tz = ss ? ss.getSpreadsheetTimeZone() : Session.getScriptTimeZone();
      return Utilities.formatDate(parsed, tz, 'MMM-yyyy');
    } catch (e) {
      const midDay = new Date(parsed.getTime() + 12 * 60 * 60 * 1000);
      return monthNames[midDay.getUTCMonth()] + '-' + midDay.getUTCFullYear();
    }
  }

  return str;
}

function formatCellDate(val, ss) {
  if (!val) return '';
  if (val instanceof Date) {
    try {
      const tz = ss ? ss.getSpreadsheetTimeZone() : Session.getScriptTimeZone();
      return Utilities.formatDate(val, tz, 'dd-MMM');
    } catch (e) {
      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const midDay = new Date(val.getTime() + 12 * 60 * 60 * 1000);
      const day = String(midDay.getUTCDate()).padStart(2, '0');
      return day + '-' + monthNames[midDay.getUTCMonth()];
    }
  }
  return String(val);
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ── Access control ──
// Every request must carry the access key stored in Script Properties under API_TOKEN
// (Project Settings → Script Properties). With no API_TOKEN set, all requests are refused.
const API_TOKEN_PROPERTY = 'API_TOKEN';

function constantTimeEquals(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Returns null when authorized, otherwise the error response to send back.
function checkAuth(token) {
  const expected = PropertiesService.getScriptProperties().getProperty(API_TOKEN_PROPERTY);
  if (!expected) {
    return jsonResponse({
      success: false,
      code: 'UNAUTHORIZED',
      error: 'Server has no API_TOKEN script property configured',
    });
  }
  if (!constantTimeEquals(String(token || ''), expected)) {
    return jsonResponse({ success: false, code: 'UNAUTHORIZED', error: 'Invalid access key' });
  }
  return null;
}

function findRowIndexById(sheet, rowId) {
  const ids = sheet.getDataRange().getValues();
  for (let i = 1; i < ids.length; i++) {
    if (String(ids[i][0]) === String(rowId)) return i + 1;
  }
  return -1;
}

function expenseRowValues(r) {
  return [
    r.rowId, String(r.date || ''), r.section, r.description,
    r.bankAccount, Number(r.amount) || 0, r.flow || 'out', r.person || '',
    r.budgetImpact || ''
  ];
}

// Insert or replace a row by its Row ID. Idempotent, so a client retrying after a lost
// response can never create a duplicate row.
function upsertExpenseRow(sheet, r) {
  const rowIndex = findRowIndexById(sheet, r.rowId);
  if (rowIndex > 0) {
    sheet.getRange(rowIndex, 2).setNumberFormat('@');
    sheet.getRange(rowIndex, 1, 1, EXPENSE_HEADERS.length).setValues([expenseRowValues(r)]);
    return 'updated';
  }
  const values = expenseRowValues(r);
  values[1] = "'" + values[1];
  sheet.appendRow(values);
  return 'added';
}

// ── People list (one comma-separated cell in the Config tab) ──
function cleanPeople(list) {
  return list
    .map((p) => String(p).trim())
    .filter((p) => p && !['HDFC', 'SBI'].includes(p.toUpperCase()));
}

function parsePeopleCell(value) {
  const raw = String(value || '').trim();
  if (raw.startsWith('[')) {
    try {
      return cleanPeople(JSON.parse(raw));
    } catch (err) {
      return [];
    }
  }
  return cleanPeople(raw.split(','));
}

// Apply [{ add: name } | { remove: name }] in order. Safe to repeat.
function applyPeopleChanges(people, changes) {
  const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  return changes.reduce((list, c) => {
    if (c.remove) return list.filter((p) => !same(p, String(c.remove)));
    const [name] = cleanPeople([c.add || '']);
    return name && !list.some((p) => same(p, name)) ? [...list, name] : list;
  }, people);
}

const LOCK_WAIT_MS = 10000;

// Writes run one at a time. Each one looks up a row number and then writes to it, so another
// device's write in between could hit the wrong row. If the lock can't be had in time this
// returns an error, and the app keeps the change queued and retries.
function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);
    const authError = checkAuth(data.token);
    if (authError) return authError;

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(LOCK_WAIT_MS)) {
      return jsonResponse({ success: false, error: 'Sheet is busy, will retry' });
    }
    try {
      return handleWrite(data);
    } finally {
      SpreadsheetApp.flush(); // finish writing before the next request may start
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse({ success: false, error: err.message });
  }
}

function handleWrite(data) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const action = data.action;

  // ── Save / Update Month Configuration ──
  if (action === 'saveConfig') {
    const c = data.config;
    const sheet = getOrCreateSheet(ss, CONFIG_SHEET_NAME, CONFIG_HEADERS);
    const rows = sheet.getDataRange().getValues();
    const targetNormalized = normalizeMonthKey(c.name, ss) || String(c.name).trim();
    const rowValues = [
      targetNormalized,
      Number(c.monthlyBase) || 0,
      Number(c.percentages?.essentials) || 0,
      Number(c.percentages?.savings) || 0,
      Number(c.percentages?.wants) || 0,
      Number(c.percentages?.invest) || 0,
      Number(c.prevCarries?.essentials) || 0,
      Number(c.prevCarries?.savings) || 0,
      Number(c.prevCarries?.wants) || 0,
      Number(c.prevCarries?.invest) || 0,
      Number(c.banks?.HDFC?.balance) || 0,
      Number(c.banks?.HDFC?.prevCarry) || 0,
      Number(c.banks?.SBI?.balance) || 0,
      Number(c.banks?.SBI?.prevCarry) || 0
    ];

    let peopleRowIndex = -1;
    let updated = false;
    let savedRowIndex = -1;
    const duplicateRowIndices = [];

    for (let i = 1; i < rows.length; i++) {
      const cellVal = String(rows[i][0]).trim();
      if (cellVal === PEOPLE_ROW_KEY) {
        peopleRowIndex = i + 1;
        continue;
      }
      const rowMonth = normalizeMonthKey(rows[i][0], ss);
      if (rowMonth && rowMonth.toLowerCase() === targetNormalized.toLowerCase()) {
        if (!updated) {
          sheet.getRange(i + 1, 1).setNumberFormat('@');
          sheet.getRange(i + 1, 1, 1, CONFIG_HEADERS.length).setValues([rowValues]);
          updated = true;
          savedRowIndex = i + 1;
        } else {
          // Found duplicate row for the same month - mark for cleanup
          duplicateRowIndices.push(i + 1);
        }
      }
    }

    if (updated) saveExtraBanks(sheet, savedRowIndex, c.banks);

    // Delete any duplicate month rows from bottom to top so indices remain stable
    for (let d = duplicateRowIndices.length - 1; d >= 0; d--) {
      sheet.deleteRow(duplicateRowIndices[d]);
    }

    if (updated) {
      return jsonResponse({ success: true, message: 'Config updated' });
    }

    if (peopleRowIndex > 0) {
      sheet.insertRowBefore(peopleRowIndex);
      sheet.getRange(peopleRowIndex, 1).setNumberFormat('@');
      sheet.getRange(peopleRowIndex, 1, 1, CONFIG_HEADERS.length).setValues([rowValues]);
      saveExtraBanks(sheet, peopleRowIndex, c.banks);
    } else {
      sheet.appendRow(["'" + targetNormalized, ...rowValues.slice(1)]);
      saveExtraBanks(sheet, sheet.getLastRow(), c.banks);
    }
    return jsonResponse({ success: true, message: 'Config added' });
  }

  // ── Save P2P People List inside the Config Tab (no extra tab needed) ──
  if (action === 'savePeople') {
    // `changes` says what this device added or removed, and is applied to the list in the
    // sheet so another device's names survive. The full `people` list is only used when
    // there is no saved list yet, or by app versions that don't send `changes`.
    const fullList = cleanPeople(Array.isArray(data.people) ? data.people : []);
    const sheet = getOrCreateSheet(ss, CONFIG_SHEET_NAME, CONFIG_HEADERS);
    const rows = sheet.getDataRange().getValues();
    const toRow = (list) => {
      const values = [PEOPLE_ROW_KEY, list.join(', ')];
      while (values.length < CONFIG_HEADERS.length) values.push('');
      return values;
    };

    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === PEOPLE_ROW_KEY) {
        const list = Array.isArray(data.changes)
          ? applyPeopleChanges(parsePeopleCell(rows[i][1]), data.changes)
          : fullList;
        sheet.getRange(i + 1, 1, 1, CONFIG_HEADERS.length).setValues([toRow(list)]);
        return jsonResponse({ success: true, message: 'People updated in Config' });
      }
    }
    sheet.appendRow(toRow(fullList));
    return jsonResponse({ success: true, message: 'People saved in Config' });
  }

  // ── Monthly Expense Actions ──
  const isUpsert = ['upsertExpense', 'addExpense', 'updateExpense'].includes(action);
  if (!isUpsert && action !== 'deleteExpense') {
    return jsonResponse({ success: false, error: 'Unknown action' });
  }

  const sheetName = String(data.sheetName || '').trim();
  if (!sheetName || sheetName === CONFIG_SHEET_NAME) {
    return jsonResponse({ success: false, error: 'Missing or invalid sheetName' });
  }
  const exists = Boolean(ss.getSheetByName(sheetName));

  // addExpense / updateExpense / upsertExpense all upsert by Row ID (idempotent)
  if (isUpsert) {
    if (!data.row || !data.row.rowId) {
      return jsonResponse({ success: false, error: 'Missing row or rowId' });
    }
    if (!exists && !MONTH_TAB_PATTERN.test(sheetName)) {
      return jsonResponse({ success: false, error: 'Not a month tab: ' + sheetName });
    }
    const sheet = getOrCreateSheet(ss, sheetName, EXPENSE_HEADERS);
    return jsonResponse({ success: true, message: 'Row ' + upsertExpenseRow(sheet, data.row) });
  }

  // Idempotent: deleting a row (or tab) that is already gone counts as success
  const sheet = exists ? ss.getSheetByName(sheetName) : null;
  const rowIndex = sheet ? findRowIndexById(sheet, data.rowId) : -1;
  if (rowIndex > 0) {
    sheet.deleteRow(rowIndex);
    return jsonResponse({ success: true, message: 'Row deleted' });
  }
  return jsonResponse({ success: true, message: 'Row already absent' });
}

// ── Reads ── These never change the sheet.

// Entries of one tab, in the shape the app uses
function readExpenseRows(sheet, ss) {
  const month = sheet.getName();
  const data = sheet.getDataRange().getValues();
  const rows = [];
  for (let i = 1; i < data.length; i++) {
    const [id, date, section, description, bankAccount, amount, flow, person, budgetImpact] = data[i];
    if (!id) continue;
    rows.push({
      id: String(id),
      date: formatCellDate(date, ss),
      section: String(section).toLowerCase(),
      description: String(description),
      bankAccount: String(bankAccount),
      amount: Number(amount) || 0,
      flow: flow || 'out',
      person: person || '',
      budgetImpact: budgetImpact ? String(budgetImpact).toLowerCase() : '',
      month
    });
  }
  return rows;
}

// Entries of every tab that passes `keep(row, isMonthTab)`
function readAllRows(ss, keep) {
  return ss.getSheets()
    .filter((sheet) => sheet.getName() !== CONFIG_SHEET_NAME)
    .flatMap((sheet) => {
      const isMonthTab = MONTH_TAB_PATTERN.test(sheet.getName());
      return readExpenseRows(sheet, ss).filter((row) => keep(row, isMonthTab));
    });
}

// All month configurations and the people list
function readConfigs(ss) {
  const sheet = ss.getSheetByName(CONFIG_SHEET_NAME);
  if (!sheet) return { configs: {}, people: [] };
  const data = sheet.getDataRange().getValues();
  const extraColumns = extraBankColumns(data[0]);
  const configs = {};
  let people = [];

  for (let i = 1; i < data.length; i++) {
    const [
      name, monthlyBase, essPct, savPct, wntPct, invPct,
      essCarry, savCarry, wntCarry, invCarry,
      hdfcBal, hdfcCarry, sbiBal, sbiCarry
    ] = data[i];
    if (!name) continue;
    if (String(name).trim() === PEOPLE_ROW_KEY) {
      people = parsePeopleCell(monthlyBase);
      continue;
    }
    const monthKey = normalizeMonthKey(name, ss);
    if (!monthKey) continue;

    if (configs[monthKey]) {
      // Duplicate row: use it only to fill gaps. saveConfig removes it on the next save.
      const existing = configs[monthKey];
      if (!existing.monthlyBase && Number(monthlyBase)) existing.monthlyBase = Number(monthlyBase);
      if (!existing.banks.HDFC.balance && Number(hdfcBal)) existing.banks.HDFC.balance = Number(hdfcBal);
      if (!existing.banks.HDFC.prevCarry && Number(hdfcCarry)) existing.banks.HDFC.prevCarry = Number(hdfcCarry);
      if (!existing.banks.SBI.balance && Number(sbiBal)) existing.banks.SBI.balance = Number(sbiBal);
      if (!existing.banks.SBI.prevCarry && Number(sbiCarry)) existing.banks.SBI.prevCarry = Number(sbiCarry);
      continue;
    }

    configs[monthKey] = {
      name: monthKey,
      monthlyBase: Number(monthlyBase) || 0,
      percentages: {
        essentials: Number(essPct) || 0,
        savings: Number(savPct) || 0,
        wants: Number(wntPct) || 0,
        invest: Number(invPct) || 0,
      },
      prevCarries: {
        essentials: Number(essCarry) || 0,
        savings: Number(savCarry) || 0,
        wants: Number(wntCarry) || 0,
        invest: Number(invCarry) || 0,
      },
      banks: {
        HDFC: {
          name: 'HDFC Bank',
          subtitle: 'Primary & Invest',
          balance: Number(hdfcBal) || 0,
          prevCarry: Number(hdfcCarry) || 0,
        },
        SBI: {
          name: 'SBI Bank',
          subtitle: 'Daily UPI & Stocks',
          balance: Number(sbiBal) || 0,
          prevCarry: Number(sbiCarry) || 0,
        },
      },
    };
    extraColumns.forEach(({ key, field, col }) => {
      const banks = configs[monthKey].banks;
      banks[key] = { balance: 0, prevCarry: 0, ...banks[key], [field]: Number(data[i][col]) || 0 };
    });
  }
  return { configs, people };
}

function doGet(e) {
  try {
    const authError = checkAuth(e.parameter.token);
    if (authError) return authError;
    const action = e.parameter.action;
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    // ── Fetch All Month Configurations & People List ──
    if (action === 'getConfigs') {
      return jsonResponse({ success: true, ...readConfigs(ss) });
    }

    // ── Everything the app shows, in one request ──
    // `rev` is a fingerprint of the content. If the caller already has it, only
    // `unchanged: true` is sent back. Non-month tabs contribute only P2P rows.
    if (action === 'getSnapshot') {
      const snapshot = {
        ...readConfigs(ss),
        rows: readAllRows(ss, (row, isMonthTab) => isMonthTab || row.section === 'p2p'),
      };
      const rev = Utilities.base64Encode(
        Utilities.computeDigest(
          Utilities.DigestAlgorithm.MD5,
          JSON.stringify(snapshot),
          Utilities.Charset.UTF_8
        )
      );
      if (e.parameter.rev === rev) return jsonResponse({ success: true, unchanged: true, rev });
      return jsonResponse({ success: true, rev, ...snapshot });
    }

    // ── Older app versions: P2P entries across all tabs ──
    if (action === 'getAllP2P') {
      return jsonResponse({ success: true, rows: readAllRows(ss, (row) => row.section === 'p2p') });
    }

    // ── Older app versions: one month ──
    if (action === 'getExpenses') {
      const sheetName = e.parameter.sheetName;
      if (!sheetName) return jsonResponse({ success: true, rows: [] });
      const sheet = ss.getSheetByName(sheetName);
      if (!sheet) return jsonResponse({ success: true, rows: [] });

      return jsonResponse({ success: true, rows: readExpenseRows(sheet, ss) });
    }

    return jsonResponse({ success: false, error: 'Unknown GET action' });
  } catch (err) {
    return jsonResponse({ success: false, error: err.message });
  }
}
