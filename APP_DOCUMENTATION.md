# 📱 Expense Tracker PWA — Complete System Architecture & AI Context

> **Purpose of this document**: This is the single source of truth for the Expense Tracker application. Feed this document into any AI assistant (ChatGPT, Claude, Cursor, Antigravity, Gemini) or use it for onboarding to get full context on the business logic, financial math, architecture, and quirks of this project.

---

## 1. Executive Summary & Core Philosophy

**Expense Tracker** is a mobile-first Progressive Web App (PWA) tailored for personal finance, built with **React 19**, **Vite 6**, and **Tailwind CSS v4**, backed by **Google Sheets** via a serverless **Google Apps Script (GAS)** Web App.

### Core Paradigms:
1. **50-30-10-10 Envelope Budgeting**: Monthly income is apportioned across 4 envelopes:
   * **Essentials (50%)**: Food, rent, utilities, groceries, EMIs, family support.
   * **Savings (30%)**: Liquid emergency reserves and short-term capital.
   * **Wants (10%)**: Lifestyle, dining out, entertainment, shopping.
   * **Invest (10%)**: Mutual funds (MF), stocks, long-term wealth assets.
2. **Dual-Bank Real-World Cashflow (Passbook Engine)**:
   * **HDFC Bank**: Primary salary account, credit card bills, large P2P flows, and liquid savings. Base salary is credited directly to HDFC.
   * **SBI Bank**: Daily UPI spends, small payments, and stock/mutual fund debits.
   * **Self-Transfers (HDFC ⇄ SBI)**: Neutral across the net worth; transfers cash between accounts without double-counting as an expense or impacting budget envelopes.
3. **P2P (Person-to-Person) Lending & Debt Engine**:
   * Tracks receivables (money you gave to friends/family/colleagues) and payables (money you owe or borrowed).
   * Follows Splitwise convention:
     * **Outflow (`flow: 'out'`)**: Money given to a person (They owe you / Receivable).
     * **Inflow (`flow: 'in'`)**: Money received from a person (Settlement / Payable).
     * $\text{Net} = \text{Outflow} - \text{Inflow}$. $\text{Net} > 0$ = Green (They owe you); $\text{Net} < 0$ = Red (You owe them).
4. **Human-Readable Database**:
   * Google Sheets acts as the database. Each month is partitioned into its own tab (e.g., `Nov-2026`, `Dec-2026`).
   * A dedicated `Config` tab persists monthly salary, percentage splits, previous carry-forwards, bank configurations, and person rosters.

---

## 2. Financial Math & Calculation Engine

All calculations are pure functions in `src/domain/` (`budget.js`, `people.js`), called from `useMemo` hooks in `src/context/DataProvider.jsx`.

### A. Envelope Allocation & Remaining Balances
For any given month:
$$\text{Allocated}(\text{bucket}) = \text{Math.round}\left(\frac{\text{MonthlyBase} \times \text{Percentage}}{100}\right)$$
$$\text{Envelope Remaining} = \text{Allocated} + \text{PrevCarry} - \text{Spent}$$

* **Essentials, Wants, Invest**:
  * An expense debits the envelope if `tx.section === bucket`.
  * If `flow === 'in'` (e.g. refund/cashback), it credits the envelope ($\text{Spent} \mathrel{-}= \text{Amount}$).
* **Savings Envelope (The P2P Bridge Rule)**:
  * In addition to normal `savings` transactions, **HDFC P2P transactions draw from or restore the Savings envelope**:
    * When money is given to someone from HDFC (`flow === 'out'`), it debits Savings ($\text{Spent} \mathrel{+}= \text{Amount}$).
    * When someone repays money into HDFC (`flow === 'in'`), it restores Savings ($\text{Spent} \mathrel{-}= \text{Amount}$).
  * **Strict Exceptions**:
    1. **SBI P2P transactions NEVER touch Savings**: SBI is strictly for daily UPI.
    2. **`budgetImpact === 'none'`**: If explicitly opted out, it touches only the bank cashflow, not Savings.
    3. **`None (Cash)` Bank**: Off-the-books transactions touch neither bank nor budget envelopes.
    4. **Opening Balances**: Transactions with `kind === 'opening'` establish counterparty debt without affecting monthly envelope spending.

* **Used %** (dashboard bar) is `Spent / (Allocated + PrevCarry)`, limited to 0–100%. If nothing is available and Remaining is negative, it shows 100%.
* **PrevCarry is calculated, not stored** (envelopes and banks): it is the closing figure of the previous configured month. See rule 9 in section 5.

### B. Dual-Bank Passbook Calculations
$$\text{HDFC Available} = \text{HDFC StartBal} + \text{MonthlyBase} + \text{HDFC PrevCarry} + \sum \text{HDFC Inflows} - \sum \text{HDFC Outflows}$$
$$\text{SBI Available} = \text{SBI StartBal} + \text{SBI PrevCarry} + \sum \text{SBI Inflows} - \sum \text{SBI Outflows}$$

* **Self-Transfers**:
  * HDFC ➔ SBI: Appears as Outflow from HDFC and Inflow into SBI.
  * SBI ➔ HDFC: Appears as Outflow from SBI and Inflow into HDFC.
  * **How the two rows are linked**: they share a timestamp and random suffix in their Row IDs: `tx_<time>_out_<rand>` (debit) and `tx_<time>_in_<rand>` (credit). `getTransferPartnerId()` / `findTransferPartner()` in `src/utils/helpers.js` derive one from the other. The IDs are stored in the sheet, so the link survives reloads and other devices. (`transferPairId` is also set locally, but it isn't saved to the sheet, so it's only a fallback.)
  * **Edit**: editing either row rewrites **both** rows in place (same IDs → sheet rows updated, never duplicated). Changing direction swaps the banks on both rows.
  * **Delete**: deleting either row deletes both.
  * **Changing section**: a transfer row edited into a normal expense deletes its other half; a normal expense (or a legacy single-row transfer) edited into a transfer is replaced by a new pair.

---

## 3. Technology Stack & Directory Structure

```
Expense Tracker/
├── .env.example              # Template for environment variables
├── .env.local                # Local environment (VITE_GAS_WEBAPP_URL) - gitignored
├── vercel.json               # SPA routing rewrite for Vercel deployment
├── vite.config.js            # Vite 6 + Tailwind 4 + PWA Workbox config
├── package.json              # Dependencies: React 19, react-router-dom, vite-plugin-pwa
├── gas/
│   ├── Code.gs               # Serverless Google Apps Script backend source
│   └── Code.test.js          # Runs Code.gs against an in-memory spreadsheet
├── public/
│   ├── _redirects            # SPA routing rewrite for Netlify
│   ├── favicon.svg           # Logo (budget ring + receipt); also shown in the header. The PNGs are drawn from it
│   ├── apple-touch-icon.png  # 180x180 iOS home screen icon
│   └── icons/                # High-res PWA launcher icons
│       ├── icon-192x192.png  # Chrome / Android launcher
│       ├── icon-512x512.png  # High-DPI splash icon
│       └── icon-maskable-512x512.png # Adaptive maskable Android icon
└── src/
    ├── main.jsx              # React 19 entry point
    ├── App.jsx               # BrowserRouter & Route declarations
    ├── index.css             # Tailwind v4 import, custom scrollbar utilities
    ├── types.js              # JSDoc types: Transaction, MonthConfig, Bank (checked via jsconfig.json)
    ├── config/
    │   ├── banks.js          # The list of bank accounts (the only place banks are defined)
    │   ├── defaults.js       # Default section, bank, budget split; createMonthConfig()
    │   ├── budgetConfig.js   # The four budgets: labels, icons, colours
    │   └── constants.js      # Section picker options, localStorage keys
    ├── domain/               # Pure calculations, no React or storage (unit tested)
    │   ├── budget.js         # Budgets, bank balances, month closing, automatic carry-forward
    │   ├── people.js         # P2P totals per person, name matching
    │   ├── search.js         # searchTransactions(): the filter behind the search box
    │   └── transactions.js   # Row normalising, opening-balance marker
    ├── context/
    │   ├── AppProvider.jsx   # Combines the three providers below
    │   ├── DataProvider.jsx  # Months, entries, people, calculated figures and all actions
    │   ├── UIProvider.jsx    # Which modal is open, and the search text
    │   ├── ThemeProvider.jsx # Light / dark
    │   └── contexts.js       # Contexts and their hooks (re-exported from src/hooks)
    ├── services/
    │   └── gasApi.js         # REST client for the Apps Script Web App; attaches the access key
    ├── sync/
    │   ├── outbox.js         # Persistent queue of unsynced writes (retry, coalescing, overlay)
    │   └── useSheetSync.js   # When to refresh, stale-result guard, access key, sync status
    ├── utils/
    │   ├── helpers.js        # Currency formatters (₹ INR), date helpers, validators
    │   └── storage.js        # readJSON(): safe localStorage reads with a fallback
    ├── components/
    │   ├── SearchBox.jsx     # Search box above every entry list
    │   ├── layout/
    │   │   ├── Layout.jsx    # App shell; shows AccessGate instead of pages while locked
    │   │   ├── Header.jsx    # Month picker, sync indicator (unsynced count + Retry)
    │   │   ├── AccessGate.jsx# "Enter Access Key" unlock screen
    │   │   └── BottomNav.jsx # Bottom navigation (Dashboard, P2P, Config)
    │   └── modals/
    │       ├── AddEditModal.jsx      # Unified modal for Adding/Editing Expenses & Transfers
    │       ├── BankLedgerModal.jsx   # Passbook drawer showing all debits/credits per bank
    │       ├── PersonLedgerModal.jsx # Individual counterparty transaction statement
    │       └── MonthConfigModal.jsx  # Month settings (Base salary, carry forwards, splits)
    └── pages/
        ├── Dashboard.jsx     # View 1: Bank Cards + 4 Budget Envelopes
        ├── SectionDetail.jsx # View 2: Detailed category envelope view with transaction list
        └── P2PDashboard.jsx  # View 3: Counterparty matrix, overall debt balances, settle-up
```

### State
Components read state through four hooks from `src/hooks`, so each re-renders only when its part changes: `useData()`, `useSync()`, `useUI()` and `useTheme()`. Actions such as `saveExpense(data, editing)` don't touch the UI; the form that calls them closes itself.

### Adding a bank
1. Append an entry to `BANKS` in `src/config/banks.js`. The dashboard, forms, transfers, passbook, settings and calculations all follow that list.
2. The deployed `Code.gs` must support extra banks (`extraBankColumns`). It then adds `<KEY> Balance` and `<KEY> Carry` columns to `Config` the next time a month's settings are saved.

`receivesIncome` marks the bank that gets the monthly income. `p2pUsesSavings` marks banks whose P2P entries count against Savings.

---

## 4. Google Apps Script & Sheets Architecture (`gas/Code.gs`)

The backend runs on Google Apps Script deployed as a Web App with access set to:
* **Execute as**: `Me`
* **Who has access**: `Anyone`

### Access Control (Access Key)
"Anyone" access means the Web App URL itself is public (it is compiled into the client bundle, since all `VITE_*` variables are). Data is protected by a shared **access key** instead:
* The key is stored in the Apps Script project under **Project Settings → Script Properties → `API_TOKEN`**. It is never in `.env` or the repo.
* Every request must carry it: POST bodies include `token`, GET requests include `?token=`. `checkAuth()` compares it in constant time.
* Missing or wrong key → `{ success: false, code: 'UNAUTHORIZED', error }`. If no `API_TOKEN` property exists, **all requests are refused** (fails closed).
* Client side, the key is entered once per device on the **Enter Access Key** screen (`AccessGate.jsx`). It is checked against the server (`getConfigs`) before being saved to `localStorage` (`et_api_token`). Settings → **Forget on this device** removes it.
* Any `UNAUTHORIZED` response puts the app into the locked state (`isLocked`); cached data and queued changes are kept and sync after unlocking.
* Rotating the key: change `API_TOKEN` in Script Properties; every device is then locked out until the new key is entered.

### Sheet Tabs:
1. **Monthly Tabs (e.g. `Nov-2026`)**:
   | Col A | Col B | Col C | Col D | Col E | Col F | Col G | Col H | Col I |
   |---|---|---|---|---|---|---|---|---|
   | **Row ID** | **Date** | **Section** | **Description** | **Bank Account** | **Amount** | **Flow** | **Person** | **Budget Impact** |
   | `tx_...` | `10-Nov` | `p2p` | `balance` | `SBI` | `30000` | `in` | `Person A` | `none` |

   Opening balances have `opening` in **Budget Impact**; the app reads that as `kind: 'opening'`. Older rows without it are recognised by the description `Previous / Opening Balance` (`normalizeTransaction()` in `src/domain/transactions.js`).

2. **`Config` Tab**:
   One row per month (`Month`, `Monthly Base`, the four percentages, the four envelope carries, HDFC/SBI balance and carry), plus a special row `__PEOPLE__` whose second column stores the comma-separated counterparty list (e.g. `Person A, Person B`).
   The carry columns are only used for the **first** month. For later months they are a snapshot from the last time that month's settings were saved, and may differ from what the app shows.

### API Actions:
All actions require the access key (`token`), see *Access Control* above.
* **`GET ?action=getSnapshot&token=…&rev=…`**: Everything the app shows, in one request: `configs`, `people`, `rows` (every row of every `MMM-YYYY` tab, plus P2P rows from any other tab) and `rev`, a fingerprint of the content. If the `rev` sent still matches, the answer is only `{ success, unchanged: true, rev }`.
* **`GET ?action=getExpenses&sheetName=Nov-2026&token=…`**: Returns all rows for the month. Only used as a fallback, see *Reads* below.
* **`GET ?action=getConfigs&token=…`**: Returns all month configs and registered people.
* **`GET ?action=getAllP2P&token=…`**: Returns all P2P transactions across all monthly tabs for cumulative cross-month calculations. Only used as a fallback.
* **`POST { action: 'upsertExpense', token, sheetName, row }`**: Inserts the row, or replaces the row with the same `row.rowId`. **Idempotent**, so retries never duplicate. (`addExpense` / `updateExpense` are kept as aliases with the same upsert behaviour.)
* **`POST { action: 'deleteExpense', token, sheetName, rowId }`**: Deletes the row matching `rowId`. **Idempotent**: an already-missing row returns success.
* **`POST { action: 'saveConfig', token, config }`**: Writes month config to `Config` tab.
* **`POST { action: 'savePeople', token, people, changes }`**: Updates `__PEOPLE__` in `Config`. `changes` (`[{ add: name }, { remove: name }]`) is applied to the list in the sheet, so names added on another device are kept. The full `people` list is used only if the sheet has no list yet, or when `changes` is missing (older app versions).
* **Writes are locked**: `doPost` takes the script lock, so writes from different devices run one at a time. If the lock isn't free within 10 seconds it returns an error, and the outbox retries.
* **Reads never change the sheet.** A duplicate month row in `Config` is merged in the response and removed the next time that month's settings are saved.
* **Bad writes are refused**: a missing `sheetName`, `Config`, or a new tab not named `MMM-YYYY` returns an error, and no tab is created.

---

## 4a. Sync Engine: Outbox & Refresh (`src/sync/outbox.js`)

The app is **local-first**: every change is applied to React state (persisted in `localStorage`) immediately, then written to Google Sheets through a persistent **outbox**.

### Writes (Outbox)
* Mutations (`saveExpense`, `saveTransfer`, `deleteExpense`, `addMonth`, `updateCurrentMonthConfig`, `addPerson`, `deletePerson`) call `enqueue(op)`. Op types: `upsertExpense { sheetName, tx }`, `deleteExpense { sheetName, rowId }`, `saveConfig { config }`, `savePeople { people, changes }`.
* The queue is stored in `localStorage` (`et_outbox_v1`), so it survives network failures, Apps Script errors, closed tabs and reloads.
* Ops are sent **one at a time, in order**. A failed op stays at the head of the queue and is retried with backoff (3s → 10s → 30s → 60s), on the browser `online` event, on window focus, when the app starts, and via the header **Retry** button. Ops are never dropped.
* **Coalescing** (the op currently in flight is never modified):
  * a second `upsertExpense` of the same row replaces the pending one's data;
  * `deleteExpense` removes pending upserts of that row, then queues the delete;
  * `saveConfig` is last-write-wins per month;
  * pending `savePeople` ops are merged, keeping every add and remove in order.
* An `UNAUTHORIZED` response pauses the queue (`authBlocked`) until a valid key is entered.
* Because the server endpoints are idempotent, resending after a lost response cannot create duplicate rows.

### Reads (`useSheetSync.js`)
* Runs when the app opens, on focus/visibility, every 2 minutes while visible (`REFRESH_INTERVAL_MS`), and once the outbox drains. Events that coincide share one request. Switching months sends nothing, since every month is already loaded.
* Each refresh is one `getSnapshot` request (`fetchSnapshot()`), and replaces the whole local ledger, because carry-forwards need every month's entries. It sends the `rev` it last applied; on `unchanged` no state is touched and nothing re-renders. After a local write the `rev` is not sent, so the next refresh is a full one.
* **Fallback:** if the deployed script predates `getSnapshot`, `fetchSnapshot()` reads `getConfigs`, then each configured month with `getExpenses`, plus `getAllP2P`. If any month fails, the whole read counts as failed and local rows are kept.
* `et_all_months_loaded_v1` records that this device holds every month. Until it does, the carries saved in `Config` are shown, so a partial ledger never produces a wrong total.
* Fetched rows are passed through `overlayPendingRows()`: pending upserts are re-applied and pending deletes removed, so **a refresh can never wipe a change that hasn't synced yet**. Rows are matched by ID **and** month, because moving an entry is an upsert in one tab plus a delete in another. Pending month configs and people changes (`overlayPendingPeople()`) are re-applied the same way.
* If any write (local enqueue or successful server write) happened after the GET started (`getLastWriteAt()`), the result is discarded as possibly stale.

### Sync Status (`syncStatus` in context, shown in the header)
| Status | Meaning |
|---|---|
| `local` | No Apps Script URL configured; data lives only on this device |
| `locked` | Access key missing or rejected |
| `syncing` | Writes in flight or a foreground refresh running |
| `pending` | `pendingCount` changes waiting to retry (`syncError` has the reason); **Retry** shown |
| `error` | Last refresh from the sheet failed; **Retry** shown |
| `synced` | Everything on this device is saved to the sheet |

### Offline / PWA Caching
The service worker precaches only the app shell. **Apps Script responses are intentionally not cached** (a stale cached copy would overwrite newer data, and financial data shouldn't sit in the SW cache). `main.jsx` deletes the legacy `gas-api-cache` left by older builds. Offline reads come from `localStorage`; offline writes wait in the outbox.

---

## 5. Key Domain Rules & Quirks (Critical Context for Future Sessions)

1. **Why Only HDFC P2P Touches Savings**:
   * The user uses **SBI exclusively for small UPI daily spends** and **HDFC for primary capital/savings**.
   * When lending large amounts to friends/family, the funds leave HDFC and should temporarily deplete the Savings envelope.
   * If a transaction is done from SBI, it must **never** touch the Savings envelope.
2. **P2P Person Selection**:
   * There is no hard-coded default person. The Add form preselects the requested person only if they're in the people list, otherwise the first person; an empty list shows "Select a person…".
   * The dropdown always contains its current value, so the person shown is the person saved. Saving a P2P entry without a person is blocked and switches to "+ New Person".
   * **Deleting a person removes only their name** from the people list (`__PEOPLE__`). Their entries stay in the ledger and the sheet, so bank balances and Savings don't change. Adding the same name again (case and surrounding spaces ignored) shows the full history again.
   * The `__PEOPLE__` row is the only source of people. Names are not picked up from P2P rows, so a person typed only into a monthly tab appears once their name is added in the P2P Hub.
   * Editing an old entry without changing its person doesn't bring a deleted person back.
3. **The "None (Cash)" Bank Option**:
   * In P2P lending, sometimes an adjustment, waiver, or opening debt entry needs to be recorded without withdrawing cash from HDFC or SBI.
   * Choosing **`None (Cash)`** updates the person's net balance without debiting any bank account or budget envelope.
4. **Small Historical Sheet Discrepancy**:
   * The legacy spreadsheet's "sum of remaining envelopes" differed by a few rupees from the cashflow math, caused by odd-rupee P2P transfers in the month before migration.
   * It was reconciled by adjusting the HDFC Prev Carry of the first migrated month, so small differences against the legacy sheet before that month are expected.
5. **SBI Passbook Sign Convention in Legacy Sheets**:
   * In the legacy spreadsheet, SBI credits were entered as negative values. In this app, incoming money is cleanly normalized with `flow: 'in'` (positive credit).
6. **Month Settings Validation**:
   * The four budget percentages must total exactly 100%. Save is disabled in both the Edit and Add Month forms until they do.
   * A new month's name must be `MMM-YYYY` with a real month. It is stored in canonical form (`nov-2026` → `Nov-2026`). A month that already exists is refused; change it through Edit. The check is `validateNewMonthName()` in `helpers.js`, used by both the form and `addMonth`.
7. **Damaged Local Data**:
   * Saved JSON is read with `readJSON()`, which falls back to empty data instead of crashing. The next refresh reloads from the sheet.
   * The unreadable text is copied to `<key>_corrupt` in `localStorage` for manual recovery. This matters most for the outbox (`et_outbox_v1_corrupt`), which may hold changes that never reached the sheet.
8. **The Date Decides the Month**:
   * An entry is saved in the month of its **date**, whichever month is selected in the header. Example: viewing `Jan-2027` and adding an expense dated 31 Dec 2026 saves it in `Dec-2026`. This applies to expenses, P2P entries, self-transfers and opening balances (dated today). The form says so when the month differs from the one being viewed.
   * Changing an entry's date to another month **moves** it: the row is written to the new tab first, then deleted from the old one. Both halves of a transfer move together.
   * If that month isn't set up, saving is blocked until it's added in Settings (`findMonthForDate()` in `helpers.js`).
   * The sheet still stores `dd-MMM`; the tab name gives the year. For older rows sitting in a neighbouring tab, the year closest to the tab's month is used (`31-Dec` in `Jan-2027` = 2026).
9. **Carry-Forward Is Automatic**:
   * Every month opens with the closing figures of the month before it. Adding, editing, moving or deleting an entry, or changing a month's settings, updates all later months at once. There is no button or setting for it.
   * `withAutoCarries()` in `src/domain/budget.js` calculates this from the oldest month forward. Nothing is written to the sheet. "The month before" is the nearest earlier configured month, so a gap is skipped.
   * The **first month** has nothing before it, so its carries are typed in Settings. In all other months the carry fields are read-only.
   * A bank's starting balance is added **on top of** the carry, so it should be 0 in later months unless extra money really came in.
10. **Search**:
   * The box sits above the entries in a budget section, a bank passbook and a person's history. It filters only what that list already shows: the selected month, the passbook tab, or the person's Overall / month choice.
   * Every typed word must match (`searchTransactions()` in `src/domain/search.js`). A word matches if the description, person or date contains it, ignoring capitals. There is no spelling correction.
   * A plain number matches the exact amount (`500` finds ₹500, not ₹1,500) or a number in the description. It never matches a date; use `12-nov` or `nov`.
   * The text is shared by all lists and stays until cleared with ✕. It is kept in memory only, so a reload starts empty.
   * Totals and balances are never filtered. Counts show "4 of 12", and the carry-forward row is hidden while searching.
11. **PWA Scrollbar Fix**:
   * Tailwind CSS v4 requires `-ms-overflow-style: none !important; scrollbar-width: none !important;` and `::-webkit-scrollbar { display: none !important; }` defined under `.no-scrollbar` in [`src/index.css`](file:///c:/Users/LENOVO/Desktop/Abhishek/Projects/Expense%20Tracker/src/index.css). Standard Tailwind `[&::-webkit-scrollbar]:hidden` is invalid CSS.

12. **Large Monitors**:
   * From 1680px wide, `#root` is enlarged with CSS `zoom` (1.25, 1.4 or 1.8 by window size, in `src/index.css`), so the laptop layout fills the screen. Smaller windows are unchanged.
   * `vh` and `vw` grow with zoom, so any `vh` height also needs a percentage version from that width (`min-[105rem]:max-h-[88%]`; 105rem = 1680px, in rem so it sorts after `md`).

---

## 6. How to Run, Test & Deploy

### Local Development
```bash
# 1. Install dependencies
npm install

# 2. Configure environment
# Ensure .env.local (gitignored) contains your deployment URL:
VITE_GAS_WEBAPP_URL=https://script.google.com/macros/s/<YOUR_DEPLOYMENT_ID>/exec

# 3. Start dev server
npm run dev
```

On first launch the app shows **Enter Access Key**; enter the `API_TOKEN` value (see below).

### Backend Setup / Update (`gas/Code.gs`)
1. Open the Google Sheet → **Extensions → Apps Script**, paste `gas/Code.gs`.
2. **Project Settings → Script Properties → Add property**: `API_TOKEN` = a long random string (e.g. output of `openssl rand -hex 24`). Keep it in a password manager.
3. **Deploy → Manage deployments → Edit → Version: New version → Deploy**, keeping the same deployment so the URL doesn't change.
4. Enter the key once on each device.

> Until `API_TOKEN` is set and the new version deployed, the new client can't sync (it will show *Locked* or the old server will ignore the key). Deploy the backend first.

### Data Hygiene
* Never commit sheet exports or real data. `live_expenses.json`, `Expense Manager.html` and `*.export.json` are gitignored.
* Never put the access key, deployment URL or real names/balances in docs or code.

### Production Build & Deploy
```bash
# Test, then check the production build
npm test          # unit tests (Vitest)
npm run lint
npm run build

# Push to GitHub (triggers automatic Vercel deployment)
git add .
git commit -m "Your update message"
git push origin master
```

### Mobile PWA Installation
* **Android**: Open the Vercel URL in Chrome ➔ Tap 3 dots ➔ **"Install app"**.
* **iOS**: Open in Safari ➔ Tap Share button ➔ **"Add to Home Screen"**.
