// The device copy of the household's documents and the writes still waiting for the server, in IndexedDB, so
// Stocked opens instantly and works in a store with no signal (ADR 0001). Any failure here (private mode, an
// old browser) just means no device copy: the app still works online.
import type { DocData, Op } from "./model";

export type Stored = { path: string; data: DocData | null; rev: number };
export type Pending = {
  id: string;
  ops: Op[];
  reads?: { path: string; rev: number }[];
  at: number;
};

const NAME = "stocked";
let opened: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (opened) return opened;
  opened = new Promise((ok) => {
    try {
      if (typeof indexedDB === "undefined") return ok(null);
      const req = indexedDB.open(NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("docs", { keyPath: "path" });
        db.createObjectStore("pending", { keyPath: "id" });
        db.createObjectStore("meta");
      };
      req.onsuccess = () => ok(req.result);
      req.onerror = () => ok(null);
      req.onblocked = () => ok(null);
    } catch {
      ok(null);
    }
  });
  return opened;
}

const done = (tx: IDBTransaction) =>
  new Promise<void>((ok) => {
    tx.oncomplete = () => ok();
    tx.onerror = () => ok();
    tx.onabort = () => ok();
  });

function all<T>(store: IDBObjectStore): Promise<T[]> {
  return new Promise((ok) => {
    const req = store.getAll();
    req.onsuccess = () => ok(req.result as T[]);
    req.onerror = () => ok([]);
  });
}

export async function loadAll(): Promise<{
  docs: Stored[];
  pending: Pending[];
  rev: number;
  owner: string;
}> {
  const db = await open();
  if (!db) return { docs: [], pending: [], rev: 0, owner: "" };
  const tx = db.transaction(["docs", "pending", "meta"], "readonly");
  const meta = tx.objectStore("meta");
  const get = (k: string) =>
    new Promise<unknown>((ok) => {
      const r = meta.get(k);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ok(undefined);
    });
  const [docs, pending, rev, owner] = await Promise.all([
    all<Stored>(tx.objectStore("docs")),
    all<Pending>(tx.objectStore("pending")),
    get("rev"),
    get("owner"),
  ]);
  return {
    docs,
    pending: pending.sort((a, b) => a.at - b.at),
    rev: typeof rev === "number" ? rev : 0,
    owner: typeof owner === "string" ? owner : "",
  };
}

export async function saveDocs(docs: Stored[], rev: number) {
  const db = await open();
  if (!db) return;
  const tx = db.transaction(["docs", "meta"], "readwrite");
  const store = tx.objectStore("docs");
  for (const d of docs) {
    if (d.data === null) store.delete(d.path);
    else store.put(d);
  }
  tx.objectStore("meta").put(rev, "rev");
  await done(tx);
}

export async function putPending(p: Pending) {
  const db = await open();
  if (!db) return;
  const tx = db.transaction("pending", "readwrite");
  tx.objectStore("pending").put(p);
  await done(tx);
}

export async function dropPending(id: string) {
  const db = await open();
  if (!db) return;
  const tx = db.transaction("pending", "readwrite");
  tx.objectStore("pending").delete(id);
  await done(tx);
}

/** Forgets everything on this device (a different person signed in here). */
export async function clearAll(owner: string) {
  const db = await open();
  if (!db) return;
  const tx = db.transaction(["docs", "pending", "meta"], "readwrite");
  tx.objectStore("docs").clear();
  tx.objectStore("pending").clear();
  tx.objectStore("meta").clear();
  tx.objectStore("meta").put(owner, "owner");
  await done(tx);
}
