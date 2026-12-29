import {
  createContext,
  useContext,
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useSyncExternalStore,
} from 'react';
import {
  DEFAULT_ACTIVE_MONTH,
  INITIAL_MONTHS_CONFIG,
  INITIAL_PEOPLE,
  BUCKET_DEFINITIONS,
  INITIAL_TRANSACTIONS,
} from '../config/budgetConfig';
import { LS_KEYS } from '../config/constants';
import {
  fetchSheetExpenses,
  fetchAllConfigs,
  fetchAllP2PExpenses,
  isBackendConfigured,
  getApiToken,
  setApiToken,
} from '../services/gasApi';
import {
  enqueue,
  subscribe as subscribeOutbox,
  getSnapshot as getOutboxSnapshot,
  getLastWriteAt,
  overlayPendingRows,
  getPendingDeleteIds,
  getPendingConfigs,
  getPendingPeople,
  retryNow as retryOutbox,
  sameSheet,
} from '../sync/outbox';
import {
  normalizeMonthKey,
  formatDisplayDate,
  sortTransactionsDesc,
  findPreviousMonthKey,
  getTransferPartnerId,
  findTransferPartner,
  validateNewMonthName,
} from '../utils/helpers';
import { readJSON, isPlainObject } from '../utils/storage';

export const AppContext = createContext(null);

const isBankName = (p) => ['HDFC', 'SBI'].includes(String(p).trim().toUpperCase());
const samePerson = (a, b) =>
  String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const cleanPeopleList = (list) => (Array.isArray(list) ? list : []).filter((p) => p && !isBankName(p));

/** Server configs with any not-yet-synced local config edits applied on top. */
function mergeServerConfigs(serverConfigs) {
  const pending = getPendingConfigs();
  const pendingByName = Object.fromEntries(Object.values(pending).map((c) => [c.name, c]));
  return normalizeConfigsMap({ ...serverConfigs, ...pendingByName });
}

function normalizeConfigsMap(rawConfigs) {
  const normalized = {};
  for (const [k, v] of Object.entries(rawConfigs || {})) {
    const key = normalizeMonthKey(v?.name || k);
    if (!key) continue;
    normalized[key] = { ...v, name: key };
  }
  return normalized;
}

// Formula: Remaining = Allocated + Prev/Carry - Total Spent in Section
function computeSectionMetrics(monthConfig, monthTransactions) {
  const metrics = {};
  const base = monthConfig.monthlyBase || 0;
  const percentages = monthConfig.percentages || {
    essentials: 50,
    savings: 30,
    wants: 10,
    invest: 10,
  };
  const prevCarries = monthConfig.prevCarries || {
    essentials: 0,
    savings: 0,
    wants: 0,
    invest: 0,
  };

  BUCKET_DEFINITIONS.forEach((def) => {
    const key = def.key;
    const percent = percentages[key] ?? 25;
    const allocated = Math.round((base * percent) / 100);
    const prevCarry = prevCarries[key] ?? 0;

    const secTransactions = monthTransactions.filter((tx) => {
      const sec = (tx.section || '').trim().toLowerCase();
      if (sec === key) return true;

      // P2P ➔ Savings Integration (Option A):
      // Only HDFC P2P transactions draw from / restore the Savings envelope.
      // SBI transactions are for daily UPI and do not impact the Savings bucket.
      if (key === 'savings' && sec === 'p2p') {
        const bank = String(tx.bankAccount || '').trim().toUpperCase();
        if (bank !== 'HDFC') return false;

        // Explicitly opted out: pure bank cashflow, does not touch budget
        if (tx.budgetImpact === 'none') return false;
        // Explicitly marked for savings
        if (tx.budgetImpact === 'savings') return true;
        // Legacy / default: include non-opening balance HDFC P2P entries
        const isOpeningBalance =
          tx.description === 'Previous / Opening Balance' ||
          bank === 'NONE';
        return !isOpeningBalance;
      }

      return false;
    });

    const spent = secTransactions.reduce((acc, curr) => {
      const amt = Number(curr.amount) || 0;
      return curr.flow === 'in' ? acc - amt : acc + amt;
    }, 0);
    const remaining = allocated + prevCarry - spent;

    metrics[key] = {
      ...def,
      percent,
      allocated,
      prevCarry,
      spent,
      remaining,
      transactions: secTransactions,
    };
  });

  return metrics;
}

// Base income (monthlyBase) is credited to HDFC; every tx debits/credits its bank.
function computeBankBalances(monthConfig, monthTransactions) {
  const hdfcConfig = monthConfig.banks?.HDFC || { balance: 0, prevCarry: 0 };
  const sbiConfig = monthConfig.banks?.SBI || { balance: 0, prevCarry: 0 };

  const baseIncome = Number(monthConfig.monthlyBase) || 0;
  const hdfcStartBal = Number(hdfcConfig.balance) || 0;
  const hdfcCarry = Number(hdfcConfig.prevCarry) || 0;

  const sbiStartBal = Number(sbiConfig.balance) || 0;
  const sbiCarry = Number(sbiConfig.prevCarry) || 0;

  // Monthly base income is credited to HDFC
  let hdfcBalance = hdfcStartBal + baseIncome + hdfcCarry;
  let sbiBalance = sbiStartBal + sbiCarry;

  monthTransactions.forEach((tx) => {
    const amt = Number(tx.amount) || 0;
    const bank = String(tx.bankAccount || '').trim().toUpperCase();
    const isOut = tx.flow !== 'in'; // default flow is outflow

    if (bank === 'HDFC') {
      hdfcBalance += isOut ? -amt : amt;
    } else if (bank === 'SBI') {
      sbiBalance += isOut ? -amt : amt;
    }
  });

  return {
    HDFC: {
      name: hdfcConfig.name || 'HDFC Bank',
      subtitle: hdfcConfig.subtitle || 'Primary & Invest',
      balance: hdfcBalance,
      prevCarry: hdfcCarry,
      startingBalance: hdfcStartBal,
    },
    SBI: {
      name: sbiConfig.name || 'SBI Bank',
      subtitle: sbiConfig.subtitle || 'Daily UPI & Stocks',
      balance: sbiBalance,
      prevCarry: sbiCarry,
      startingBalance: sbiStartBal,
    },
  };
}

/**
 * Closing figures of a month, used as the next month's opening carry forwards:
 * - each envelope's Remaining becomes that envelope's prevCarry
 * - each bank's live balance becomes that bank's prevCarry
 */
function computeMonthClosing(monthConfig, monthTransactions) {
  const sections = computeSectionMetrics(monthConfig, monthTransactions);
  const banks = computeBankBalances(monthConfig, monthTransactions);
  const prevCarries = {};
  BUCKET_DEFINITIONS.forEach((def) => {
    prevCarries[def.key] = sections[def.key]?.remaining ?? 0;
  });
  return {
    prevCarries,
    banks: {
      HDFC: banks.HDFC.balance,
      SBI: banks.SBI.balance,
    },
  };
}

export function AppProvider({ children }) {
  // ── Months Configurations (dynamic per month) ──
  const [monthsConfig, setMonthsConfig] = useState(() =>
    normalizeConfigsMap(readJSON(LS_KEYS.MONTHS_CONFIG, INITIAL_MONTHS_CONFIG, isPlainObject))
  );

  // ── Active Month ──
  const [activeMonth, setActiveMonthState] = useState(() => {
    const saved = localStorage.getItem(LS_KEYS.ACTIVE_MONTH);
    return saved ? normalizeMonthKey(saved) : DEFAULT_ACTIVE_MONTH;
  });

  // ── P2P People List ──
  const [people, setPeople] = useState(() =>
    cleanPeopleList(readJSON(LS_KEYS.PEOPLE, INITIAL_PEOPLE, Array.isArray)).filter(
      (p) => typeof p === 'string'
    )
  );

  // ── Transactions Ledger ──
  const [transactions, setTransactions] = useState(() =>
    readJSON(LS_KEYS.TRANSACTIONS, INITIAL_TRANSACTIONS, Array.isArray)
      .filter(isPlainObject)
      .map((tx) => ({ ...tx, date: formatDisplayDate(tx.date) }))
  );

  // ── Modal States ──
  const [modalState, setModalState] = useState({
    isOpen: false,
    mode: 'add', // 'add' | 'edit'
    defaultSection: 'essentials',
    defaultPerson: '',
    editingExpense: null,
  });

  const [isMonthConfigModalOpen, setIsMonthConfigModalOpen] = useState(false);
  const [activePersonLedger, setActivePersonLedger] = useState(null); // string (person name) or null
  const [activeBankLedger, setActiveBankLedger] = useState(null); // 'HDFC' | 'SBI' | null

  // ── P2P Scope State ('overall' | 'month') - Defaults to 'overall' per user request ──
  const [p2pScope, setP2pScope] = useState(() => {
    return localStorage.getItem(LS_KEYS.P2P_SCOPE) || 'overall';
  });

  useEffect(() => {
    localStorage.setItem(LS_KEYS.P2P_SCOPE, p2pScope);
  }, [p2pScope]);

  // ── Sync & Loading Status ──
  // Writes go through the persistent outbox (src/sync/outbox.js); reads through refreshFromSheet.
  const outbox = useSyncExternalStore(subscribeOutbox, getOutboxSnapshot);
  const [refreshState, setRefreshState] = useState('idle'); // 'idle' | 'syncing' | 'ok' | 'error'
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  // Access key: required whenever a backend is configured and this device has no key yet
  const [authRequired, setAuthRequired] = useState(() => isBackendConfigured && !getApiToken());
  const isLocked = authRequired || outbox.authBlocked;

  // 'local'   – no backend configured, data lives only on this device
  // 'locked'  – access key missing or rejected
  // 'syncing' – writes or a foreground refresh in progress
  // 'pending' – unsynced changes waiting for retry (see pendingCount / syncError)
  // 'error'   – last refresh from the sheet failed
  // 'synced'  – everything on this device is saved to the sheet
  let syncStatus = 'synced';
  if (!isBackendConfigured) syncStatus = 'local';
  else if (isLocked) syncStatus = 'locked';
  else if (outbox.flushing || refreshState === 'syncing') syncStatus = 'syncing';
  else if (outbox.pending > 0) syncStatus = 'pending';
  else if (refreshState === 'error') syncStatus = 'error';

  // ── Theme State ('dark' | 'light') ──
  const [theme, setTheme] = useState(() => {
    return localStorage.getItem(LS_KEYS.THEME) || 'dark';
  });

  useEffect(() => {
    localStorage.setItem(LS_KEYS.THEME, theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  // Persist State
  useEffect(() => {
    localStorage.setItem(LS_KEYS.MONTHS_CONFIG, JSON.stringify(monthsConfig));
  }, [monthsConfig]);

  useEffect(() => {
    localStorage.setItem(LS_KEYS.ACTIVE_MONTH, activeMonth);
  }, [activeMonth]);

  useEffect(() => {
    localStorage.setItem(LS_KEYS.PEOPLE, JSON.stringify(people));
  }, [people]);

  useEffect(() => {
    localStorage.setItem(LS_KEYS.TRANSACTIONS, JSON.stringify(transactions));
  }, [transactions]);

  // Apply server configs + people, keeping any local edits that are still waiting to sync
  const applyServerConfigs = useCallback((cfgRes) => {
    const cleanConfigs = mergeServerConfigs(cfgRes.configs);
    setMonthsConfig(cleanConfigs);
    const pendingPeople = getPendingPeople();
    if (pendingPeople) {
      setPeople(cleanPeopleList(pendingPeople));
    } else if (Array.isArray(cfgRes.people)) {
      setPeople(cleanPeopleList(cfgRes.people));
    }
    return cleanConfigs;
  }, []);

  // Add P2P rows from other months that aren't known locally (skipping pending deletes)
  const mergeP2PRows = useCallback((p2pRows) => {
    const pendingDeletes = getPendingDeleteIds();
    const normalizedP2P = p2pRows.map((tx) => ({ ...tx, date: formatDisplayDate(tx.date) }));
    setTransactions((prev) => {
      const existingIds = new Set(prev.map((t) => t.id));
      const newRows = normalizedP2P.filter(
        (r) => !existingIds.has(r.id) && !pendingDeletes.has(r.id)
      );
      return newRows.length > 0 ? [...prev, ...newRows] : prev;
    });
  }, []);

  // ── Initial Load: Fetch Month Configurations from Google Sheets "Config" Tab ──
  const loadInitialData = useCallback(async () => {
    const [res, p2pRes] = await Promise.all([fetchAllConfigs(), fetchAllP2PExpenses()]);
    if (res.authRequired || p2pRes.authRequired) {
      setAuthRequired(true);
      setIsInitialLoading(false);
      return;
    }
    if (res.success && !res.offline && res.configs) {
      const cleanConfigs = applyServerConfigs(res);
      const monthKeys = Object.keys(cleanConfigs);
      setActiveMonthState((prev) => {
        const normPrev = normalizeMonthKey(prev);
        if (normPrev && cleanConfigs[normPrev]) return normPrev;
        return monthKeys[0] || '';
      });
    }
    if (p2pRes.success && Array.isArray(p2pRes.rows) && p2pRes.rows.length > 0) {
      mergeP2PRows(p2pRes.rows);
    }
    setIsInitialLoading(false);
  }, [applyServerConfigs, mergeP2PRows]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  // ── Fetch Live Transactions & Configs from Google Sheets ──
  const refreshFromSheet = useCallback(
    async (targetMonth = activeMonth, { silent = false } = {}) => {
      if (!targetMonth || !isBackendConfigured) return;
      const startedAt = Date.now();
      if (!silent) setRefreshState('syncing');

      const [expRes, cfgRes, p2pRes] = await Promise.all([
        fetchSheetExpenses(targetMonth),
        fetchAllConfigs(),
        fetchAllP2PExpenses(),
      ]);

      if (expRes.authRequired || cfgRes.authRequired || p2pRes.authRequired) {
        setAuthRequired(true);
        setRefreshState('idle');
        return;
      }

      // A write happened while this GET was in flight, so its result may predate that
      // write. Discard it; the next refresh (after the outbox drains) picks up fresh data.
      if (getLastWriteAt() > startedAt) {
        setRefreshState((s) => (s === 'syncing' ? 'idle' : s));
        return;
      }

      if (cfgRes.success && !cfgRes.offline && cfgRes.configs) {
        applyServerConfigs(cfgRes);
      }

      if (expRes.success && !expRes.offline && Array.isArray(expRes.rows)) {
        const normalizedRows = expRes.rows.map((tx) => ({
          ...tx,
          date: formatDisplayDate(tx.date),
        }));
        const isTarget = (m) => sameSheet(m, targetMonth);
        // Rows still waiting to sync are re-applied, so a refresh never drops them
        const monthRows = overlayPendingRows(
          normalizedRows,
          (op) =>
            (op.type === 'upsertExpense' || op.type === 'deleteExpense') && isTarget(op.sheetName)
        );
        setTransactions((prev) => {
          const otherMonths = prev.filter((tx) => tx.month && !isTarget(tx.month));
          return [...monthRows, ...otherMonths];
        });
        if (p2pRes.success && Array.isArray(p2pRes.rows)) {
          mergeP2PRows(p2pRes.rows);
        }
        // People are NOT derived from the rows: the Config list is the only source of truth.
        // Re-adding names found in rows would bring deleted people back on every refresh.
      }

      setRefreshState(expRes.success && cfgRes.success ? 'ok' : 'error');
    },
    [activeMonth, applyServerConfigs, mergeP2PRows]
  );

  useEffect(() => {
    refreshFromSheet(activeMonth);
  }, [activeMonth, refreshFromSheet]);

  // Once all queued writes have reached the sheet, pull a fresh copy
  const prevPendingRef = useRef(outbox.pending);
  useEffect(() => {
    if (prevPendingRef.current > 0 && outbox.pending === 0) {
      refreshFromSheet(activeMonth, { silent: true });
    }
    prevPendingRef.current = outbox.pending;
  }, [outbox.pending, activeMonth, refreshFromSheet]);

  // ── Access key: validate against the server before storing it on this device ──
  const unlock = useCallback(
    async (rawKey) => {
      const key = String(rawKey || '').trim();
      if (!key) return { ok: false, error: 'Enter your access key.' };
      const res = await fetchAllConfigs(key);
      if (res.authRequired) {
        return {
          ok: false,
          error:
            res.error === 'Invalid access key'
              ? 'That access key is not valid.'
              : res.error || 'Access denied.',
        };
      }
      if (!res.success) {
        return { ok: false, error: 'Could not reach Google Sheets. Check your connection.' };
      }
      setApiToken(key);
      setAuthRequired(false);
      retryOutbox();
      await loadInitialData();
      if (activeMonth) refreshFromSheet(activeMonth);
      return { ok: true };
    },
    [activeMonth, loadInitialData, refreshFromSheet]
  );

  // Forget the access key on this device (local data and queued changes are kept)
  const lockDevice = useCallback(() => {
    setApiToken('');
    setAuthRequired(true);
  }, []);

  // ── Auto-Sync across devices on tab focus & every 30s while visible ──
  useEffect(() => {
    const syncSilently = () => {
      if (document.visibilityState === 'visible') {
        refreshFromSheet(activeMonth, { silent: true });
      }
    };

    window.addEventListener('focus', syncSilently);
    document.addEventListener('visibilitychange', syncSilently);
    const intervalId = setInterval(syncSilently, 30000);

    return () => {
      window.removeEventListener('focus', syncSilently);
      document.removeEventListener('visibilitychange', syncSilently);
      clearInterval(intervalId);
    };
  }, [activeMonth, refreshFromSheet]);

  // Current Month Data
  const currentMonthData = useMemo(() => {
    if (activeMonth && monthsConfig[activeMonth]) {
      return monthsConfig[activeMonth];
    }
    // Clean empty fallback
    return {
      name: activeMonth || '',
      monthlyBase: 0,
      percentages: { essentials: 50, savings: 30, wants: 10, invest: 10 },
      prevCarries: { essentials: 0, savings: 0, wants: 0, invest: 0 },
      banks: {
        HDFC: { name: 'HDFC Bank', subtitle: 'Primary & Invest', balance: 0, prevCarry: 0 },
        SBI: { name: 'SBI Bank', subtitle: 'Daily UPI & Stocks', balance: 0, prevCarry: 0 },
      },
    };
  }, [monthsConfig, activeMonth]);

  // Available Months List
  const availableMonths = useMemo(() => {
    return Object.keys(monthsConfig);
  }, [monthsConfig]);

  // Current Month Transactions (Sorted: Date DESC, then Added Timestamp DESC)
  const currentMonthTransactions = useMemo(() => {
    const filtered = transactions.filter(
      (tx) => !tx.month || tx.month.toLowerCase() === activeMonth.toLowerCase()
    );
    return sortTransactionsDesc(filtered, activeMonth);
  }, [transactions, activeMonth]);

  // ── Calculate Section Metrics ──
  // Formula: Remaining = Allocated + Prev/Carry - Total Spent in Section
  const sectionMetrics = useMemo(
    () => computeSectionMetrics(currentMonthData, currentMonthTransactions),
    [currentMonthData, currentMonthTransactions]
  );

  // ── Calculate Live Bank Balances (HDFC & SBI) ──
  // Base income (monthlyBase) is added to HDFC.
  // Expenses (outflows) and deposits/refunds (inflows) dynamically debit and credit HDFC and SBI balances.
  const liveBanks = useMemo(
    () => computeBankBalances(currentMonthData, currentMonthTransactions),
    [currentMonthData, currentMonthTransactions]
  );

  // ── Calculate People Metrics for P2P ──
  // Respects p2pScope: 'overall' (all-time cross-month cumulative, default) or 'month' (active month only)
  const peopleMetrics = useMemo(() => {
    const sourceTx = p2pScope === 'overall' ? transactions : currentMonthTransactions;
    const p2pTx = sourceTx.filter(
      (tx) => tx.section && tx.section.toLowerCase() === 'p2p'
    );

    const metrics = {};

    people.forEach((personName) => {
      const pTx = p2pTx.filter(
        (tx) => tx.person && samePerson(tx.person, personName)
      );

      // Sort pTx descending (most recent first)
      const sortedPTx = sortTransactionsDesc(pTx, activeMonth);

      const inflow = pTx
        .filter((tx) => tx.flow === 'in')
        .reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);

      const outflow = pTx
        .filter((tx) => tx.flow === 'out')
        .reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);

      // In P2P lending (Splitwise convention):
      // outflow = Money Given to the counterparty
      // inflow = Money Received from the counterparty
      // net = outflow - inflow:
      // > 0 : They Owe You (Receivable / Green)
      // < 0 : You Owe Them (Debt / Red)
      // === 0 : Settled
      const net = outflow - inflow;

      metrics[personName] = {
        name: personName,
        transactions: sortedPTx,
        inflow,
        outflow,
        net,
        count: pTx.length,
      };
    });

    return metrics;
  }, [people, p2pScope, transactions, currentMonthTransactions, activeMonth]);

  // ── P2P Person Management (Syncs to Google Sheets "Config" Tab) ──
  const addPerson = useCallback(
    async (name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      if (['HDFC', 'SBI'].includes(trimmed.toUpperCase())) return;
      if (people.some((p) => samePerson(p, trimmed))) return;

      const updatedPeople = [...people, trimmed];
      setPeople(updatedPeople);
      enqueue({ type: 'savePeople', people: updatedPeople });
    },
    [people]
  );

  // Removes the name from the people list only. Their transactions stay in the ledger and the
  // sheet, so bank and Savings figures don't change, and adding the same name again brings
  // the full history back (entries are matched by name in peopleMetrics).
  const deletePerson = useCallback(
    async (personToDelete) => {
      const trimmed = String(personToDelete || '').trim();
      if (!trimmed) return;

      const updatedPeople = people.filter((p) => !samePerson(p, trimmed));
      setPeople(updatedPeople);
      enqueue({ type: 'savePeople', people: updatedPeople });
    },
    [people]
  );

  // ── Carry Forward: closing figures of the month before `monthKey` ──
  // Returns { fromMonth, prevCarries, banks: { HDFC, SBI } } or null if no earlier month exists.
  const getCarryForward = useCallback(
    async (monthKey) => {
      const prevKey = findPreviousMonthKey(monthKey, Object.keys(monthsConfig));
      if (!prevKey) return null;

      const localRows = transactions.filter(
        (tx) => tx.month && tx.month.toLowerCase() === prevKey.toLowerCase()
      );
      let rows = localRows;
      // Prefer fresh rows from the sheet so the carry reflects the full previous month
      const res = await fetchSheetExpenses(prevKey);
      if (res.success && !res.offline && Array.isArray(res.rows)) {
        rows = overlayPendingRows(
          res.rows.map((tx) => ({ ...tx, month: prevKey })),
          (op) =>
            (op.type === 'upsertExpense' || op.type === 'deleteExpense') &&
            sameSheet(op.sheetName, prevKey)
        );
      }

      const closing = computeMonthClosing(monthsConfig[prevKey], rows);
      return { fromMonth: prevKey, ...closing };
    },
    [monthsConfig, transactions]
  );

  // ── Month Management (Syncs to Google Sheets "Config" Tab) ──
  // Refuses invalid names and months that already exist (the form shows the reason)
  const addMonth = useCallback(
    async ({ monthName, monthlyBase, percentages, prevCarries, banks }) => {
      const { key, error } = validateNewMonthName(monthName, Object.keys(monthsConfig));
      if (error) return;

      const newConfig = {
        name: key,
        monthlyBase: Number(monthlyBase) || 0,
        percentages: percentages || { essentials: 50, savings: 30, wants: 10, invest: 10 },
        prevCarries: prevCarries || { essentials: 0, savings: 0, wants: 0, invest: 0 },
        banks: banks || {
          HDFC: { name: 'HDFC Bank', subtitle: 'Primary & Invest', balance: 0, prevCarry: 0 },
          SBI: { name: 'SBI Bank', subtitle: 'Daily UPI & Stocks', balance: 0, prevCarry: 0 },
        },
      };

      setMonthsConfig((prev) => ({
        ...prev,
        [key]: newConfig,
      }));
      setActiveMonthState(key);
      setIsMonthConfigModalOpen(false);
      enqueue({ type: 'saveConfig', config: newConfig });
    },
    [monthsConfig]
  );

  const updateCurrentMonthConfig = useCallback(
    async (updatedFields) => {
      if (!activeMonth) return;
      const updatedConfig = {
        ...currentMonthData,
        ...updatedFields,
        name: activeMonth,
      };

      setMonthsConfig((prev) => ({
        ...prev,
        [activeMonth]: updatedConfig,
      }));
      enqueue({ type: 'saveConfig', config: updatedConfig });
    },
    [activeMonth, currentMonthData]
  );

  // ── Modal Actions ──
  const openAddModal = useCallback((section = 'essentials', person = '') => {
    setModalState({
      isOpen: true,
      mode: 'add',
      defaultSection: section.toLowerCase(),
      defaultPerson: person || '',
      editingExpense: null,
    });
  }, []);

  const openEditModal = useCallback((expense) => {
    setModalState({
      isOpen: true,
      mode: 'edit',
      defaultSection: expense.section?.toLowerCase() || 'essentials',
      defaultPerson: expense.person || '',
      editingExpense: expense,
    });
  }, []);

  const closeModal = useCallback(() => {
    setModalState((prev) => ({
      ...prev,
      isOpen: false,
      editingExpense: null,
    }));
  }, []);

  // ── Save Expense (local first, then queued for Google Sheets via the outbox) ──
  const saveExpense = useCallback(
    async (expenseData) => {
      const isEdit = Boolean(modalState.mode === 'edit' && modalState.editingExpense);
      const savedRecord = isEdit
        ? {
            ...modalState.editingExpense,
            ...expenseData,
            amount: Number(expenseData.amount) || 0,
            month: modalState.editingExpense.month || activeMonth,
          }
        : {
            id: `tx_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            month: activeMonth,
            ...expenseData,
            amount: Number(expenseData.amount) || 0,
          };

      // If person is new and this is a P2P transaction, add them. Editing an old entry without
      // changing its person must not bring back someone who was deleted from the list.
      const keepsSamePerson =
        isEdit &&
        String(modalState.editingExpense.section || '').toLowerCase() === 'p2p' &&
        samePerson(modalState.editingExpense.person, expenseData.person);
      if (
        expenseData.person &&
        expenseData.section?.toLowerCase() === 'p2p' &&
        !keepsSamePerson
      ) {
        addPerson(expenseData.person);
      }

      // A transfer half edited into a normal expense: its other half must go too,
      // otherwise the other bank keeps a credit/debit with no counterpart
      const orphanedPartner =
        isEdit &&
        String(modalState.editingExpense.section || '').toLowerCase() === 'transfer' &&
        String(savedRecord.section || '').toLowerCase() !== 'transfer'
          ? findTransferPartner(modalState.editingExpense, transactions)
          : null;
      if (orphanedPartner) delete savedRecord.transferPairId;

      setTransactions((prev) => {
        const withoutPartner = orphanedPartner
          ? prev.filter((item) => item.id !== orphanedPartner.id)
          : prev;
        if (isEdit) {
          return withoutPartner.map((item) => (item.id === savedRecord.id ? savedRecord : item));
        }
        return [savedRecord, ...withoutPartner];
      });

      closeModal();
      enqueue({
        type: 'upsertExpense',
        sheetName: savedRecord.month || activeMonth,
        tx: savedRecord,
      });
      if (orphanedPartner) {
        enqueue({
          type: 'deleteExpense',
          sheetName: orphanedPartner.month || activeMonth,
          rowId: orphanedPartner.id,
        });
      }
    },
    [activeMonth, modalState, transactions, closeModal, addPerson]
  );

  // ── Save Bidirectional Self Transfer (HDFC ⇄ SBI) ──
  // Adding creates an out/in pair. Editing an existing pair rewrites both halves in place
  // (same row IDs, so the sheet rows are updated, not duplicated). Editing a non-transfer
  // row, or a legacy single-row transfer, into a transfer replaces it with a new pair.
  const saveTransfer = useCallback(
    async ({ date, fromBank, toBank, amount, description }) => {
      const editing =
        modalState.mode === 'edit' && modalState.editingExpense ? modalState.editingExpense : null;
      const desc = description?.trim() || `Self Transfer: ${fromBank} ➔ ${toBank}`;
      const amt = Math.abs(Number(amount));
      const formattedDate = date ? formatDisplayDate(date) : formatDisplayDate(new Date());

      // Reuse the pair's IDs when editing a pattern-based transfer; otherwise mint new ones
      const isPairEdit =
        editing &&
        String(editing.section || '').toLowerCase() === 'transfer' &&
        getTransferPartnerId(editing.id);
      let outId;
      let inId;
      let pairId;
      if (isPairEdit) {
        const ids = [editing.id, getTransferPartnerId(editing.id)];
        outId = ids.find((i) => /_out_/i.test(i));
        inId = ids.find((i) => /_in_/i.test(i));
        pairId = editing.transferPairId || outId.replace(/^tx_(\d+)_out_/i, 'xfer_$1_');
      } else {
        const now = Date.now();
        const rand = Math.random().toString(36).substring(2, 6);
        outId = `tx_${now}_out_${rand}`;
        inId = `tx_${now}_in_${rand}`;
        pairId = `xfer_${now}_${rand}`;
      }
      const month = (editing && editing.month) || activeMonth;

      const base = {
        transferPairId: pairId,
        date: formattedDate,
        month,
        section: 'transfer',
        description: desc,
        amount: amt,
        person: '',
        budgetImpact: '',
      };
      // Row 1: Outflow debit from source bank · Row 2: Inflow credit to destination bank
      const outRecord = { ...base, id: outId, bankAccount: fromBank, flow: 'out' };
      const inRecord = { ...base, id: inId, bankAccount: toBank, flow: 'in' };

      // Rows being replaced (non-transfer row or legacy transfer turned into a new pair)
      const replaced = [];
      if (editing && !isPairEdit) {
        replaced.push(editing);
        const legacyPartner = findTransferPartner(editing, transactions);
        if (legacyPartner) replaced.push(legacyPartner);
      }
      const removeIds = new Set([outId, inId, ...replaced.map((r) => r.id)]);

      setTransactions((prev) => [
        outRecord,
        inRecord,
        ...prev.filter((t) => !removeIds.has(t.id)),
      ]);
      closeModal();
      enqueue({ type: 'upsertExpense', sheetName: month, tx: outRecord });
      enqueue({ type: 'upsertExpense', sheetName: month, tx: inRecord });
      replaced.forEach((row) =>
        enqueue({ type: 'deleteExpense', sheetName: row.month || activeMonth, rowId: row.id })
      );
    },
    [activeMonth, modalState, transactions, closeModal]
  );

  // ── Delete Expense (With Transfer Pairing support) ──
  const deleteExpense = useCallback(
    async (id) => {
      // Resolve the rows (and their month tabs) from current state *before* updating it,
      // including the other half of a self-transfer (found via its row ID, so this also
      // works after a reload, when rows come back from the sheet without transferPairId).
      const target = transactions.find((item) => item.id === id);
      const partner =
        target && String(target.section || '').toLowerCase() === 'transfer'
          ? findTransferPartner(target, transactions)
          : null;
      const rowsToDelete = [target || { id, month: activeMonth }];
      if (partner) rowsToDelete.push(partner);
      const idsToDelete = new Set(rowsToDelete.map((r) => r.id));

      setTransactions((prev) => prev.filter((item) => !idsToDelete.has(item.id)));
      closeModal();

      rowsToDelete.forEach((row) =>
        enqueue({ type: 'deleteExpense', sheetName: row.month || activeMonth, rowId: row.id })
      );
    },
    [transactions, activeMonth, closeModal]
  );

  const retrySync = useCallback(() => {
    retryOutbox();
    if (activeMonth) refreshFromSheet(activeMonth);
  }, [activeMonth, refreshFromSheet]);

  const value = {
    activeMonth,
    setActiveMonth: setActiveMonthState,
    availableMonths,
    monthsConfig,
    currentMonthData,
    banks: liveBanks,
    people,
    addPerson,
    deletePerson,
    addMonth,
    updateCurrentMonthConfig,
    getCarryForward,
    transactions: currentMonthTransactions,
    sectionMetrics,
    peopleMetrics,
    p2pScope,
    setP2pScope,
    modalState,
    syncStatus,
    pendingCount: outbox.pending,
    syncError: outbox.lastError,
    retrySync,
    isLocked,
    unlock,
    lockDevice,
    isInitialLoading,
    theme,
    setTheme,
    isMonthConfigModalOpen,
    setIsMonthConfigModalOpen,
    activePersonLedger,
    setActivePersonLedger,
    activeBankLedger,
    setActiveBankLedger,
    openAddModal,
    openEditModal,
    closeModal,
    saveExpense,
    saveTransfer,
    deleteExpense,
    refreshFromSheet,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
}

export default AppContext;
