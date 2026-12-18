# Move Stocked to Cloudflare (one time)

What this sets up (docs/adr/0001-cloudflare-stack.md): Stocked at **https://stocked.thehand.app**, signed in with
Cloudflare Access like Homebase, data in D1, live updates through a Durable Object. All on free plans. The old
Firebase app keeps working until step 8, so nothing breaks while you do this.

You need: the Cloudflare account that has thehand.app (the same one as Jarvis and Homebase), and the Firebase
console for the old Stocked.

## 1. Find the two ids from Firebase

- **Household id:** Firebase console → Firestore → `households` → the one document's id.
- **Each person's uid:** Firebase console → Authentication → Users → the User UID column, for you and for Mads.

## 2. Create the database

Cloudflare → Storage & databases → D1 → **Create** → name `stocked`. Copy its **Database ID** and send it to Claude
(it goes in `worker/wrangler.toml`; it isn't a secret). Then in the database's **Console**, paste and run
`worker/migrations/0001_init.sql`.

## 3. Let GitHub deploy

GitHub → Jazz-H/GroceryApp → Settings → Secrets and variables → Actions → **New repository secret**:

- `CLOUDFLARE_API_TOKEN`: Cloudflare → My Profile → API Tokens → Create → **Edit Cloudflare Workers** template,
  plus **D1: Edit**. Account: yours. Zone: thehand.app.
- `CLOUDFLARE_ACCOUNT_ID`: from the right side of any Workers page.

(If `CLOUDFLARE_API_TOKEN` is already there from notifications, edit it to add D1: Edit.)

## 4. Set the Worker's settings

Merging the PR deploys the Worker (the push relay, `fridgeboard-push`, becomes Stocked; its old address keeps
serving the Firebase app's notifications, voice add and recipe links until the move is done). Then Workers & Pages →
`fridgeboard-push` → Settings → Variables and secrets, add as **Secret** each:

| Name          | Value                                                              |
| ------------- | ------------------------------------------------------------------ |
| `HOUSEHOLD`   | the household id from step 1                                       |
| `PEOPLE`      | `<your Gmail>:<your uid>,<Mads's Gmail>:<Mads's uid>`              |
| `ACCESS_TEAM` | `https://<your team>.cloudflareaccess.com`, the same as Homebase's |
| `ACCESS_AUD`  | from step 5                                                        |

`VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are already there from notifications; leave them.

## 5. Sign-in (Access)

Zero Trust → Access → Applications → **Add an application** → Self-hosted:

- Name **Stocked**, domain `stocked.thehand.app`, session **1 month**.
- Policy **Allow**, Include → Emails: your Gmail and Mads's Gmail. Login methods: Google and One-time PIN, like
  Homebase.
- Save, then copy the application's **Audience (AUD) tag** into `ACCESS_AUD` (step 4).

Then add a second application for voice add, so a Siri Shortcut can reach it: Self-hosted, domain
`stocked.thehand.app`, path `api/voice/add`, policy action **Bypass**, Include → Everyone. The voice key is its check.

## 6. Let the move sign in to Firebase

Firebase console → Authentication → Settings → Authorized domains → **Add domain** → `stocked.thehand.app`.

## 7. Bring your data over

On a computer (or a phone browser, not the installed app), open **https://stocked.thehand.app**, sign in, and
choose **Bring over from the old Stocked**. Sign in to Google with the same account as before. It copies the list,
receipts, meals, settings, voice keys and notification phones, then opens the app. Check it against the old app.

Mads then opens stocked.thehand.app and signs in; she's added on her first open.

## 8. Switch phones over

On each phone: open stocked.thehand.app, sign in, add it to the Home Screen (iPhone: Share → Add to Home Screen;
Android: Chrome menu → Install app), then delete the old Stocked icon. Notifications keep working; if a phone
stops getting them, turn them off and on in Settings once.

After a week or so of both phones on the new one, Firebase Hosting and Firestore can be turned off. Ask Claude to
set the Firebase web config as repository variables first (Gemini still uses it) and to remove the old relay code
(`worker/src/legacy*.ts`). Voice keys still work; change the address in your Shortcut to
`https://stocked.thehand.app/api/voice/add`.

## Local development

`npm run dev:api` runs the Worker with a local D1 and Durable Object (put `DEV_UID=<a uid>`, `HOUSEHOLD=<id>` and
`PEOPLE=x` in `worker/.dev.vars`; run `npx wrangler@4 d1 migrations apply stocked --local` in `worker/` once).
`npm run dev` serves the app on Vite and sends `/api` to it.
