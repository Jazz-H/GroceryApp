# 1. Stocked moves to Cloudflare, Homebase's stack

Date: Dec 18, 2026. Status: proposed (Jazz picked the options; she reviews the PR before it merges).

## Context

Stocked was a React PWA on Firebase Spark: Google sign-in, Firestore with its offline cache and live listeners,
invite codes, and a separate Cloudflare Worker for push and voice add. Jazz asked to make it "like Homebase":
Homebase J+M runs on Cloudflare with Access for sign-in and D1 for data, at its own thehand.app subdomain. From the
options she was given she chose:

- **Scope:** move to Homebase's stack (not only Homebase's layout, and not a page inside Homebase).
- **Live sync:** instant, like now. Checking things off together in the store must show on the other phone at once.

## Decision

- **One Worker** (`worker/`, entry `src/main.ts`) serves the built app (`dist/`, Workers static assets) and `/api`
  at **stocked.thehand.app**. Homebase uses Pages, but a Pages project can't hold a Durable Object, which instant
  sync needs, so one Worker is simpler than Pages plus a second Worker. The Worker keeps the push relay's old name,
  `fridgeboard-push`, so its VAPID private key carries over and phones stay subscribed.
- **Sign-in is Cloudflare Access**, its own application, letting in only Jazz and Mads (Google or emailed code), as
  in Homebase. The API checks Access's token again (`access.ts`, copied from Homebase) and maps the email to the uid
  that person had on Firebase (`PEOPLE`). Who acts always comes from the sign-in. `/api/voice/add` gets an Access
  bypass rule; the voice key is its check, as before.
- **Data is D1, shaped like Firestore.** Each document is one row keyed by its old path (`households/H/items/X`),
  its fields as JSON, a revision number, and tombstones for deletes. The app keeps calling `doc`, `onSnapshot`,
  `writeBatch` and friends: `src/shared/services/db/` implements the slice of Firestore's API it uses, so features
  didn't change. `model.ts` (pure, shared with the Worker) applies set, merge, update with dotted paths, server
  time, increment, array union and delete-field the same way on both sides.
- **Writes go through one Durable Object per household** (`hub.ts`), one at a time, so revisions are in order and
  two phones changing different fields of the same item both land (like Firestore, unlike Homebase's whole-section
  409s). The moment a write is saved it goes to every open phone over a hibernating WebSocket. Transactions
  (`claimRecap`) send the revisions they read; a stale one gets 409 and retries. Writes carry an id, so a resend
  after a dropped answer isn't applied twice.
- **Offline-first stays.** The app keeps the household's documents and its unsent writes in IndexedDB, shows its own
  writes at once, sends them when back online, and syncs everything after the last revision it has. Queries run on
  the device; one household's data is small.
- **Household and invites:** one household per server (`HOUSEHOLD`, kept from Firebase). Access's list replaces
  invite codes: the second person is added the first time they open the app. "Leave household" is gone.
- **Firebase stays for Gemini only.** Receipt and recipe reading keep AI Logic's free tier through the Firebase
  web config; no Firebase sign-in or database at runtime. The one-time move ("Bring over" on first open) signs in
  to the old Firebase project, reads every household document and loads it into an empty D1, paths unchanged.

## Consequences

- Free plans still: Workers, D1, SQLite-backed Durable Objects and Access are all free at two people's scale. No
  credit card. Gemini stays on its free tier.
- The Firestore security rules and their emulator tests are gone; the Worker enforces access instead (only
  `households/{HOUSEHOLD}/**` and your own `users/{uid}`), tested in `worker/src/store.test.ts`. The old rules
  also checked field shapes; the server no longer does, which is acceptable for a two-person app behind Access.
- Deploys go to Cloudflare from GitHub (`deploy.yml`), not Firebase Hosting. Until the cutover the old app keeps
  running on Firebase, untouched.
- Firebase Hosting and Firestore can be turned off after the move is checked; then set the Firebase web config as
  repository variables (`write-env.mjs` stops reading it from Hosting).
