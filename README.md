# Stocked

A shared grocery list for two phones (Android + iPhone) that replaces the whiteboard on the fridge. It's a free, installable web app (PWA) at https://stocked.thehand.app, on Cloudflare like Homebase: Cloudflare Access sign-in, D1 for data and live sync through a Durable Object ([ADR 0001](docs/adr/0001-cloudflare-stack.md)).

- **Fridge Board**: items handwritten in each person's marker color
- **Store pills**: Harris Teeter · Target · Amazon sub-lists
- **Aisle order**: sorts the board in the order you walk the store
- **Price and aisle per store**, with a running estimated total
- **Grocery** and **Nice-to-have** lists
- **Activity log** of every change, with multi-item adds grouped
- **Trips**: shopping together (shared live check-off) or solo (partner sees a banner)
- **Notifications** when your partner starts a trip or adds groceries
- Works **offline** in the store and syncs when signal comes back
- **Usuals**: one-tap chips for things you buy regularly that aren't on the list, timed to how often you buy them. Re-adding something brings back its prices and aisles
- **Undo** for 6 seconds after removing items or clearing checked ones
- **Target pickup**: build the order with Find links into Target, mark items Added, then **Order placed** keeps them under "Ordered for pickup" until **Picked up**
- **Price history** in each item: what you paid at each store, and which was cheapest last time
- **Receipts → spending**: ending a trip offers to add its receipt. Snap a receipt, black out card info, and Gemini reads it. Matched items get the price you actually paid and are checked off. The **Spend** tab shows monthly totals, a budget, spending by store and by person, and a CSV export

Planning docs: [discovery plan](docs/discovery-plan.md) · [design concepts](docs/design-concepts.html)

---

## Set it up

One-time move from Firebase to Cloudflare, local development included: [docs/CLOUDFLARE-SETUP.md](docs/CLOUDFLARE-SETUP.md).
Notifications from a phone: [docs/NOTIFICATIONS-FROM-PHONE.md](docs/NOTIFICATIONS-FROM-PHONE.md). Receipt reading uses
Gemini through Firebase AI Logic's free tier (Firebase console → AI Logic → Get started → Gemini Developer API).

## Automatic deploys

Pushes to `main` are tested and deployed to Cloudflare by GitHub Actions (D1 migrations first). Pull requests run the
same checks. One-time setup: [docs/CLOUDFLARE-SETUP.md](docs/CLOUDFLARE-SETUP.md) step 3.

## Scripts

| Command                | What it does                                                 |
| ---------------------- | ------------------------------------------------------------ |
| `npm run dev`          | The app on Vite; `/api` goes to `npm run dev:api`            |
| `npm run dev:api`      | The Worker locally, with a local D1 and Durable Object       |
| `npm test`             | Unit tests (app, sync engine, Worker routes and write rules) |
| `npm run typecheck`    | TypeScript check, app and Worker                             |
| `npm run build`        | Production build into `dist/`                                |
| `npm run deploy`       | Build + deploy the Worker (GitHub does this on every merge)  |
| `npm run format`       | Prettier over the whole repo                                 |
| `npm run format:check` | Fails on any file Prettier would change (CI runs it)         |

## Formatting and the pre-commit hook

Every file is formatted with [Prettier](https://prettier.io)'s defaults (`.prettierrc.json` is `{}`; ignored files are
in `.prettierignore`). Line endings are LF on every OS (`.gitattributes`).

- `npm ci` once per clone installs the pinned tools (Prettier 3.9.10, Husky 9.1.7, lint-staged 17.7.0) and turns on
  Husky's pre-commit hook. Use `npm ci`, not `npm install`, which can rewrite `package-lock.json`.
- The hook (`.husky/pre-commit`) formats the staged files (lint-staged, `.lintstagedrc.json`), then runs
  `npm run typecheck` and `npm test`. Never skip it with `--no-verify`.
- CI runs `npm run format:check`, which fails on anything left unformatted.
- The one-time formatting commit is listed in `.git-blame-ignore-revs`; run
  `git config blame.ignoreRevsFile .git-blame-ignore-revs` once so `git blame` skips it.

## How it's built

- **Vite + React + TypeScript**, with `vite-plugin-pwa` for the service worker and manifest
- **Cloudflare** ([ADR 0001](docs/adr/0001-cloudflare-stack.md)): one Worker serves the app and `/api` at
  stocked.thehand.app behind **Access** (Jazz and Mads only). Documents keep their Firestore paths in **D1**; every
  write goes through the household's **Durable Object**, in order, and out to both phones over a WebSocket at once.
- The app keeps calling Firestore-style `doc`, `onSnapshot` and `writeBatch`: `src/shared/services/db/` implements
  them on a device copy in IndexedDB, so it opens instantly and works offline in the store.
- The Worker only lets a member write their household and their own profile. Every item change writes its activity
  entry **in the same write**, so the log can't miss a change.
- **Firebase** is only Gemini now (AI Logic's free tier), for receipts and recipes.

```
src/
  App.tsx, Shell.tsx  app entry and shell (tabs, banners), with pwa.ts and the stylesheets
  features/     one folder per Area, each with components/ (screens), models/ (pure logic +
                tests) and services/ (Firestore reads/writes, Gemini calls):
    list/       Fridge Board, items, item sheet, usuals, quick add, import, barcode, voice add
    trips/      shopping together or solo
    spend/      receipts, spending, budget, settle up, recaps
    meals/      meal plan and recipe box
    household/  sign-in, first open (bring over from Firebase), settings
    activity/   the activity feed
    notifications/  push subscriptions and the notification settings
  shared/       used by two or more features: components (shadcn ui, icons), models (types,
                stores, money, text, categories, lists), services (db: the sync, auth, Gemini config,
                converters), hooks (live data hooks), utils
worker/         the Worker: /api routes, the household hub (Durable Object), D1 store and migrations,
                Web Push encryption + VAPID, voice add
public/push-sw.js  shows and merges notifications on the phone
```

## What's next

1. Live Harris Teeter prices and aisles from the Kroger API (after the location spike)
2. Price history per item across stores, from saved receipts
