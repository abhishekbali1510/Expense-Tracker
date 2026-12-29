import { useState, useEffect } from 'react';
import { useData, useUI } from '../../hooks';
import { BANKS, BANK_KEYS, NO_BANK, getBank } from '../../config/banks';
import { EXPENSE_SECTIONS } from '../../config/constants';
import { DEFAULT_BANK, DEFAULT_SECTION } from '../../config/defaults';
import { usesSavings } from '../../domain/budget';
import { samePerson } from '../../domain/people';
import { isSection } from '../../domain/transactions';
import {
  toInputDate,
  fromInputDate,
  findMonthForDate,
  findTransferPartner,
  monthKeyToIndex,
} from '../../utils/helpers';

// Every "from ➔ to" pair of banks
const TRANSFER_ROUTES = BANKS.flatMap((from) =>
  BANKS.filter((to) => to !== from).map((to) => ({
    from,
    to,
    id: `${from.key}_TO_${to.key}`,
    label: `Self Transfer (${from.key} ➔ ${to.key})`,
  }))
);

const findRoute = (from, to) =>
  TRANSFER_ROUTES.find((r) => r.from === from && r.to === to) ||
  TRANSFER_ROUTES.find((r) => (from ? r.from === from : r.to === to)) ||
  TRANSFER_ROUTES[0];

// Route of an existing entry: from this half's bank and flow plus the other half's bank.
// Legacy single-row transfers stored the source bank as the person.
function routeOf(tx, transactions) {
  const bank = getBank(tx.bankAccount);
  const source = getBank(tx.person);
  if (source) return findRoute(source, bank);
  const other = getBank(findTransferPartner(tx, transactions)?.bankAccount);
  return tx.flow === 'in' ? findRoute(other, bank) : findRoute(bank, other);
}

const savingsDefault = (bankKey) => (getBank(bankKey)?.p2pUsesSavings ? 'savings' : 'none');

export default function AddEditModal() {
  const {
    transactions,
    saveExpense,
    saveTransfer,
    deleteExpense,
    people,
    addPerson,
    activeMonth,
    availableMonths,
  } = useData();
  const { modalState, closeModal } = useUI();
  const { isOpen, mode, defaultSection, defaultPerson, editingExpense } = modalState;

  const [date, setDate] = useState('');
  const [section, setSection] = useState(DEFAULT_SECTION);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [bankAccount, setBankAccount] = useState(DEFAULT_BANK);
  const [person, setPerson] = useState('');
  const [personError, setPersonError] = useState('');
  const [isCustomPerson, setIsCustomPerson] = useState(false);
  const [customPersonName, setCustomPersonName] = useState('');
  const [flow, setFlow] = useState('out'); // 'in' (received) or 'out' (given)
  const [route, setRoute] = useState(TRANSFER_ROUTES[0]);
  const [budgetImpact, setBudgetImpact] = useState('savings'); // 'savings' (default) | 'none'

  useEffect(() => {
    if (isOpen) {
      if (mode === 'edit' && editingExpense) {
        setDate(toInputDate(editingExpense.date, editingExpense.month || activeMonth));
        setSection(editingExpense.section?.toLowerCase() || DEFAULT_SECTION);
        setDescription(editingExpense.description || '');
        setAmount(editingExpense.amount ? String(editingExpense.amount) : '');
        setBankAccount(editingExpense.bankAccount || DEFAULT_BANK);
        setPerson(editingExpense.person || defaultPerson || people[0] || '');
        setFlow(editingExpense.flow || 'out');
        setIsCustomPerson(false);
        setPersonError('');

        setBudgetImpact(
          editingExpense.budgetImpact ||
            (isSection(editingExpense, 'p2p') && usesSavings(editingExpense) ? 'savings' : 'none')
        );
        setRoute(routeOf(editingExpense, transactions));
      } else {
        const initialSec = defaultSection?.toLowerCase() || DEFAULT_SECTION;
        setDate(toInputDate(new Date(), activeMonth));
        setSection(initialSec);
        setDescription(initialSec === 'transfer' ? TRANSFER_ROUTES[0].label : '');
        setAmount('');
        setBankAccount(DEFAULT_BANK);
        // Preselect the requested person only if they exist, so the dropdown always shows
        // the person that will actually be saved
        const knownDefault = people.find((p) => samePerson(p, defaultPerson));
        setPerson(knownDefault || people[0] || '');
        setPersonError('');
        setFlow('out');
        setRoute(TRANSFER_ROUTES[0]);
        setBudgetImpact(savingsDefault(DEFAULT_BANK));
        setIsCustomPerson(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, mode, defaultSection, defaultPerson, editingExpense, activeMonth]);

  if (!isOpen) return null;

  // The date alone decides the month an entry is saved in, whichever month is being viewed
  const currentMonth = editingExpense?.month || activeMonth;
  const dateMonth = findMonthForDate(date, availableMonths);
  const staysInMonth = monthKeyToIndex(dateMonth.key) === monthKeyToIndex(currentMonth);
  const targetMonth = editingExpense && staysInMonth ? currentMonth : dateMonth.key;
  // Editing within the same month is always allowed, even if that month has no settings row
  const isMonthMissing =
    Boolean(dateMonth.key) && !dateMonth.exists && !(editingExpense && staysInMonth);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!targetMonth || isMonthMissing) return;
    if (!amount || Number(amount) <= 0) return;

    if (section === 'transfer') {
      saveTransfer(
        {
          date: fromInputDate(date),
          month: targetMonth,
          fromBank: route.from.key,
          toBank: route.to.key,
          amount: Math.abs(Number(amount)),
          description,
        },
        editingExpense
      );
      closeModal();
      return;
    }

    let finalPerson = person;
    if (section === 'p2p') {
      if (isCustomPerson) {
        finalPerson = customPersonName.trim();
      }
      if (!finalPerson) {
        setIsCustomPerson(true);
        setPersonError('Choose a person or add a new one.');
        return;
      }
      if (isCustomPerson) addPerson(finalPerson);
    }

    saveExpense(
      {
        date: fromInputDate(date),
        month: targetMonth,
        section: section.toLowerCase(),
        description: description.trim() || (section === 'p2p' ? `${finalPerson} transfer` : 'Expense'),
        amount: Math.abs(Number(amount)),
        bankAccount,
        flow,
        ...(section === 'p2p'
          ? {
              person: finalPerson,
              budgetImpact: getBank(bankAccount)?.p2pUsesSavings ? budgetImpact : 'none',
            }
          : {}),
      },
      editingExpense
    );
    closeModal();
  };

  const bank = getBank(bankAccount);
  const isEditing = mode === 'edit' && editingExpense;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4">
      {/* Backdrop */}
      <div
        onClick={closeModal}
        className="fixed inset-0 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-sm transition-opacity"
      />

      {/* Modal Dialog */}
      <div
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
        className="relative w-full max-w-md mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-2xl shadow-black/20 dark:shadow-black/80 max-h-[95vh] min-[105rem]:max-h-full overflow-y-auto no-scrollbar"
      >
        {/* Header */}
        <div className="mb-2 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              {isEditing ? 'Edit Expense Record' : 'Quick Expense Entry'}
            </h2>
            <p className="text-[10px] text-slate-500 dark:text-slate-400">Single transaction row</p>
          </div>
          <button
            onClick={closeModal}
            className="flex h-7 w-7 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-2">
          {/* Amount (Hero Input) */}
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Amount (₹)
            </label>
            <div className="relative mt-0.5">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-lg font-bold text-sky-600 dark:text-sky-400">
                ₹
              </span>
              <input
                type="number"
                step="any"
                required
                autoFocus
                placeholder="0"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 py-1.5 pl-7 pr-3 text-xl font-black text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-600 outline-none focus:border-sky-500"
              />
            </div>
          </div>

          {/* Section Picker */}
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Section
            </label>
            <div className="mt-0.5 grid grid-cols-3 sm:grid-cols-6 gap-1.5">
              {EXPENSE_SECTIONS.map((sec) => {
                const isSelected = section === sec.key;
                return (
                  <button
                    key={sec.key}
                    type="button"
                    onClick={() => {
                      setSection(sec.key);
                      if (sec.key === 'transfer') {
                        if (!description || description.startsWith('Self Transfer')) {
                          setDescription(route.label);
                        }
                      }
                    }}
                    className={`rounded-xl py-1.5 text-[11px] font-bold transition ${
                      isSelected
                        ? 'bg-sky-500 text-slate-950 shadow-md ring-1 ring-sky-400'
                        : 'border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    {sec.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Section-Specific Selector: Self Transfer Direction VS Transaction Flow */}
          {section === 'transfer' ? (
            <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 dark:bg-sky-950/20 p-2.5 space-y-1.5">
              <label className="block text-[10px] font-bold uppercase tracking-wider text-sky-600 dark:text-sky-400">
                Transfer Direction
              </label>
              <div className="grid grid-cols-2 gap-2">
                {TRANSFER_ROUTES.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setRoute(r);
                      setDescription(r.label);
                    }}
                    className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-bold transition ${
                      route === r
                        ? 'bg-sky-500 text-slate-950 shadow-md ring-2 ring-sky-400'
                        : 'border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <span className={`font-black ${route === r ? '' : r.from.colors.text}`}>{r.from.key}</span>
                    <span>➔</span>
                    <span className={`font-black ${route === r ? '' : r.to.colors.text}`}>{r.to.key}</span>
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                Debits {route.from.key} and credits {route.to.key}. Budget categories remain untouched.
              </p>
            </div>
          ) : (
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Transaction Flow
              </label>
              <div className="mt-0.5 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setFlow('out')}
                  className={`rounded-xl py-1.5 text-xs font-bold transition ${
                    flow === 'out'
                      ? 'bg-rose-500 text-white shadow-sm'
                      : 'border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {section === 'p2p' ? '- Given / Outflow' : '- Outflow / Expense'}
                </button>
                <button
                  type="button"
                  onClick={() => setFlow('in')}
                  className={`rounded-xl py-1.5 text-xs font-bold transition ${
                    flow === 'in'
                      ? 'bg-emerald-500 text-slate-950 shadow-sm'
                      : 'border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {section === 'p2p' ? '+ Received / Inflow' : '+ Inflow / Add'}
                </button>
              </div>
            </div>
          )}

          {/* If P2P Section Selected: Counterparty */}
          {section === 'p2p' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 p-2.5">
              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Person / Account
                  </label>
                  <button
                    type="button"
                    onClick={() => setIsCustomPerson(!isCustomPerson)}
                    className="text-[10px] text-sky-600 dark:text-sky-400 font-bold hover:underline"
                  >
                    {isCustomPerson ? '← Select Existing' : '+ New Person'}
                  </button>
                </div>

                {isCustomPerson ? (
                  <input
                    type="text"
                    required
                    placeholder="Type new person name..."
                    value={customPersonName}
                    onChange={(e) => setCustomPersonName(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:border-sky-500"
                  />
                ) : (
                  <select
                    value={person}
                    onChange={(e) => {
                      setPerson(e.target.value);
                      setPersonError('');
                    }}
                    className="mt-1 w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:border-sky-500"
                  >
                    {/* The current value is always an option, so what's shown is what's saved */}
                    {!person && <option value="">Select a person…</option>}
                    {person && !people.includes(person) && <option value={person}>{person}</option>}
                    {people.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                )}
                {personError && (
                  <p role="alert" className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                    {personError}
                  </p>
                )}
              </div>

              {/* Budget Impact Bucket: Savings vs None */}
              <div className="mt-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Budget Impact
                  </label>
                  <span className="text-[9px] font-medium text-slate-500 dark:text-slate-400">
                    {bank?.p2pUsesSavings
                      ? budgetImpact === 'savings'
                        ? `Debits / Credits ${bank.key} Savings`
                        : 'Pure bank cashflow only'
                      : bankAccount === NO_BANK
                      ? 'No bank or budget impact'
                      : `${bankAccount} (No savings impact)`}
                  </span>
                </div>
                {bank?.p2pUsesSavings ? (
                  <div className="mt-1 grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setBudgetImpact('savings')}
                      className={`rounded-lg py-1 px-2 text-[11px] font-bold transition flex items-center justify-center gap-1.5 ${
                        budgetImpact === 'savings'
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/40 shadow-sm'
                          : 'border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      <span>🏦</span>
                      <span>{bank.key} Savings (Default)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBudgetImpact('none')}
                      className={`rounded-lg py-1 px-2 text-[11px] font-bold transition flex items-center justify-center gap-1.5 ${
                        budgetImpact === 'none'
                          ? 'bg-slate-200 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-700 shadow-sm'
                          : 'border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      <span>🚫</span>
                      <span>None (Pure Cash)</span>
                    </button>
                  </div>
                ) : bankAccount === NO_BANK ? (
                  <div className="mt-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[10px] text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                    <span>💡</span>
                    <span>Off-the-books: Updates person's balance only without touching any bank.</span>
                  </div>
                ) : (
                  <div className="mt-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900/60 px-2.5 py-1.5 text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <span>ℹ️</span>
                    <span>P2P from {bankAccount} does not touch your Savings budget.</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Description */}
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Description / Item
            </label>
            <input
              type="text"
              required
              placeholder={
                section === 'wants'
                  ? 'e.g. Chicken / Roti / Ras Malai'
                  : section === 'essentials'
                  ? 'e.g. Petrol / Groceries'
                  : 'e.g. SIP / RD / Transfer'
              }
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-0.5 w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-600 outline-none focus:border-sky-500"
            />
          </div>

          {/* Date & Bank Account */}
          <div className={section === 'transfer' ? 'space-y-1' : 'grid grid-cols-2 gap-2'}>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Date
              </label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                onClick={(e) => {
                  try {
                    e.currentTarget.showPicker?.();
                  } catch {
                    // Fallback for browsers that disallow programmatic showPicker
                  }
                }}
                className="mt-0.5 w-full cursor-pointer rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:border-sky-500 [color-scheme:light] dark:[color-scheme:dark]"
              />
            </div>

            {section !== 'transfer' && (
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Bank Account
                </label>
                <div className="mt-0.5 flex gap-1.5">
                  {(section === 'p2p' ? [...BANK_KEYS, NO_BANK] : [...BANK_KEYS].reverse()).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => {
                        setBankAccount(b);
                        if (section === 'p2p') {
                          setBudgetImpact(savingsDefault(b));
                        }
                      }}
                      className={`flex-1 rounded-xl py-1.5 text-xs font-bold transition ${
                        bankAccount === b
                          ? 'bg-sky-500 text-slate-950 ring-1 ring-sky-400'
                          : 'border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {b === NO_BANK ? 'None (Cash)' : b}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {isMonthMissing ? (
            <p role="alert" className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
              {dateMonth.key} isn&apos;t set up yet. Add it in ⚙️ Settings first, or pick another date.
            </p>
          ) : (
            dateMonth.key &&
            !staysInMonth && (
              <p role="status" className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                {isEditing
                  ? `This will move from ${currentMonth} to ${targetMonth}, based on its date.`
                  : `This will be saved in ${targetMonth}, based on its date (you're viewing ${currentMonth}).`}
              </p>
            )
          )}

          {/* Action Buttons */}
          <div className="mt-2.5 flex items-center justify-between gap-2.5 pt-1.5">
            {isEditing ? (
              <button
                type="button"
                onClick={() => {
                  deleteExpense(editingExpense.id);
                  closeModal();
                }}
                className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 transition"
              >
                Delete
              </button>
            ) : (
              <button
                type="button"
                onClick={closeModal}
                className="rounded-xl border border-slate-200 dark:border-slate-800 px-3.5 py-2 text-xs font-bold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition"
              >
                Cancel
              </button>
            )}

            <button
              type="submit"
              disabled={isMonthMissing}
              className="flex-1 rounded-xl bg-sky-500 py-2 text-xs font-bold text-slate-950 shadow-md shadow-sky-500/20 hover:bg-sky-400 active:scale-95 transition disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100"
            >
              {section === 'transfer'
                ? '⇄ Confirm Transfer'
                : isEditing
                ? 'Save Changes'
                : 'Confirm & Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
