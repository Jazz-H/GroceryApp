// The app's side of Stocked's sync (ADR 0001): the household's documents as the server last sent them, the
// writes this device made that the server hasn't confirmed yet (shown straight away, kept across restarts),
// and a live connection that brings the other phone's changes in the moment they're saved.
import { applyOps, type DocData, type Op, WriteError, parentOf } from "./model";
import * as idb from "./idb";

export type Change = {
  /** Paths whose data changed (in the server copy or the local view). */
  paths: Set<string>;
  /** True when only the "from cache" or "pending" status changed. */
  meta: boolean;
};
type Listener = (c: Change) => void;

type ServerDoc = { p: string; d: DocData | null; r: number };
type Waiter = { ok: () => void; bad: (e: Error) => void };

export type Me = {
  uid: string;
  email: string;
  name: string;
  householdId: string;
};

const API = "/api";

function newId() {
  return crypto.randomUUID();
}

class Engine {
  private server = new Map<string, { data: DocData; rev: number }>();
  private view = new Map<string, DocData>();
  private pending: idb.Pending[] = [];
  private pendingPaths = new Set<string>();
  private waiters = new Map<string, Waiter>();
  private listeners = new Set<Listener>();
  private rev = 0;
  private flushing = false;
  private socket: WebSocket | null = null;
  private retry = 0;
  private started: Promise<void> | null = null;
  private lastSeen = 0;
  /** False until the server has answered once since the app opened. */
  synced = false;
  me: Me | null = null;

  start(me: Me): Promise<void> {
    this.me = me;
    if (this.started) return this.started;
    this.started = (async () => {
      const saved = await idb.loadAll();
      if (saved.owner !== me.uid) await idb.clearAll(me.uid);
      else {
        for (const d of saved.docs)
          if (d.data) this.server.set(d.path, { data: d.data, rev: d.rev });
        this.rev = saved.rev;
        this.pending = saved.pending;
      }
      this.rebuild(new Set(this.server.keys()), false);
      void this.sync();
      this.connect();
      window.addEventListener("online", () => {
        void this.sync();
        this.connect();
      });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        // A phone that slept may have a dead socket that still says it's open.
        if (Date.now() - this.lastSeen > 45_000) this.socket?.close();
        void this.sync();
        this.connect();
      });
    })();
    return this.started;
  }

  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }

  get(path: string): DocData | null {
    return this.view.get(path) ?? null;
  }
  serverRev(path: string): number {
    return this.server.get(path)?.rev ?? 0;
  }
  hasPending(path: string) {
    return this.pendingPaths.has(path);
  }
  /** Every document directly under a collection path. */
  children(coll: string): [string, DocData][] {
    const out: [string, DocData][] = [];
    for (const [p, d] of this.view) if (parentOf(p) === coll) out.push([p, d]);
    return out;
  }

  /** Saves a write: shown at once, sent when there's a connection. Resolves when the server has it, or
   *  straight away when offline (it stays queued on the device). */
  write(ops: Op[], reads?: { path: string; rev: number }[]): Promise<void> {
    const p: idb.Pending = { id: newId(), ops, reads, at: Date.now() };
    // Fail fast on a write that can't apply here either (an update to a missing doc).
    applyOps(this.view as Map<string, DocData | null>, ops, p.at);
    this.pending.push(p);
    void idb.putPending(p);
    this.rebuild(new Set(ops.map((o) => o.path)), false);
    const done = new Promise<void>((ok, bad) => {
      this.waiters.set(p.id, { ok, bad });
      if (!navigator.onLine) ok();
    });
    void this.flush();
    return done;
  }

  private rebuild(paths: Set<string>, meta: boolean) {
    const base = new Map<string, DocData | null>();
    for (const [p, v] of this.server) base.set(p, v.data);
    this.pendingPaths.clear();
    const keep: idb.Pending[] = [];
    for (const w of this.pending) {
      try {
        for (const [p, d] of applyOps(base, w.ops, w.at)) {
          base.set(p, d);
          this.pendingPaths.add(p);
          paths.add(p);
        }
        keep.push(w);
      } catch (e) {
        // A queued write that no longer applies (the doc was deleted on the other phone): drop it.
        this.settle(w.id, e as Error);
        void idb.dropPending(w.id);
      }
    }
    this.pending = keep;
    this.view = new Map();
    for (const [p, d] of base) if (d) this.view.set(p, d);
    for (const l of this.listeners) l({ paths, meta });
  }

  private settle(id: string, err?: Error) {
    const w = this.waiters.get(id);
    this.waiters.delete(id);
    if (!w) return;
    if (err) w.bad(err);
    else w.ok();
  }

  /** Takes in documents from the server (a sync answer or a live message). `settled`: paths of a write that just
   *  stopped being pending; they're shown again even when the live message already brought the data. */
  private receive(docs: ServerDoc[], rev: number, settled: string[] = []) {
    const paths = new Set<string>(settled);
    const store: idb.Stored[] = [];
    for (const d of docs) {
      const have = this.server.get(d.p);
      if (have && have.rev >= d.r) continue;
      if (d.d) this.server.set(d.p, { data: d.d, rev: d.r });
      else this.server.delete(d.p);
      paths.add(d.p);
      store.push({ path: d.p, data: d.d, rev: d.r });
    }
    if (rev > this.rev) this.rev = rev;
    if (store.length || rev) void idb.saveDocs(store, this.rev);
    const first = !this.synced;
    this.synced = true;
    if (paths.size || first) this.rebuild(paths, !paths.size);
  }

  private async sync() {
    try {
      const res = await fetch(`${API}/sync?since=${this.rev}`, {
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error(`sync ${res.status}`);
      const body = (await res.json()) as { rev: number; docs: ServerDoc[] };
      this.receive(body.docs, body.rev);
      void this.flush();
    } catch {
      // Offline or the server is down: the device copy carries on and the next connect tries again.
    }
  }

  private async flush() {
    if (this.flushing || !navigator.onLine) return;
    this.flushing = true;
    try {
      while (this.pending.length) {
        const w = this.pending[0];
        let res: Response;
        try {
          res = await fetch(`${API}/write`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(w),
          });
        } catch {
          return; // offline: try again on the next connect
        }
        if (res.status >= 500 || res.status === 429) return;
        const body = (await res.json().catch(() => ({}))) as {
          rev?: number;
          docs?: ServerDoc[];
          error?: string;
          code?: WriteError["code"];
        };
        this.pending.shift();
        void idb.dropPending(w.id);
        if (res.ok) {
          // The live socket often brings the same docs first; the write still has to stop counting as pending.
          this.receive(
            body.docs ?? [],
            body.rev ?? 0,
            w.ops.map((o) => o.path),
          );
          this.settle(w.id);
        } else {
          // A transaction that lost a race: get the newest data first, so its retry reads it.
          if (res.status === 409) await this.sync();
          this.rebuild(new Set(w.ops.map((o) => o.path)), false);
          this.settle(
            w.id,
            new WriteError(
              body.code ?? "permission-denied",
              body.error ?? `HTTP ${res.status}`,
            ),
          );
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  private connect() {
    if (this.socket || !navigator.onLine) return;
    const url = new URL(`${API}/live`, location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      return;
    }
    this.socket = ws;
    let ping: ReturnType<typeof setInterval> | undefined;
    ws.onopen = () => {
      this.retry = 0;
      this.lastSeen = Date.now();
      ping = setInterval(() => ws.readyState === 1 && ws.send("ping"), 25_000);
      // Anything saved while the socket was down.
      void this.sync();
    };
    ws.onmessage = (e) => {
      this.lastSeen = Date.now();
      if (e.data === "pong") return;
      try {
        const msg = JSON.parse(String(e.data)) as {
          rev: number;
          docs: ServerDoc[];
        };
        if (Array.isArray(msg.docs)) this.receive(msg.docs, msg.rev);
      } catch {
        // not ours
      }
    };
    ws.onclose = () => {
      clearInterval(ping);
      if (this.socket === ws) this.socket = null;
      const wait = Math.min(30_000, 1000 * 2 ** this.retry++);
      setTimeout(() => this.connect(), wait);
    };
    // An error is always followed by close, which reconnects; closing here again can loop.
  }
}

export const engine = new Engine();

/** Who's signed in (Cloudflare Access did the sign-in before the page loaded). Null when not signed in. */
export async function fetchMe(): Promise<Me | null> {
  try {
    const res = await fetch(`${API}/me`, { credentials: "same-origin" });
    if (res.ok) {
      const me = (await res.json()) as Me;
      localStorage.setItem("stocked-me", JSON.stringify(me));
      return me;
    }
    if (res.status === 401 || res.status === 403) {
      localStorage.removeItem("stocked-me");
      return null;
    }
  } catch {
    // offline: fall through to the last known sign-in
  }
  try {
    const saved = JSON.parse(
      localStorage.getItem("stocked-me") ?? "null",
    ) as Me | null;
    return saved?.uid ? saved : null;
  } catch {
    return null;
  }
}
