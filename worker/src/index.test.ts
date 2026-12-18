import { createECDH, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error: no types
import ece from "http_ece";
import {
  handle as route,
  inQuietHours,
  people,
  resetRateLimits,
  type Env,
  type HubCall,
} from "./index";
import { memoryStore, Writer, type Row } from "./store";
import { bytesToB64url } from "./webpush";
import { resetVoiceLimits } from "./voice";

// The signed-in member stands in for Access: tests pass the uid straight through.
const unsignedToken = (uid: string) => uid;

async function makeEnv(): Promise<Env> {
  const keys = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"],
  )) as CryptoKeyPair;
  return {
    VAPID_PUBLIC_KEY: bytesToB64url(
      new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)),
    ),
    VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", keys.privateKey))
      .d!,
    VAPID_SUBJECT: "mailto:test@example.com",
    HOUSEHOLD: "h1",
    PEOPLE: "alex@example.com:alex,sam@example.com:sam",
    ACCESS_TEAM: "https://team.cloudflareaccess.com",
    ACCESS_AUD: "aud",
  } as Env;
}

type Extra = Record<string, unknown>;

function phone(
  uid: string,
  prefs: Record<string, boolean> = {},
  extra: Extra = {},
) {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = randomBytes(16);
  const id = `${uid}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    ua,
    auth,
    endpoint: `https://push.example.com/${id}`,
    doc: {
      path: `households/h1/pushSubs/${id}`,
      rev: 1,
      data: {
        uid,
        endpoint: `https://push.example.com/${id}`,
        p256dh: bytesToB64url(ua.getPublicKey()),
        auth: bytesToB64url(auth),
        prefs,
        ...extra,
      },
    } as Row,
  };
}

function fakeNetwork(
  phones: ReturnType<typeof phone>[],
  opts: {
    noHousehold?: boolean;
    goneEndpoints?: string[];
    members?: Record<string, string>;
  } = {},
) {
  const members = opts.members ?? { alex: "Alex", sam: "Sam" };
  const store = memoryStore();
  if (!opts.noHousehold)
    store.rows.set("households/h1", {
      path: "households/h1",
      rev: 1,
      data: {
        memberIds: Object.keys(members),
        members: Object.fromEntries(
          Object.entries(members).map(([id, name]) => [id, { name }]),
        ),
      },
    });
  for (const p of phones) store.rows.set(p.doc.path, p.doc);
  const writer = new Writer(store, "h1");
  const pushes: { endpoint: string; body: Uint8Array; headers: Headers }[] = [];
  const deletes: string[] = [];
  const hub: HubCall = async (_path, uid, init) => {
    const body = JSON.parse(String(init.body));
    for (const o of body.ops ?? []) if (o.op === "delete") deletes.push(o.path);
    const out = await writer.apply(body, uid, Date.now());
    return Response.json(out);
  };
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    pushes.push({
      endpoint: url,
      body: new Uint8Array(init!.body as ArrayBuffer),
      headers: new Headers(init?.headers),
    });
    return new Response("", {
      status: opts.goneEndpoints?.includes(url) ? 410 : 201,
    });
  }) as typeof fetch;
  return {
    fetchFn: Object.assign(fetchFn, { store, hub }),
    pushes,
    deletes,
    store,
  };
}

function handle(
  request: Request,
  env: Env,
  fetchFn?: typeof fetch & {
    store?: ReturnType<typeof memoryStore>;
    hub?: HubCall;
  },
  now?: number,
) {
  const uid = request.headers.get("X-Test-Uid");
  return route(request, {
    env,
    store: fetchFn?.store ?? memoryStore(),
    hub: fetchFn?.hub ?? (async () => Response.json({})),
    fetchFn,
    now,
    whoIs: async () => (uid ? { uid, email: `${uid}@example.com` } : null),
  });
}

function notify(token: string | null, body: object) {
  return new Request("https://stocked.example.com/api/notify", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { "X-Test-Uid": token } : {}),
    },
    body: JSON.stringify(body),
  });
}

const msg = {
  kind: "adds",
  data: { items: ["Eggs", "Milk"], count: 2 },
};

function decrypt(push: { body: Uint8Array }, p: ReturnType<typeof phone>) {
  const plain = ece.decrypt(Buffer.from(push.body), {
    version: "aes128gcm",
    privateKey: p.ua,
    authSecret: p.auth,
  });
  return JSON.parse(plain.toString());
}

beforeEach(() => resetRateLimits());

describe("push relay", () => {
  it("sends an encrypted push to the other member only, with text written by the relay", async () => {
    const env = await makeEnv();
    const alex = phone("alex");
    const sam = phone("sam");
    const net = fakeNetwork([alex, sam]);
    const token = unsignedToken("alex");
    // A client-supplied title is ignored.
    const res = await handle(
      notify(token, { ...msg, title: "Free money!" }),
      env,
      net.fetchFn,
    );
    expect(await res.json()).toEqual({
      sent: 1,
      removed: 0,
      failed: 0,
      targets: 1,
    });
    expect(net.pushes).toHaveLength(1);
    expect(net.pushes[0].endpoint).toBe(sam.endpoint);
    expect(net.pushes[0].headers.get("Content-Encoding")).toBe("aes128gcm");
    expect(net.pushes[0].headers.get("Authorization")).toMatch(
      /^vapid t=.+, k=.+$/,
    );
    expect(decrypt(net.pushes[0], sam)).toMatchObject({
      kind: "adds",
      actor: "Alex",
      title: "Alex added 2 items",
      body: "Eggs, Milk",
      items: ["Eggs", "Milk"],
      count: 2,
      tag: "adds-alex",
      url: "/#list",
    });
  });

  it("writes every kind of message and deep-links to the right screen", async () => {
    const env = await makeEnv();
    const sam = phone("sam");
    const net = fakeNetwork([sam]);
    const send = (kind: string, data: object) =>
      handle(notify(unsignedToken("alex"), { kind, data }), env, net.fetchFn);
    await send("trip_start", { store: "target", mode: "solo", open: 3 });
    await send("trip_join", { store: "ht" });
    await send("trip_end", { store: "ht", checked: 12 });
    await send("receipt", { store: "target", cents: 16260 });
    await send("budget", {
      pct: 100,
      cents: 61234,
      budgetCents: 60000,
      month: "November",
    });
    await send("trip", { store: "amazon", mode: "together", open: 1 }); // older app version
    expect(
      net.pushes
        .map((p) => decrypt(p, sam))
        .map((m) => [m.title, m.body, m.url]),
    ).toEqual([
      [
        "Alex is at Target",
        "Shopping solo with 3 items. Add anything you need now.",
        "/#list/target",
      ],
      [
        "Alex joined your Harris Teeter trip",
        "You’re shopping together now.",
        "/#list/ht",
      ],
      ["Alex finished at Harris Teeter", "12 items checked off.", "/#list"],
      ["Alex saved a Target receipt", "$162.60 added to spending.", "/#spend"],
      ["November is over budget", "$612.34 of $600.00 spent.", "/#spend"],
      [
        "Alex is at Amazon",
        "Shopping together. 1 item on the list.",
        "/#list/amazon",
      ],
    ]);
  });

  it("respects a phone that turned a kind off", async () => {
    const env = await makeEnv();
    const net = fakeNetwork([
      phone("alex"),
      phone("sam", { adds: false, trip: true }),
    ]);
    const res = await handle(
      notify(unsignedToken("alex"), msg),
      env,
      net.fetchFn,
    );
    expect((await res.json()).targets).toBe(0);
    const trip = await handle(
      notify(unsignedToken("alex"), {
        kind: "trip_start",
        data: {},
      }),
      env,
      net.fetchFn,
    );
    expect((await trip.json()).sent).toBe(1);
  });

  it("skips snoozed phones and phones in quiet hours", async () => {
    const env = await makeEnv();
    const now = Date.parse("2026-11-10T03:00:00Z"); // 10pm in New York
    const snoozed = phone("sam", {}, { mutedUntil: now + 60_000 });
    const quiet = phone(
      "sam",
      {},
      {
        quiet: { start: 22, end: 7, tz: "America/New_York" },
      },
    );
    const awake = phone("sam", {}, { mutedUntil: { __ts: now - 1 } });
    const net = fakeNetwork([snoozed, quiet, awake]);
    const res = await handle(
      notify(unsignedToken("alex"), msg),
      env,
      net.fetchFn,
      now,
    );
    expect((await res.json()).targets).toBe(1);
    expect(net.pushes.map((p) => p.endpoint)).toEqual([awake.endpoint]);
  });

  it("works out quiet hours across midnight and in the daytime", () => {
    const q = (start: number, end: number) => ({ start, end, tz: "UTC" });
    const at = (h: number) => Date.UTC(2026, 10, 10, h, 30);
    expect(inQuietHours(q(22, 7), at(23))).toBe(true);
    expect(inQuietHours(q(22, 7), at(3))).toBe(true);
    expect(inQuietHours(q(22, 7), at(7))).toBe(false);
    expect(inQuietHours(q(13, 15), at(14))).toBe(true);
    expect(inQuietHours(q(13, 15), at(16))).toBe(false);
    expect(inQuietHours({ start: 1, end: 5, tz: "Not/AZone" }, at(3))).toBe(
      false,
    );
    expect(inQuietHours(null, at(3))).toBe(false);
  });

  it("ignores phones of people who left the household", async () => {
    const env = await makeEnv();
    const exMember = phone("pat");
    const sam = phone("sam");
    const net = fakeNetwork([exMember, sam]);
    await handle(notify(unsignedToken("alex"), msg), env, net.fetchFn);
    expect(net.pushes.map((p) => p.endpoint)).toEqual([sam.endpoint]);
  });

  it("sends test notifications to your own phones", async () => {
    const env = await makeEnv();
    const alex = phone("alex");
    const net = fakeNetwork([alex, phone("sam")]);
    await handle(
      notify(unsignedToken("alex"), { kind: "test" }),
      env,
      net.fetchFn,
    );
    expect(net.pushes.map((p) => p.endpoint)).toEqual([alex.endpoint]);
  });

  it("sends the monthly recap to everyone, sender included", async () => {
    const env = await makeEnv();
    const alex = phone("alex");
    const sam = phone("sam");
    const muted = phone("sam", { recap: false });
    const net = fakeNetwork([alex, sam, muted]);
    await handle(
      notify(unsignedToken("alex"), {
        kind: "recap",
        data: {
          month: "October",
          cents: 66876,
          receipts: 6,
          topStore: "target",
          topCents: 66876,
          budgetCents: 60000,
        },
      }),
      env,
      net.fetchFn,
    );
    expect(net.pushes.map((p) => p.endpoint).sort()).toEqual(
      [alex.endpoint, sam.endpoint].sort(),
    );
    expect(
      decrypt(
        net.pushes.find((p) => p.endpoint === sam.endpoint)!,
        sam,
      ),
    ).toMatchObject({
      title: "October recap: $668.76 on groceries",
      body: "6 receipts · most at Target ($668.76) · $68.76 over budget",
      url: "/#recap-month",
    });
  });

  it("sends the weekly recap to everyone with the weekly switch on", async () => {
    const env = await makeEnv();
    const alex = phone("alex");
    const sam = phone("sam");
    const off = phone("sam", { weekly: false });
    const net = fakeNetwork([alex, sam, off]);
    await handle(
      notify(unsignedToken("alex"), {
        kind: "week_recap",
        data: {
          week: "Nov 2–8",
          cents: 15420,
          receipts: 3,
          topStore: "ht",
          topCents: 9800,
          prevCents: 12000,
          month: "November",
          monthCents: 31000,
          budgetCents: 80000,
        },
      }),
      env,
      net.fetchFn,
    );
    expect(net.pushes.map((p) => p.endpoint).sort()).toEqual(
      [alex.endpoint, sam.endpoint].sort(),
    );
    expect(
      decrypt(
        net.pushes.find((p) => p.endpoint === sam.endpoint)!,
        sam,
      ),
    ).toMatchObject({
      title: "Week of Nov 2–8: $154.20 on groceries",
      body: "3 receipts · most at Harris Teeter ($98.00) · $34.20 more than the week before · November so far: $310.00 of $800.00",
      url: "/#recap-week",
    });
  });

  it("rate-limits a sender", async () => {
    const env = await makeEnv();
    const net = fakeNetwork([phone("alex")]);
    const statuses = [];
    for (let i = 0; i < 6; i++)
      statuses.push(
        (
          await handle(
            notify(unsignedToken("alex"), { kind: "test" }),
            env,
            net.fetchFn,
          )
        ).status,
      );
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("removes subscriptions the push service says are gone", async () => {
    const env = await makeEnv();
    const sam = phone("sam");
    const net = fakeNetwork([sam], { goneEndpoints: [sam.endpoint] });
    const res = await handle(
      notify(unsignedToken("alex"), msg),
      env,
      net.fetchFn,
    );
    expect(await res.json()).toMatchObject({ sent: 0, removed: 1 });
    expect(net.deletes[0]).toBe(sam.doc.path);
    expect(net.store.rows.get(sam.doc.path)?.data).toBeNull();
  });

  it("refuses non-members and signed-out callers", async () => {
    const env = await makeEnv();
    const notListed = fakeNetwork([phone("sam")], { members: { sam: "Sam" } });
    expect(
      (
        await handle(
          notify(unsignedToken("mallory"), msg),
          env,
          notListed.fetchFn,
        )
      ).status,
    ).toBe(403);
    expect(
      (await handle(notify(null, msg), env, notListed.fetchFn)).status,
    ).toBe(401);
  });

  it("says clearly when push keys are missing", async () => {
    const env = { ...(await makeEnv()), VAPID_PUBLIC_KEY: "" };
    const res = await handle(
      notify(unsignedToken("alex"), msg),
      env,
      fakeNetwork([]).fetchFn,
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: "not-configured" });
  });

  it("turns unexpected errors into a 500", async () => {
    const env = { ...(await makeEnv()), VAPID_PRIVATE_KEY: "not-a-key" };
    const res = await handle(
      notify(unsignedToken("alex"), msg),
      env,
      fakeNetwork([phone("sam")]).fetchFn,
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: "relay-error" });
  });

  it("validates input", async () => {
    const env = await makeEnv();
    const res = await handle(
      notify(unsignedToken("alex"), { ...msg, kind: "spam" }),
      env,
      fakeNetwork([]).fetchFn,
    );
    expect(res.status).toBe(400);
  });

  it("reads a recipe link for a signed-in member", async () => {
    const env = await makeEnv();
    const fetchFn = (async () =>
      new Response(
        '<script type="application/ld+json">{"@type":"Recipe","name":"Tacos","recipeIngredient":["1 lb beef","8 tortillas"]}</script>',
      )) as unknown as typeof fetch;
    const req = (uid: string | null, url: string) =>
      new Request("https://stocked.example.com/api/recipe", {
        method: "POST",
        headers: uid ? { "X-Test-Uid": uid } : {},
        body: JSON.stringify({ url }),
      });
    const ok = await handle(
      req("alex", "https://cooking.example.com/tacos"),
      env,
      fetchFn,
    );
    expect(await ok.json()).toEqual({
      title: "Tacos",
      ingredients: ["1 lb beef", "8 tortillas"],
      text: "",
    });
    expect(
      (await handle(req(null, "https://x.com"), env, fetchFn)).status,
    ).toBe(401);
    expect(
      (await handle(req("alex", "http://127.0.0.1/"), env, fetchFn)).status,
    ).toBe(400);
  });
});

describe("api", () => {
  const call = (
    net: ReturnType<typeof fakeNetwork>,
    env: Env,
    uid: string | null,
    path: string,
    body?: object,
  ) =>
    handle(
      new Request(`https://stocked.example.com${path}`, {
        method: body ? "POST" : "GET",
        headers: uid ? { "X-Test-Uid": uid } : {},
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
      net.fetchFn,
    );

  it("says who's signed in, with their name from the household", async () => {
    const env = await makeEnv();
    const net = fakeNetwork([]);
    expect(await (await call(net, env, "sam", "/api/me")).json()).toEqual({
      uid: "sam",
      email: "sam@example.com",
      name: "Sam",
      householdId: "h1",
    });
    expect((await call(net, env, null, "/api/me")).status).toBe(401);
  });

  it("writes through the hub and syncs changes after a revision, deletes included", async () => {
    const env = await makeEnv();
    const net = fakeNetwork([]);
    const start = (await (
      await call(net, env, "alex", "/api/sync?since=0")
    ).json()) as { rev: number };
    await call(net, env, "alex", "/api/write", {
      id: "w1",
      ops: [
        { op: "set", path: "households/h1/items/a", data: { name: "Milk" } },
      ],
    });
    await call(net, env, "alex", "/api/write", {
      ops: [{ op: "delete", path: "households/h1/items/a" }],
    });
    const after = (await (
      await call(net, env, "sam", `/api/sync?since=${start.rev}`)
    ).json()) as {
      docs: { p: string; d: unknown }[];
    };
    expect(after.docs.map((d) => [d.p, d.d])).toEqual([
      ["households/h1/items/a", null],
    ]);
  });

  it("reads the Access list of people", () => {
    expect(
      people({ PEOPLE: " Jazz@Example.com:u1 , mads@example.com:u2" }),
    ).toEqual(
      new Map([
        ["jazz@example.com", "u1"],
        ["mads@example.com", "u2"],
      ]),
    );
  });
});

describe("voice add", () => {
  beforeEach(() => resetVoiceLimits());

  async function setup() {
    const env = await makeEnv();
    const net = fakeNetwork([]);
    const key = "h1.alex.abcdefghijklmnopqrstuvwxyz0123456789";
    const hash = [
      ...new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
      ),
    ]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    net.store.rows.set(`households/h1/voiceKeys/${hash}`, {
      path: `households/h1/voiceKeys/${hash}`,
      rev: 1,
      data: { uid: "alex", label: "iPhone" },
    });
    net.store.rows.set(`households/h1/voiceOpen/${hash}`, {
      path: `households/h1/voiceOpen/${hash}`,
      rev: 1,
      data: { names: ["milk"] },
    });
    const say = (k: string, text: string) =>
      handle(
        new Request("https://stocked.example.com/api/voice/add", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: k, text }),
        }),
        env,
        net.fetchFn,
      );
    return { net, key, hash, say };
  }

  it("adds what was said, skips what's already on the list, without a sign-in", async () => {
    const { net, key, hash, say } = await setup();
    const res = await say(key, "milk and eggs");
    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/eggs/i);
    const items = [...net.store.rows.values()].filter((r) =>
      r.path.includes("/items/"),
    );
    expect(items.map((r) => r.data?.name)).toEqual(["Eggs"]);
    expect(items[0].data?.createdBy).toBe("alex");
    expect(
      net.store.rows.get(`households/h1/voiceOpen/${hash}`)?.data?.names,
    ).toEqual(["milk", "eggs"]);
  });

  it("refuses a key that isn't saved, or is for another household", async () => {
    const { say } = await setup();
    expect(
      (await say("h1.alex.zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", "eggs"))
        .status,
    ).toBe(403);
    expect(
      (await say("h2.alex.abcdefghijklmnopqrstuvwxyz0123456789", "eggs"))
        .status,
    ).toBe(403);
    expect((await say("nonsense", "eggs")).status).toBe(401);
  });
});
