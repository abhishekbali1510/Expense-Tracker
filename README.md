# 💰 Expense Tracker PWA

A **mobile-first Progressive Web App** for tracking personal expenses. It splits your income into four budgets, keeps running bank balances, tracks money lent and borrowed, and stores everything in a **Google Sheet** you can read yourself.

> 📖 **[APP_DOCUMENTATION.md](./APP_DOCUMENTATION.md)** has the full reference: accounting rules, API, sync behaviour and domain quirks. Read it before changing calculations.

## Features

- **Budgets**: income is split 50/30/10/10 by default, and you can change the split each month.
- **Bank balances**: a passbook per bank, and transfers between your own accounts.
- **P2P**: who owes whom, across all months or just one.
- **Automatic carry-forward**: each month opens with the closing figures of the month before. Changing an old entry updates every later month.
- **Search**: filter any budget section, bank passbook or person's history by description, amount, person or date.
- **Works offline**: changes are saved on the device first and sent when you're back online.
- **Several devices**: other devices' changes appear when you return to the app, and every 2 minutes while it's open.

## Tech Stack

| Layer        | Technology                                 |
| ------------ | ------------------------------------------ |
| **Frontend** | React 19 · Vite 6 · Tailwind CSS 4         |
| **PWA**      | vite-plugin-pwa (Workbox)                  |
| **Backend**  | Google Apps Script Web App                 |
| **Database** | Google Sheets (one tab per month)          |
| **Tests**    | Vitest                                     |
| **Hosting**  | Vercel (deploys on every push to `master`) |

## Getting Started

### 1. Backend

1. In your Google Sheet, open **Extensions → Apps Script** and paste in [`gas/Code.gs`](./gas/Code.gs).
2. In **Project Settings → Script Properties**, add `API_TOKEN` with a long random value (e.g. from `openssl rand -hex 24`). This is your access key.
3. **Deploy → New deployment → Web app**, with *Execute as: Me* and *Who has access: Anyone*. Copy the URL.

To update the script later, use **Deploy → Manage deployments → Edit → New version**, which keeps the same URL.

### 2. App

```bash
npm install
cp .env.example .env.local   # then set VITE_GAS_WEBAPP_URL to your Web App URL
npm run dev                  # also reachable from your phone on the same network
```

Open the app, enter the access key, then add your first month. For the live site, set `VITE_GAS_WEBAPP_URL` in the hosting provider's environment variables too.

### Commands

| Command           | What it does                      |
| ----------------- | --------------------------------- |
| `npm run dev`     | Development server                |
| `npm test`        | Unit tests, including `Code.gs`   |
| `npm run lint`    | ESLint                            |
| `npm run build`   | Production build in `dist/`       |
| `npm run preview` | Serve the production build locally |

### Install on a phone

- **Android (Chrome)**: menu → **Install app**
- **iPhone (Safari)**: Share → **Add to Home Screen**

After a release, a device may show the old version the first time you open the app. Close it and open it again.

## How the Money Is Counted

| Budget         | Default | Purpose                       |
| -------------- | ------- | ----------------------------- |
| **Essentials** | 50%     | Rent, groceries, bills        |
| **Savings**    | 30%     | Emergency fund, FDs, RDs      |
| **Wants**      | 10%     | Dining, entertainment, travel |
| **Invest**     | 10%     | Mutual funds, stocks, gold    |

- **Remaining = budget + carry-forward − spent**
- The monthly income is credited to HDFC.
- P2P from HDFC counts against **Savings**, unless you opt out for that entry. P2P from SBI or in cash never does.
- Transfers between your own banks touch no budget.
- An entry belongs to the month of its **date**, whichever month you're viewing.

The banks are listed in [`src/config/banks.js`](./src/config/banks.js). To add one, see *Adding a bank* in the documentation.

## Data & Sync

```
Change → saved on device → outbox queue → POST → Apps Script → Google Sheet
         shown on screen ←───────────────  GET  ←
```

- **Month tabs** (`Nov-2026`): `Row ID | Date | Section | Description | Bank Account | Amount | Flow | Person | Budget Impact`
- **`Config` tab**: each month's income, split and bank balances, plus the P2P people list.
- Unsent changes are never dropped. The header shows how many are waiting, with a **Retry** button.

## Security

- The Web App URL is part of the public JavaScript bundle, so the **access key** is what protects your data. Without `API_TOKEN` set, the script refuses every request.
- The key is stored only on each device. Remove it with Settings → **Forget on this device**.
- Never commit sheet exports, the key or the deployment URL. `.env.local` and known export files are gitignored.

## Project Structure

```
gas/              Apps Script backend and its tests
src/
├── config/       Banks, budgets, defaults, constants
├── domain/       Calculations: budgets, balances, carry-forward, P2P (no React)
├── sync/         Outbox of unsent changes, and refreshing from the sheet
├── services/     Requests to the Apps Script API
├── context/      State providers: data, UI, theme
├── hooks/        useData, useSync, useUI, useTheme
├── components/   Layout and modals
├── pages/        Dashboard, section detail, P2P
├── utils/        Formatting, dates, safe storage reads
└── types.js      Data shapes (JSDoc)
```

## License

Private, not open source.
