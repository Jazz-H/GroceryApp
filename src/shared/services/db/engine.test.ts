// The app's sync against the real Worker routes (in memory): writes show at once, reach the server, come back
// in order, and a query sees them the way Firestore's did.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { handle } from "../../../../worker/src/index";
import { memoryStore, Writer } from "../../../../worker/src/store";

const store = memoryStore();
const writer = new Writer(store, "h1");
let online = true;

beforeAll(() => {
  vi.stubGlobal("navigator", {
    get onLine() {
      return online;
    },
  });
  vi.stubGlobal("window", { addEventListener() {} });
  // No live socket in tests: each one just closes, as if the network dropped it.
  vi.stubGlobal(
    "WebSocket",
    class {
      onclose: (() => void) | null = null;
      constructor() {
        setTimeout(() => this.onclose?.(), 0);
      }
    },
  );
  vi.stubGlobal("document", {
    addEventListener() {},
    visibilityState: "visible",
  });
  vi.stubGlobal("location", {
    href: "https://stocked.test/",
    origin: "https://stocked.test",
  });
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem() {},
    removeItem() {},
  });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (!online) throw new TypeError("offline");
    return handle(new Request(new URL(input, "https://stocked.test"), init), {
      env: { HOUSEHOLD: "h1", PEOPLE: "" } as never,
      store,
      hub: async (_path, uid, i) => {
        try {
          const out = await writer.apply(
            JSON.parse(String(i.body)),
            uid,
            Date.now(),
          );
          return Response.json({
            rev: out.rev,
            docs: out.rows.map((r) => ({ p: r.path, d: r.data, r: r.rev })),
          });
        } catch (e) {
          return Response.json(
            {
              error: (e as Error).message,
              code: (e as { code?: string }).code,
            },
            { status: 409 },
          );
        }
      },
      whoIs: async () => ({ uid: "u1", email: "u1@example.com" }),
    });
  });
});

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("sync engine", () => {
  it("WritesShowAtOnce_ReachTheServer_AndQueriesOrderThem", async () => {
    const { engine } = await import("./engine");
    const db = await import("./index");
    await engine.start({
      uid: "u1",
      email: "u1@example.com",
      name: "U",
      householdId: "h1",
    });
    const items = db.collection(db.db, "households", "h1", "items");
    const seen: string[][] = [];
    const off = db.onSnapshot(db.query(items, db.orderBy("createdAt")), (s) =>
      seen.push(s.docs.map((d) => d.data().name)),
    );
    const batch = db.writeBatch(db.db);
    batch.set(db.doc(items, "b"), {
      name: "Eggs",
      createdAt: db.Timestamp.fromMillis(2),
    });
    batch.set(db.doc(items, "a"), {
      name: "Milk",
      createdAt: db.Timestamp.fromMillis(1),
    });
    batch.set(db.doc(items, "c"), { name: "No date" });
    await batch.commit();
    await tick();
    expect(seen.at(-1)).toEqual(["Milk", "Eggs"]);
    expect(store.rows.get("households/h1/items/a")?.data).toEqual({
      name: "Milk",
      createdAt: { __ts: 1 },
    });

    await db.updateDoc(db.doc(items, "a"), {
      count: db.increment(2),
      at: db.serverTimestamp(),
    });
    const snap = await db.getDoc(db.doc(items, "a"));
    expect(snap.data()?.count).toBe(2);
    expect(snap.data()?.at).toBeInstanceOf(db.Timestamp);
    off();
  });

  it("OfflineWrites_WaitOnTheDevice_ThenGoOut", async () => {
    const { engine } = await import("./engine");
    const db = await import("./index");
    online = false;
    const ref = db.doc(db.db, "households", "h1", "trips", "t1");
    await db.setDoc(ref, { status: "active" }); // resolves while offline
    expect((await db.getDoc(ref)).metadata.hasPendingWrites).toBe(true);
    expect(store.rows.has("households/h1/trips/t1")).toBe(false);
    online = true;
    await (engine as unknown as { flush(): Promise<void> }).flush();
    expect(store.rows.get("households/h1/trips/t1")?.data).toEqual({
      status: "active",
    });
    expect((await db.getDoc(ref)).metadata.hasPendingWrites).toBe(false);
  });

  it("ATransaction_RetriesWhenTheOtherPhoneGotThereFirst", async () => {
    const db = await import("./index");
    const ref = db.doc(db.db, "households", "h1");
    await db.setDoc(ref, { recapSentFor: "" });
    let runs = 0;
    const claimed = await db.runTransaction(db.db, async (tx) => {
      runs++;
      const snap = await tx.get(ref);
      if (runs === 1)
        await writer.apply(
          { ops: [{ op: "update", path: "households/h1", data: { x: 1 } }] },
          "u2",
          1,
        );
      if (snap.data()?.recapSentFor === "2026-11") return false;
      tx.update(ref, { recapSentFor: "2026-11" });
      return true;
    });
    expect(runs).toBe(2);
    expect(claimed).toBe(true);
    expect(store.rows.get("households/h1")?.data).toMatchObject({
      recapSentFor: "2026-11",
      x: 1,
    });
  });

  it("AWriteStopsBeingPending_EvenWhenTheLiveMessageCameFirst", async () => {
    const { engine } = await import("./engine");
    const db = await import("./index");
    const e = engine as unknown as {
      receive(docs: unknown[], rev: number): void;
    };
    const real = globalThis.fetch;
    // The hub broadcasts before the HTTP answer returns: deliver the answer's docs live first.
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const res = await real(input, init);
      if (String(input).includes("/api/write")) {
        const body = await res.clone().json();
        e.receive(body.docs, body.rev);
      }
      return res;
    });
    const ref = db.doc(db.db, "households", "h1", "items", "live");
    await db.setDoc(ref, { name: "Bread" });
    vi.stubGlobal("fetch", real);
    expect((await db.getDoc(ref)).metadata.hasPendingWrites).toBe(false);
  });
});
