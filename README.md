# 💰 Expense Tracker PWA

A **mobile-first Progressive Web App** for personal expense tracking, built with the **50/30/10/10 budgeting framework** and backed by **Google Sheets** as a human-readable database.

> 📖 **Full AI Context & Architecture Reference**: For deep architectural details, financial accounting math, Google Apps Script API contracts, and domain rules, please read [APP_DOCUMENTATION.md](./APP_DOCUMENTATION.md).

## Tech Stack

| Layer          | Technology                                  |
| -------------- | ------------------------------------------- |
| **Frontend**   | React 19 · Vite 6 · Tailwind CSS 4         |
| **PWA**        | vite-plugin-pwa (Workbox)                   |
| **Backend**    | Google Apps Script Web App (serverless)     |
| **Database**   | Google Sheets (monthly partitioned ledger)  |
| **Hosting**    | Vercel / Cloudflare Pages                   |

## Getting Started

```bash
# 1. Install dependencies
npm install

# 2. Copy env template and fill in your GAS deployment URL
cp .env.example .env.local

# 3. Start dev server (accessible on LAN for mobile testing)
npm run dev

# 4. Production build
npm run build
npm run preview
```

### Backend & Access Key

1. Paste [`gas/Code.gs`](./gas/Code.gs) into the Sheet's Apps Script project (**Extensions → Apps Script**).
2. In **Project Settings → Script Properties**, add `API_TOKEN` with a long random value (e.g. `openssl rand -hex 24`).
3. Deploy as a Web App (*Execute as: Me*, *Who has access: Anyone*), or for updates use **Manage deployments → Edit → New version** so the URL stays the same.
4. Open the app and enter the key on the **Enter Access Key** screen. It is stored only on that device.

The Web App URL ends up in the public JS bundle, so the access key is what protects your data. Without `API_TOKEN` set, the backend refuses every request.

## Security & Sync

- **Access key**: every API request carries a per-device key that is checked server-side against the `API_TOKEN` script property. Settings → *Forget on this device* removes it.
- **Offline-safe writes**: changes are saved locally first and queued in a persistent outbox (`src/sync/outbox.js`). Failed writes are retried (backoff, on reconnect, or via **Retry** in the header) and never dropped. The header shows how many changes are unsynced.
- **No stale overwrites**: background refreshes re-apply unsynced changes on top of sheet data. The service worker does not cache Apps Script responses.
- **No real data in git**: sheet exports (`live_expenses.json`, `*.export.json`) and the prototype `Expense Manager.html` are gitignored.

See [APP_DOCUMENTATION.md](./APP_DOCUMENTATION.md) §4 and §4a for details.

## Project Structure

```
src/
├── components/
│   ├── layout/        # App shell — Layout, BottomNav
│   └── ui/            # Reusable atomic components (Button, Card, etc.)
├── config/            # Budget buckets, constants, feature flags
├── context/           # React Context providers (global state)
├── hooks/             # Custom React hooks
├── pages/             # Route-level page components
├── services/          # API layer — Google Apps Script communication (+ access key)
├── sync/              # Outbox: persistent queue of unsynced writes
└── utils/             # Pure helper functions (formatting, dates)
gas/
└── Code.gs            # Apps Script backend (paste into the Sheet's script project)
```

## Budget Model — 50/30/10/10

| Bucket         | Allocation | Purpose                        |
| -------------- | ---------- | ------------------------------ |
| **Essentials** | 50%        | Rent, groceries, bills, etc.   |
| **Savings**    | 30%        | Emergency fund, FDs, RDs       |
| **Wants**      | 10%        | Dining, entertainment, travel  |
| **Investments**| 10%        | MFs, stocks, PPF, gold         |

P2P transfers (lent/borrowed/repaid) are tracked separately outside the budget split.

## Data Flow

```
UI change → local state (localStorage) → outbox queue → POST (with access key) → Apps Script → Google Sheets
                                                          GET  (with access key) ← refresh (2 min / focus)
```

Each month gets a sheet tab named `MMM-YYYY` (e.g., `Nov-2026`) with columns:
`Row ID | Date | Section | Description | Bank Account | Amount | Flow | Person | Budget Impact`

A `Config` tab holds per-month settings (base income, splits, the first month's carry-forwards, bank balances) and the P2P people list.

## License

Private — not open source.
