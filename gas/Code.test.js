/** Runs the real Code.gs against an in-memory spreadsheet. */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./Code.gs', import.meta.url), 'utf8');
const ROW_HEADERS = ['Row ID', 'Date', 'Section', 'Description', 'Bank Account', 'Amount', 'Flow', 'Person', 'Budget Impact'];
const CONFIG_HEADERS = ['Month', 'Monthly Base', 'Essentials %', 'Savings %', 'Wants %', 'Invest %', 'Ess Carry', 'Sav Carry', 'Wants Carry', 'Invest Carry', 'HDFC Balance', 'HDFC Carry', 'SBI Balance', 'SBI Carry'];
const configRow = (name, base = 1000) => [name, base, 50, 30, 10, 10, 0, 0, 0, 0, 0, 0, 0, 0];

let tabs;
let locked;
let script;

function fakeSheet(name) {
  const rows = tabs[name];
  const clean = (v) => (typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v);
  const width = () => Math.max(1, ...rows.map((r) => r.length));
  return {
    getName: () => name,
    getLastRow: () => rows.length,
    getLastColumn: width,
    getDataRange: () => ({
      getValues: () => rows.map((r) => Array.from({ length: width() }, (_, i) => r[i] ?? '')),
    }),
    getRange(row, col, height = 1, w = 1) {
      const range = {
        getValues: () => Array.from({ length: height }, (_, i) => Array.from({ length: w }, (__, j) => rows[row - 1 + i]?.[col - 1 + j] ?? '')),
        setValues(values) {
          values.forEach((r, i) => {
            rows[row - 1 + i] ??= [];
            r.forEach((v, j) => (rows[row - 1 + i][col - 1 + j] = clean(v)));
          });
          return range;
        },
        setNumberFormat: () => range,
        setFontWeight: () => range,
        setBackground: () => range,
      };
      return range;
    },
    appendRow: (r) => rows.push(r.map(clean)),
    deleteRow: (i) => rows.splice(i - 1, 1),
    insertRowBefore: (i) => rows.splice(i - 1, 0, []),
    setFrozenRows() {},
  };
}

const parse = (output) => JSON.parse(output.text);
const get = (params) => parse(script.doGet({ parameter: { token: 'key', ...params } }));
const post = (body) => parse(script.doPost({ postData: { contents: JSON.stringify({ token: 'key', ...body }) } }));
const peopleCell = () => tabs.Config.find((r) => r[0] === '__PEOPLE__')[1];

beforeEach(() => {
  locked = false;
  tabs = {
    'Nov-2026': [ROW_HEADERS, ['a', '10-Nov', 'wants', 'x', 'SBI', 10, 'out', '', '']],
    Notes: [ROW_HEADERS, ['n1', '01-Jan', 'wants', '', 'SBI', 1, 'out', '', ''], ['n2', '01-Jan', 'p2p', '', 'None', 1, 'out', 'Asha', '']],
    Config: [CONFIG_HEADERS, configRow('Nov-2026'), ['__PEOPLE__', 'Asha, Ravi']],
  };
  const spreadsheet = {
    getSheets: () => Object.keys(tabs).map(fakeSheet),
    getSheetByName: (n) => (tabs[n] ? fakeSheet(n) : null),
    insertSheet: (n) => ((tabs[n] = []), fakeSheet(n)),
    getSpreadsheetTimeZone: () => 'IST',
  };
  script = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet, flush() {} },
    LockService: { getScriptLock: () => ({ tryLock: () => !locked, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'key' }) },
    Utilities: {
      base64Encode: (b) => Buffer.from(b).toString('base64'),
      computeDigest: (_, s) => createHash('md5').update(s).digest(),
      DigestAlgorithm: {},
      Charset: {},
    },
    ContentService: { MimeType: {}, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
  });
  vm.runInContext(source, script);
});

describe('access key', () => {
  it('is required for reads and writes', () => {
    expect(get({ token: '', action: 'getSnapshot' }).code).toBe('UNAUTHORIZED');
    expect(post({ token: 'bad', action: 'savePeople', people: [] }).code).toBe('UNAUTHORIZED');
  });
});

describe('reads', () => {
  it('returns everything once, then only "unchanged"', () => {
    const first = get({ action: 'getSnapshot' });
    expect(first.rows.map((r) => r.id)).toEqual(['a', 'n2']);
    expect(first.people).toEqual(['Asha', 'Ravi']);
    expect(get({ action: 'getSnapshot', rev: first.rev })).toEqual({ success: true, unchanged: true, rev: first.rev });
    tabs['Nov-2026'][1][5] = 11;
    expect(get({ action: 'getSnapshot', rev: first.rev }).rows).toHaveLength(2);
  });

  it('never changes the sheet, even with a duplicate month', () => {
    tabs.Config.push(configRow('Nov-2026', 0));
    const before = JSON.stringify(tabs);
    get({ action: 'getSnapshot' });
    get({ action: 'getConfigs' });
    expect(JSON.stringify(tabs)).toBe(before);
  });
});

describe('writes', () => {
  const row = { rowId: 'b', date: '01-Dec', section: 'wants', bankAccount: 'SBI', amount: 5, flow: 'out' };

  it('repeating a write adds nothing', () => {
    post({ action: 'upsertExpense', sheetName: 'Dec-2026', row });
    post({ action: 'upsertExpense', sheetName: 'Dec-2026', row: { ...row, amount: 7 } });
    expect(tabs['Dec-2026']).toHaveLength(2);
    expect(tabs['Dec-2026'][1][5]).toBe(7);
    expect(post({ action: 'deleteExpense', sheetName: 'Dec-2026', rowId: 'b' }).success).toBe(true);
    expect(post({ action: 'deleteExpense', sheetName: 'Dec-2026', rowId: 'b' }).success).toBe(true);
  });

  it.each([
    ['no month', { action: 'upsertExpense', row }],
    ['the Config tab', { action: 'upsertExpense', row, sheetName: 'Config' }],
    ['a new tab that is not a month', { action: 'upsertExpense', row, sheetName: 'Junk' }],
    ['an unknown action', { action: 'nope', sheetName: 'Dec-2026' }],
  ])('refuses %s', (_, body) => {
    const before = JSON.stringify(tabs);
    expect(post(body).success).toBe(false);
    expect(JSON.stringify(tabs)).toBe(before);
  });

  it('changes nothing while another write holds the lock', () => {
    locked = true;
    expect(post({ action: 'deleteExpense', sheetName: 'Nov-2026', rowId: 'a' }).success).toBe(false);
    expect(tabs['Nov-2026']).toHaveLength(2);
  });

  it('merges people added on two devices', () => {
    post({ action: 'savePeople', people: ['Asha', 'Ravi', 'X'], changes: [{ add: 'X' }] });
    post({ action: 'savePeople', people: ['Asha', 'Y'], changes: [{ add: 'Y' }, { remove: ' ravi' }] });
    expect(peopleCell()).toBe('Asha, X, Y');
  });
});

describe('banks in Config', () => {
  const bank = (balance, prevCarry = 0) => ({ balance, prevCarry });

  it('leaves the columns alone with only HDFC and SBI', () => {
    post({ action: 'saveConfig', config: { name: 'Nov-2026', banks: { HDFC: bank(1), SBI: bank(2) } } });
    expect(tabs.Config[0]).toEqual(CONFIG_HEADERS);
    expect(get({ action: 'getConfigs' }).configs['Nov-2026'].banks).toMatchObject({ HDFC: { balance: 1 }, SBI: { balance: 2 } });
  });

  it('gives an added bank its own columns', () => {
    const banks = { HDFC: bank(1), SBI: bank(2), ICICI: bank(3, 4) };
    post({ action: 'saveConfig', config: { name: 'Nov-2026', banks } });
    post({ action: 'saveConfig', config: { name: 'Dec-2026', banks: { ...banks, ICICI: bank(5) } } });
    expect(tabs.Config[0].slice(14)).toEqual(['ICICI Balance', 'ICICI Carry']);
    const { configs, people } = get({ action: 'getConfigs' });
    expect(configs['Nov-2026'].banks.ICICI).toEqual(bank(3, 4));
    expect(configs['Dec-2026'].banks.ICICI).toEqual(bank(5));
    expect(people).toEqual(['Asha', 'Ravi']);
  });
});
