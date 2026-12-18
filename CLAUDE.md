## Purpose & direction

**For:** Jazz and her partner, one household on two phones (Android and iPhone), at home and in the store.
**Job:** a shared grocery list that replaces the fridge whiteboard: add things in seconds, see the right list for
each store and check it off live together or solo, then snap the receipt and know what was spent.
**Direction:** "Store smarts" from `docs/discovery-plan.md`: live Harris Teeter prices and aisles from the Kroger API
(after the location spike), then more of the "Delight" ideas (suggestions, faster adds). Status: the plan's §13.
**Never:** payments or checkout inside the app, coupon clipping, watch apps or home-screen widgets (the plan's §3.4);
an app for anyone outside the household.
**Constraints:** a PWA on free plans only, no credit card: Cloudflare (one Worker serving the app and `/api` at
stocked.thehand.app, Access for sign-in, D1, a SQLite-backed Durable Object for live sync; ADR 0001), and Firebase
only for AI Logic's free Gemini tier; receipt photos are never stored.

Layout: By-Feature

## Layout

By-Feature (the app has more than three Areas):

- `src/features/<area>/{components,models,services}/` for the Areas in `GLOSSARY.md` (list, trips, spend, meals) and
  the supporting features (household, activity, notifications).
- `src/shared/{components,models,services,hooks,utils}/` for anything two or more features use (shadcn's `ui/` lives
  in `shared/components/ui`, which `src/index.css` names in `@source`).
- App entry and shell at `src/`: `main.tsx`, `App.tsx`, `Shell.tsx`, `AppChrome.tsx`, `pwa.ts`,
  `usePullToRefresh.ts` and the stylesheets.
- Data: features call the Firestore-style API in `src/shared/services/db/` (`index.ts`; `engine.ts` is the sync and
  device copy, `model.ts` the write rules shared with the Worker). Never import `firebase/firestore` or
  `firebase/auth` outside `features/household/services/bringOver.ts` (the one-time move).
- `worker/`: the Cloudflare Worker (`src/main.ts` entry, `index.ts` routes, `hub.ts` Durable Object, `store.ts` D1,
  `migrations/`). `legacy*.ts` is the old relay, kept until Firebase is turned off. Setup: `docs/CLOUDFLARE-SETUP.md`.
- Tests sit next to their code (`thing.test.ts`).

## Agent skills

Matt Pocock's skills come from the `mattpocock-skills` plugin (`claude-plugins-official`), turned on for every Claude Code session in this repo by `.claude/settings.json`; it updates itself.

### Issue tracker

Issues and specs live in this repo's GitHub Issues (gh CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels (needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix). See
`docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root, created only when a term or decision gets settled. See
`docs/agents/domain.md`.
