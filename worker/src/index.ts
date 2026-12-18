/**
 * Stocked on Cloudflare (docs/adr/0001-cloudflare-stack.md): one Worker serves the built app and its API at
 * stocked.thehand.app, behind Cloudflare Access (Jazz and Mads only), with D1 for the data and a Durable Object
 * (hub.ts) that saves every write in order and sends it to both phones the moment it lands.
 *
 *   GET  /api/me          who's signed in, and the household
 *   GET  /api/sync?since  every document changed after a revision (deletes included)
 *   POST /api/write       { id, ops, reads? }  applied by the hub, then sent live to every phone
 *   GET  /api/live        WebSocket to the hub
 *   POST /api/load        { docs }  the one-time move from Firebase, into an empty database only
 *   POST /api/notify      { kind, data }  Web Push to the other member's phones
 *   POST /api/recipe      { url }  reads a recipe page the browser can't fetch across sites
 *   POST /api/voice/add   { key, text }  voice add from a Siri Shortcut; Access lets this one path through
 *                         (a bypass rule), so the voice key is its only check
 *
 * Who acts always comes from the Access sign-in (or the voice key), never from the request body.
 */
import { verifyAccess, type AccessConfig } from "./access";
import {
  cleanData,
  compose,
  KINDS,
  PREF_FOR,
  PREFS,
  TO_EVERYONE,
  type Kind,
  type Pref,
} from "./messages";
import { allowedRecipeUrl, parseRecipePage } from "./recipe";
import { wire, type D1Like, type Row, type Store } from "./store";
import { handleVoiceAdd } from "./voice";
import {
  importVapidPrivateKey,
  sendPush,
  type PushTarget,
  type Vapid,
} from "./webpush";
import type { DocData, Json, Op } from "../../src/shared/services/db/model";

export { KINDS };

export interface Env {
  DB: D1Like;
  HUB: {
    idFromName(name: string): unknown;
    get(id: unknown): {
      fetch(url: string, init?: RequestInit): Promise<Response>;
    };
  };
  ASSETS: { fetch(r: Request): Promise<Response> };
  /** The household's id, kept from Firebase so the moved data keeps its paths. */
  HOUSEHOLD: string;
  /** "jazz@example.com:<uid>,mads@example.com:<uid>": the only two people who get in, with the uid each had
   *  on Firebase. Set in the dashboard so the addresses stay out of git. */
  PEOPLE: string;
  ACCESS_TEAM: string;
  ACCESS_AUD: string;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  VAPID_SUBJECT?: string;
  /** Local `wrangler dev` only (worker/.dev.vars): act as this uid. Ignored whenever Access is set up. */
  DEV_UID?: string;
}

export type Member = { uid: string; email: string };

/** Talks to the household's hub. A function so tests can stand in for the Durable Object. */
export type HubCall = (
  path: string,
  uid: string,
  init: RequestInit & { headers?: HeadersInit },
) => Promise<Response>;

export interface Deps {
  env: Env;
  store: Store;
  hub: HubCall;
  fetchFn?: typeof fetch;
  now?: number;
  /** Tests skip Access. */
  whoIs?: (request: Request) => Promise<Member | null>;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });

export function people(env: Pick<Env, "PEOPLE">): Map<string, string> {
  const out = new Map<string, string>();
  for (const pair of (env.PEOPLE ?? "").split(",")) {
    const i = pair.lastIndexOf(":");
    if (i > 0)
      out.set(pair.slice(0, i).trim().toLowerCase(), pair.slice(i + 1).trim());
  }
  return out;
}

export async function accessMember(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<Member | null> {
  // `wrangler dev` rewrites the URL to the real hostname, so local dev is told apart by having no Access set up.
  if (env.DEV_UID && !env.ACCESS_TEAM && !env.ACCESS_AUD)
    return { uid: env.DEV_UID, email: "dev@localhost" };
  const cfg: AccessConfig = { team: env.ACCESS_TEAM, aud: env.ACCESS_AUD };
  const email = await verifyAccess(
    request.headers.get("Cf-Access-Jwt-Assertion"),
    cfg,
    fetchFn,
  );
  if (!email) return null;
  const uid = people(env).get(email.toLowerCase());
  return uid ? { uid, email } : null;
}

// ---------- Rate limit (per Worker instance; enough to stop a runaway loop) ----------

const WINDOW_MS = 10 * 60_000;
const LIMITS: Record<"test" | "other", number> = { test: 5, other: 60 };
const sentAt = new Map<string, number[]>();

export function resetRateLimits() {
  sentAt.clear();
  recipeAt.clear();
}

/** True if this sender may send another notification of this kind now. */
export function allow(uid: string, kind: Kind, now: number): boolean {
  const key = `${uid}:${kind === "test" ? "test" : "other"}`;
  const recent = (sentAt.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMITS[kind === "test" ? "test" : "other"]) {
    sentAt.set(key, recent);
    return false;
  }
  recent.push(now);
  sentAt.set(key, recent);
  return true;
}

// ---------- Push ----------

interface Quiet {
  start: number;
  end: number;
  tz: string;
}
export interface StoredSub extends PushTarget {
  path: string;
  uid: string;
  prefs: Partial<Record<Pref, boolean>>;
  mutedUntil: number;
  quiet: Quiet | null;
}

const num = (v: Json | undefined): number =>
  typeof v === "number"
    ? v
    : v && typeof v === "object" && "__ts" in v
      ? Number(v.__ts)
      : 0;
const str = (v: Json | undefined) => (typeof v === "string" ? v : "");

export function parseSub(row: Row): StoredSub | null {
  const f = row.data ?? {};
  const prefs: StoredSub["prefs"] = {};
  const p =
    f.prefs && typeof f.prefs === "object" && !Array.isArray(f.prefs)
      ? f.prefs
      : {};
  for (const [k, v] of Object.entries(p))
    if ((PREFS as readonly string[]).includes(k) && typeof v === "boolean")
      prefs[k as Pref] = v;
  const q =
    f.quiet && typeof f.quiet === "object" && !Array.isArray(f.quiet)
      ? (f.quiet as DocData)
      : null;
  const sub: StoredSub = {
    path: row.path,
    uid: str(f.uid),
    endpoint: str(f.endpoint),
    p256dh: str(f.p256dh),
    auth: str(f.auth),
    prefs,
    mutedUntil: num(f.mutedUntil),
    quiet:
      q && str(q.tz)
        ? { start: num(q.start), end: num(q.end), tz: str(q.tz) }
        : null,
  };
  return sub.endpoint.startsWith("https://") &&
    sub.p256dh &&
    sub.auth &&
    sub.uid
    ? sub
    : null;
}

function householdOf(data: DocData | null) {
  const memberIds = Array.isArray(data?.memberIds)
    ? data.memberIds.filter((x): x is string => typeof x === "string")
    : [];
  const names: Record<string, string> = {};
  const members =
    data?.members && typeof data.members === "object"
      ? (data.members as Record<string, Json>)
      : {};
  for (const [id, m] of Object.entries(members))
    names[id] =
      m && typeof m === "object" && !Array.isArray(m)
        ? str((m as DocData).name)
        : "";
  return { memberIds, names };
}

function localHour(now: number, tz: string): number | null {
  try {
    return (
      Number(
        new Intl.DateTimeFormat("en-US", {
          hour: "numeric",
          hourCycle: "h23",
          timeZone: tz,
        }).format(now),
      ) % 24
    );
  } catch {
    return null;
  }
}

/** Inside a quiet-hours window like 22→7 (wraps midnight) or 13→15. */
export function inQuietHours(quiet: Quiet | null, now: number): boolean {
  if (!quiet || quiet.start === quiet.end) return false;
  const h = localHour(now, quiet.tz);
  if (h === null) return false;
  return quiet.start < quiet.end
    ? h >= quiet.start && h < quiet.end
    : h >= quiet.start || h < quiet.end;
}

async function notify(
  request: Request,
  me: Member,
  d: Deps,
): Promise<Response> {
  const { env, store, now = Date.now(), fetchFn = fetch } = d;
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY)
    return json(500, {
      error: "Stocked is missing its push keys.",
      code: "not-configured",
    });
  try {
    const r = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const kind = (r?.kind === "trip" ? "trip_start" : r?.kind) as Kind;
    if (!(KINDS as readonly string[]).includes(kind))
      return json(400, { error: "kind is invalid" });
    const data = cleanData(
      r?.data && typeof r.data === "object" ? r.data : (r ?? {}),
    );
    if (!allow(me.uid, kind, now))
      return json(429, {
        error: "Too many notifications. Try again in a few minutes.",
        code: "rate-limited",
      });

    const hhPath = `households/${env.HOUSEHOLD}`;
    const { memberIds, names } = householdOf(
      (await store.get([hhPath])).get(hhPath)?.data ?? null,
    );
    if (!memberIds.includes(me.uid))
      return json(403, { error: "Not a member of that household" });
    // Phones of people who have left the household get nothing.
    const subs = (await store.children(`${hhPath}/pushSubs`))
      .map(parseSub)
      .filter((s): s is StoredSub => s !== null && memberIds.includes(s.uid));
    const targets = subs.filter((s) =>
      kind === "test"
        ? s.uid === me.uid
        : (s.uid !== me.uid || TO_EVERYONE.includes(kind)) &&
          s.prefs[PREF_FOR[kind]] !== false &&
          !(s.mutedUntil > now) &&
          !inQuietHours(s.quiet, now),
    );

    const actor = names[me.uid]?.trim() || "Your partner";
    const payload = { kind, actor, ...compose(kind, data, actor, me.uid) };
    const vapid: Vapid = {
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: await importVapidPrivateKey(
        env.VAPID_PUBLIC_KEY,
        env.VAPID_PRIVATE_KEY,
      ),
      subject: env.VAPID_SUBJECT?.trim() || new URL(request.url).origin,
    };
    let sent = 0;
    let failed = 0;
    const gone: Op[] = [];
    await Promise.all(
      targets.map(async (t) => {
        try {
          const status = await sendPush(t, payload, vapid, fetchFn);
          if (status >= 200 && status < 300) sent += 1;
          // The phone unsubscribed or reinstalled: clean up so we stop trying.
          else if (status === 404 || status === 410)
            gone.push({ op: "delete", path: t.path });
          else failed += 1;
        } catch {
          failed += 1;
        }
      }),
    );
    if (gone.length)
      await d.hub("/write", me.uid, {
        method: "POST",
        body: JSON.stringify({ ops: gone }),
      });
    return json(200, {
      sent,
      removed: gone.length,
      failed,
      targets: targets.length,
    });
  } catch (e) {
    return json(500, {
      error: `Push error: ${(e as Error).message}`,
      code: "relay-error",
    });
  }
}

const RECIPE_LIMIT = 30;
const recipeAt = new Map<string, number[]>();

async function recipe(
  request: Request,
  me: Member,
  d: Deps,
): Promise<Response> {
  const { now = Date.now(), fetchFn = fetch } = d;
  try {
    const body = (await request.json().catch(() => null)) as {
      url?: unknown;
    } | null;
    const target =
      typeof body?.url === "string" ? allowedRecipeUrl(body.url) : null;
    if (!target)
      return json(400, { error: "That doesn’t look like a web link." });
    const recent = (recipeAt.get(me.uid) ?? []).filter(
      (t) => now - t < WINDOW_MS,
    );
    if (recent.length >= RECIPE_LIMIT)
      return json(429, {
        error: "Too many links. Try again in a few minutes.",
      });
    recipeAt.set(me.uid, [...recent, now]);
    const page = await fetchFn(target.toString(), {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; StockedRecipeReader/1.0)",
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
    });
    if (!page.ok)
      return json(502, { error: `The page answered ${page.status}.` });
    return json(200, parseRecipePage((await page.text()).slice(0, 3_000_000)));
  } catch (e) {
    return json(500, {
      error: `Couldn’t read that page: ${(e as Error).message}`,
    });
  }
}

// ---------- Routing ----------

export async function handle(request: Request, d: Deps): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/voice/add" && request.method === "POST")
    return handleVoiceAdd(request, d.env.HOUSEHOLD, d.store, d.hub, d.now);

  // Access sends people here after signing in (SignIn's button); the app itself never caches /api.
  if (path === "/api/signin")
    return Response.redirect(new URL("/", url).toString(), 302);

  const me = await (d.whoIs ?? ((r) => accessMember(r, d.env, d.fetchFn)))(
    request,
  );
  if (!me)
    return json(401, {
      error: "Sign in to Stocked first.",
      code: "unauthenticated",
    });

  if (path === "/api/me") {
    const hh = `households/${d.env.HOUSEHOLD}`;
    const { names } = householdOf(
      (await d.store.get([hh])).get(hh)?.data ?? null,
    );
    return json(200, {
      uid: me.uid,
      email: me.email,
      name: names[me.uid] || me.email.split("@")[0],
      householdId: d.env.HOUSEHOLD,
    });
  }
  if (path === "/api/sync" && request.method === "GET") {
    const since = Math.max(0, Number(url.searchParams.get("since")) || 0);
    const { rev, rows } = await d.store.since(since);
    return json(200, { rev, docs: rows.map(wire) });
  }
  if (path === "/api/live")
    return d.hub("/live", me.uid, { headers: request.headers });
  if (
    (path === "/api/write" || path === "/api/load") &&
    request.method === "POST"
  )
    return d.hub(path.slice(4), me.uid, {
      method: "POST",
      body: await request.text(),
    });
  if (path === "/api/notify" && request.method === "POST")
    return notify(request, me, d);
  if (path === "/api/recipe" && request.method === "POST")
    return recipe(request, me, d);
  return json(404, { error: "Not found" });
}
