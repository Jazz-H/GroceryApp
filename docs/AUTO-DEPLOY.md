# Automatic deploys

Since the move to Cloudflare (docs/adr/0001-cloudflare-stack.md):

- **Every pull request and branch push** runs the checks: format, lint, typecheck, unit tests and a build
  (`.github/workflows/checks.yml`).
- **Every push to `main`**, such as a merged pull request, runs the same checks. If they pass, it applies D1 migrations
  and deploys the Worker to **https://stocked.thehand.app** (`.github/workflows/deploy.yml`).
- **Phones** show "A new version of Stocked is ready → Update", or you can pull down to refresh.

So the loop is: ask Claude for a change. Claude pushes a branch and opens a pull request. You tap **Merge** in the
GitHub app, or tell Claude to merge it. The change goes live a few minutes later.

One-time setup: the two GitHub secrets in [CLOUDFLARE-SETUP.md](CLOUDFLARE-SETUP.md) step 3.

## If a deploy fails

Open the failed run in the **Actions** tab. A red "Lint, typecheck and test" step means a change broke a check and
nothing was deployed; ask Claude to fix it. A red "Deploy to Cloudflare" step that mentions the token means a missing
or expired `CLOUDFLARE_API_TOKEN`.
