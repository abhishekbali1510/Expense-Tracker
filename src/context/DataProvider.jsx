import { useCallback, useEffect, useMemo, useState } from 'react';
import { getBank } from '../config/banks';
import { LS_KEYS } from '../config/constants';
import { createMonthConfig } from '../config/defaults';
import {
  computeBankBalances,
  computeMonthClosing,
  computeSectionMetrics,
  normalizeConfigsMap,
  withAutoCarries,
} from '../domain/budget';
import { cleanPeopleList, computePeopleMetrics, samePerson } from '../domain/people';
import { isSection, normalizeTransaction, rowsOfMonth, sameSheet } from '../domain/transactions';
import { isBackendConfigured } from '../services/gasApi';
import {
  enqueue,
  overlayPendingConfigs,
  overlayPendingPeople,
  overlayPendingRows,
} from '../sync/outbox';
import { useSheetSync } from '../sync/useSheetSync';
import {
  findPreviousMonthKey,
  findTransferPartner,
  formatDisplayDate,
  getTransferPartnerId,
  normalizeMonthKey,
  sortTransactionsDesc,
  validateNewMonthName,
} from '../utils/helpers';
import { isPlainObject, readJSON } from '../utils/storage';
import { DataContext, SyncContext } from './contexts';

const randomSuffix = () => Math.random().toString(36).substring(2, 6);

/** useState whose value is kept in localStorage */
function usePersistedState(key, init, serialize = JSON.stringify) {
  const [value, setValue] = useState(init);
  useEffect(() => {
    localStorage.setItem(key, serialize(value));
  }, [key, value, serialize]);
  return [value, setValue];
}

/**
 * Holds the stored data (months, entries, people), the figures calculated from it, and the
 * actions that change it. Every action updates local state first, then queues the write.
 */
export default function DataProvider({ children }) {
  const [monthsConfig, setMonthsConfig] = usePersistedState(LS_KEYS.MONTHS_CONFIG, () =>
    normalizeConfigsMap(readJSON(LS_KEYS.MONTHS_CONFIG, {}, isPlainObject))
  );
  const [activeMonth, setActiveMonth] = usePersistedState(
    LS_KEYS.ACTIVE_MONTH,
    () => normalizeMonthKey(localStorage.getItem(LS_KEYS.ACTIVE_MONTH)),
    String
  );
  const [people, setPeople] = usePersistedState(LS_KEYS.PEOPLE, () =>
    cleanPeopleList(readJSON(LS_KEYS.PEOPLE, [], Array.isArray))
  );
  // True once this device holds every month's entries (needed for automatic carry-forwards).
  // Not trusted if the saved entries are missing or unreadable. Read before the ledger below,
  // whose first save would hide that.
  const [isLedgerComplete, setIsLedgerComplete] = useState(
    () =>
      !isBackendConfigured ||
      (readJSON(LS_KEYS.ALL_MONTHS_LOADED, false) === true &&
        readJSON(LS_KEYS.TRANSACTIONS, null, Array.isArray) !== null)
  );
  const [allTransactions, setTransactions] = usePersistedState(LS_KEYS.TRANSACTIONS, () =>
    readJSON(LS_KEYS.TRANSACTIONS, [], Array.isArray).filter(isPlainObject).map(normalizeTransaction)
  );
  // 'overall' (all months) | 'month' (active month only)
  const [p2pScope, setP2pScope] = usePersistedState(
    LS_KEYS.P2P_SCOPE,
    () => localStorage.getItem(LS_KEYS.P2P_SCOPE) || 'overall',
    String
  );

  // ── Sheet → app ──
  // Changes still waiting to sync are re-applied on top, so a refresh never drops them.
  const applySnapshot = useCallback(
    ({ configs, people: serverPeople, rows }) => {
      if (configs) {
        const merged = normalizeConfigsMap(overlayPendingConfigs(configs));
        setMonthsConfig(merged);
        setActiveMonth((prev) => {
          const key = normalizeMonthKey(prev);
          return key && merged[key] ? key : Object.keys(merged)[0] || '';
        });
      }
      // People are NOT derived from the rows: the Config list is the only source of truth,
      // otherwise deleted people would come back on every refresh
      if (Array.isArray(serverPeople)) {
        setPeople(cleanPeopleList(overlayPendingPeople(serverPeople)));
      }
      if (Array.isArray(rows)) {
        // An entry being moved by another device can briefly exist in two tabs
        const seen = new Set();
        setTransactions(
          overlayPendingRows(rows)
            .map(normalizeTransaction)
            .filter((r) => !seen.has(r.id) && seen.add(r.id))
        );
        setIsLedgerComplete(true);
        localStorage.setItem(LS_KEYS.ALL_MONTHS_LOADED, 'true');
      }
    },
    [setMonthsConfig, setActiveMonth, setPeople, setTransactions]
  );
  const sync = useSheetSync(applySnapshot);

  // ── Calculated figures ──
  // Month configs with carry-forwards calculated from the months before them
  const liveConfigs = useMemo(
    () => withAutoCarries(monthsConfig, allTransactions, isLedgerComplete),
    [monthsConfig, allTransactions, isLedgerComplete]
  );
  const availableMonths = useMemo(() => Object.keys(monthsConfig), [monthsConfig]);
  const currentMonthData = useMemo(
    () => liveConfigs[activeMonth] || createMonthConfig(activeMonth),
    [liveConfigs, activeMonth]
  );
  // Newest first
  const transactions = useMemo(
    () =>
      sortTransactionsDesc(
        allTransactions.filter((tx) => !tx.month || sameSheet(tx.month, activeMonth)),
        activeMonth
      ),
    [allTransactions, activeMonth]
  );
  const sectionMetrics = useMemo(
    () => computeSectionMetrics(currentMonthData, transactions),
    [currentMonthData, transactions]
  );
  const banks = useMemo(
    () => computeBankBalances(currentMonthData, transactions),
    [currentMonthData, transactions]
  );
  const peopleMetrics = useMemo(
    () =>
      computePeopleMetrics(
        people,
        p2pScope === 'overall' ? allTransactions : transactions,
        activeMonth
      ),
    [people, p2pScope, allTransactions, transactions, activeMonth]
  );

  // Carry-forward preview for a month that doesn't exist yet: { fromMonth, prevCarries, banks }
  // or null if there is no earlier month. Existing months get theirs from liveConfigs.
  const getCarryForward = useCallback(
    (monthKey) => {
      const fromMonth = findPreviousMonthKey(monthKey, Object.keys(liveConfigs));
      if (!fromMonth) return null;
      const rows = rowsOfMonth(allTransactions, fromMonth);
      return { fromMonth, ...computeMonthClosing(liveConfigs[fromMonth], rows) };
    },
    [liveConfigs, allTransactions]
  );

  // ── People ──
  const addPerson = useCallback(
    (name) => {
      const trimmed = name.trim();
      if (!trimmed || getBank(trimmed)) return;
      if (people.some((p) => samePerson(p, trimmed))) return;

      const updated = [...people, trimmed];
      setPeople(updated);
      enqueue({ type: 'savePeople', people: updated, changes: [{ add: trimmed }] });
    },
    [people, setPeople]
  );

  // Removes the name from the people list only. Their transactions stay in the ledger and the
  // sheet, so bank and Savings figures don't change, and adding the same name again brings
  // the full history back (entries are matched by name).
  const deletePerson = useCallback(
    (name) => {
      const trimmed = String(name || '').trim();
      if (!trimmed) return;

      const updated = people.filter((p) => !samePerson(p, trimmed));
      setPeople(updated);
      enqueue({ type: 'savePeople', people: updated, changes: [{ remove: trimmed }] });
    },
    [people, setPeople]
  );

  // ── Months ──
  // Refuses invalid names and months that already exist (the form shows the reason)
  const addMonth = useCallback(
    ({ monthName, ...values }) => {
      const { key, error } = validateNewMonthName(monthName, Object.keys(monthsConfig));
      if (error) return;

      const config = createMonthConfig(key, values);
      setMonthsConfig((prev) => ({ ...prev, [key]: config }));
      setActiveMonth(key);
      enqueue({ type: 'saveConfig', config });
    },
    [monthsConfig, setMonthsConfig, setActiveMonth]
  );

  const updateCurrentMonthConfig = useCallback(
    (updatedFields) => {
      if (!activeMonth) return;
      const config = { ...currentMonthData, ...updatedFields, name: activeMonth };
      delete config.carryFrom; // calculated, not a setting

      setMonthsConfig((prev) => ({ ...prev, [activeMonth]: config }));
      enqueue({ type: 'saveConfig', config });
    },
    [activeMonth, currentMonthData, setMonthsConfig]
  );

  // ── Entries ──
  // `month` in the data is the month of the entry's date, not the month being viewed.
  // `editing` is the entry being changed, or null when adding.
  const saveExpense = useCallback(
    (expenseData, editing = null) => {
      const previousMonth = editing?.month || activeMonth;
      const saved = {
        ...(editing || { id: `tx_${Date.now()}_${randomSuffix()}` }),
        ...expenseData,
        amount: Number(expenseData.amount) || 0,
        month: expenseData.month || previousMonth,
      };
      if (!isSection(saved, 'p2p')) delete saved.kind;

      // If person is new and this is a P2P transaction, add them. Editing an old entry without
      // changing its person must not bring back someone who was deleted from the list.
      const keepsSamePerson =
        isSection(editing, 'p2p') && samePerson(editing.person, expenseData.person);
      if (expenseData.person && isSection(saved, 'p2p') && !keepsSamePerson) {
        addPerson(expenseData.person);
      }

      // A transfer half edited into a normal expense: its other half must go too,
      // otherwise the other bank keeps a credit/debit with no counterpart
      const orphanedPartner =
        isSection(editing, 'transfer') && !isSection(saved, 'transfer')
          ? findTransferPartner(editing, allTransactions)
          : null;
      if (orphanedPartner) delete saved.transferPairId;

      setTransactions((prev) => {
        const rest = orphanedPartner ? prev.filter((t) => t.id !== orphanedPartner.id) : prev;
        return editing ? rest.map((t) => (t.id === saved.id ? saved : t)) : [saved, ...rest];
      });

      enqueue({ type: 'upsertExpense', sheetName: saved.month, tx: saved });
      // The date moved it to another month: remove the old row, after the new one is written
      if (editing && !sameSheet(previousMonth, saved.month)) {
        enqueue({ type: 'deleteExpense', sheetName: previousMonth, rowId: saved.id });
      }
      if (orphanedPartner) {
        enqueue({
          type: 'deleteExpense',
          sheetName: orphanedPartner.month || activeMonth,
          rowId: orphanedPartner.id,
        });
      }
    },
    [activeMonth, allTransactions, addPerson, setTransactions]
  );

  // Transfer between two banks.
  // Adding creates an out/in pair. Editing an existing pair rewrites both halves in place
  // (same row IDs, so the sheet rows are updated, not duplicated). Editing a non-transfer
  // row, or a legacy single-row transfer, into a transfer replaces it with a new pair.
  const saveTransfer = useCallback(
    ({ date, month: dateMonth, fromBank, toBank, amount, description }, editing = null) => {
      const partnerId = isSection(editing, 'transfer') ? getTransferPartnerId(editing.id) : null;
      let outId;
      let inId;
      let transferPairId;
      if (partnerId) {
        const ids = [editing.id, partnerId];
        outId = ids.find((i) => /_out_/i.test(i));
        inId = ids.find((i) => /_in_/i.test(i));
        transferPairId = editing.transferPairId || outId.replace(/^tx_(\d+)_out_/i, 'xfer_$1_');
      } else {
        const now = Date.now();
        const rand = randomSuffix();
        outId = `tx_${now}_out_${rand}`;
        inId = `tx_${now}_in_${rand}`;
        transferPairId = `xfer_${now}_${rand}`;
      }
      const previousMonth = editing?.month || activeMonth;
      const month = dateMonth || previousMonth;

      const base = {
        transferPairId,
        date: formatDisplayDate(date || new Date()),
        month,
        section: 'transfer',
        description: description?.trim() || `Self Transfer: ${fromBank} ➔ ${toBank}`,
        amount: Math.abs(Number(amount)),
        person: '',
        budgetImpact: '',
      };
      const outRecord = { ...base, id: outId, bankAccount: fromBank, flow: 'out' };
      const inRecord = { ...base, id: inId, bankAccount: toBank, flow: 'in' };

      // Rows being replaced (non-transfer row or legacy transfer turned into a new pair)
      const replaced =
        editing && !partnerId
          ? [editing, findTransferPartner(editing, allTransactions)].filter(Boolean)
          : [];
      const removeIds = new Set([outId, inId, ...replaced.map((r) => r.id)]);

      setTransactions((prev) => [
        outRecord,
        inRecord,
        ...prev.filter((t) => !removeIds.has(t.id)),
      ]);
      enqueue({ type: 'upsertExpense', sheetName: month, tx: outRecord });
      enqueue({ type: 'upsertExpense', sheetName: month, tx: inRecord });
      // The date moved the pair to another month: remove both old rows
      if (partnerId && !sameSheet(previousMonth, month)) {
        [outId, inId].forEach((rowId) =>
          enqueue({ type: 'deleteExpense', sheetName: previousMonth, rowId })
        );
      }
      replaced.forEach((row) =>
        enqueue({ type: 'deleteExpense', sheetName: row.month || activeMonth, rowId: row.id })
      );
    },
    [activeMonth, allTransactions, setTransactions]
  );

  // Deleting either half of a transfer deletes both
  const deleteExpense = useCallback(
    (id) => {
      const target = allTransactions.find((t) => t.id === id) || { id, month: activeMonth };
      const partner = isSection(target, 'transfer')
        ? findTransferPartner(target, allTransactions)
        : null;
      const doomed = partner ? [target, partner] : [target];

      setTransactions((prev) => prev.filter((t) => !doomed.some((d) => d.id === t.id)));
      doomed.forEach((row) =>
        enqueue({ type: 'deleteExpense', sheetName: row.month || activeMonth, rowId: row.id })
      );
    },
    [allTransactions, activeMonth, setTransactions]
  );

  const data = useMemo(
    () => ({
      activeMonth,
      setActiveMonth,
      availableMonths,
      currentMonthData,
      isLedgerComplete,
      getCarryForward,
      addMonth,
      updateCurrentMonthConfig,
      transactions,
      saveExpense,
      saveTransfer,
      deleteExpense,
      sectionMetrics,
      banks,
      people,
      peopleMetrics,
      p2pScope,
      setP2pScope,
      addPerson,
      deletePerson,
    }),
    [
      activeMonth,
      setActiveMonth,
      availableMonths,
      currentMonthData,
      isLedgerComplete,
      getCarryForward,
      addMonth,
      updateCurrentMonthConfig,
      transactions,
      saveExpense,
      saveTransfer,
      deleteExpense,
      sectionMetrics,
      banks,
      people,
      peopleMetrics,
      p2pScope,
      setP2pScope,
      addPerson,
      deletePerson,
    ]
  );

  return (
    <SyncContext.Provider value={sync}>
      <DataContext.Provider value={data}>{children}</DataContext.Provider>
    </SyncContext.Provider>
  );
}
