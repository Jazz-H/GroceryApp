// Stocked's documents in D1 (ADR 0001), and the one function that applies a write to them. The write path runs
// only inside the household's Durable Object (hub.ts), one write at a time, so revisions are handed out in order
// and two phones checking things off at once never overwrite each other's fields.
import {
  applyOps,
  isDocPath,
  parentOf,
  WriteError,
  type DocData,
  type Op,
} from "../../src/shared/services/db/model";

export type Row = { path: string; data: DocData | null; rev: number };
export type WireDoc = { p: string; d: DocData | null; r: number };
export const wire = (r: Row): WireDoc => ({ p: r.path, d: r.data, r: r.rev });

/** Storage, so the write rules can be tested without D1. */
export interface Store {
  get(paths: string[]): Promise<Map<string, Row>>;
  children(coll: string): Promise<Row[]>;
  since(rev: number): Promise<{ rev: number; rows: Row[] }>;
  lastRev(): Promise<number>;
  seenWrite(id: string): Promise<number | null>;
  /** Saves the rows (data null: deleted) and the new last revision together. */
  commit(
    rows: Row[],
    rev: number,
    who: string,
    at: number,
    writeId?: string,
  ): Promise<void>;
  count(): Promise<number>;
}

export const MAX_DOC_BYTES = 256 * 1024;
export const MAX_OPS = 500;

export type Write = {
  id?: string;
  ops: Op[];
  reads?: { path: string; rev: number }[];
};

/** Paths a signed-in member may write: their household and their own profile. */
export function allowedPath(path: string, householdId: string, uid: string) {
  if (!isDocPath(path)) return false;
  const hh = `households/${householdId}`;
  return path === hh || path.startsWith(`${hh}/`) || path === `users/${uid}`;
}

function validate(w: unknown): Write {
  const b = w as Write;
  if (!b || !Array.isArray(b.ops) || !b.ops.length || b.ops.length > MAX_OPS)
    throw new WriteError(
      "invalid-argument",
      "A write needs 1 to 500 operations",
    );
  for (const o of b.ops) {
    if (
      !o ||
      typeof o.path !== "string" ||
      !["set", "update", "delete"].includes(o.op)
    )
      throw new WriteError("invalid-argument", "Bad operation");
  }
  if (b.reads && !Array.isArray(b.reads))
    throw new WriteError("invalid-argument", "Bad reads");
  if (b.id !== undefined && (typeof b.id !== "string" || b.id.length > 64))
    throw new WriteError("invalid-argument", "Bad write id");
  return b;
}

/**
 * Applies one write for a member. Throws WriteError for a write that isn't allowed, doesn't apply, or (a
 * transaction) read something that changed since. Returns the rows it saved, with their new revision.
 */
export class Writer {
  private rev: number | null = null;
  constructor(
    private readonly store: Store,
    private readonly householdId: string,
  ) {}

  async apply(
    input: unknown,
    uid: string,
    now: number,
  ): Promise<{ rev: number; rows: Row[] }> {
    const w = validate(input);
    if (w.id) {
      const seen = await this.store.seenWrite(w.id);
      if (seen !== null) return { rev: seen, rows: [] };
    }
    for (const o of w.ops)
      if (!allowedPath(o.path, this.householdId, uid))
        throw new WriteError(
          "permission-denied",
          `Not allowed to write ${o.path}`,
        );
    const paths = [
      ...new Set([
        ...w.ops.map((o) => o.path),
        ...(w.reads ?? []).map((r) => r.path),
      ]),
    ];
    const current = await this.store.get(paths);
    for (const r of w.reads ?? [])
      if ((current.get(r.path)?.rev ?? 0) !== r.rev)
        throw new WriteError(
          "aborted",
          "Changed on the other phone; try again",
        );
    const docs = new Map<string, DocData | null>();
    for (const [p, row] of current) docs.set(p, row.data);
    const changed = applyOps(docs, w.ops, now);
    if (this.rev === null) this.rev = await this.store.lastRev();
    const rows: Row[] = [];
    let rev = this.rev;
    for (const [path, data] of changed) {
      if (data && JSON.stringify(data).length > MAX_DOC_BYTES)
        throw new WriteError("invalid-argument", `${path} is too big`);
      rows.push({ path, data, rev: ++rev });
    }
    await this.store.commit(rows, rev, uid, now, w.id);
    this.rev = rev;
    return { rev, rows };
  }

  /** Loads documents brought over from Firebase, into an empty database only. */
  async load(
    docs: { path: string; data: DocData }[],
    uid: string,
    now: number,
  ) {
    if ((await this.store.count()) > 0)
      throw new WriteError(
        "aborted",
        "Stocked already has data here, so nothing was brought over.",
      );
    if (this.rev === null) this.rev = await this.store.lastRev();
    let rev = this.rev;
    const rows: Row[] = [];
    for (const d of docs) {
      if (
        !allowedPath(d.path, this.householdId, uid) &&
        !d.path.startsWith("users/")
      )
        throw new WriteError(
          "permission-denied",
          `Not allowed to bring over ${d.path}`,
        );
      if (!isDocPath(d.path) || !d.data || typeof d.data !== "object")
        throw new WriteError("invalid-argument", `Bad document ${d.path}`);
      rows.push({ path: d.path, data: d.data, rev: ++rev });
    }
    for (let i = 0; i < rows.length; i += 200)
      await this.store.commit(
        rows.slice(i, i + 200),
        rows[Math.min(i + 199, rows.length - 1)].rev,
        uid,
        now,
      );
    this.rev = rev;
    return { rev, count: rows.length };
  }
}

// ---------- D1 ----------

export interface D1Like {
  prepare(sql: string): D1Stmt;
  batch(stmts: D1Stmt[]): Promise<unknown>;
}
export interface D1Stmt {
  bind(...v: unknown[]): D1Stmt;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}

type DbRow = { path: string; data: string | null; rev: number };
const parse = (r: DbRow): Row => ({
  path: r.path,
  data: r.data === null ? null : (JSON.parse(r.data) as DocData),
  rev: r.rev,
});

/** Tombstones older than this are forgotten; a phone offline longer than that starts fresh. */
export const TOMBSTONE_DAYS = 60;

export function d1Store(db: D1Like): Store {
  return {
    async get(paths) {
      const out = new Map<string, Row>();
      for (let i = 0; i < paths.length; i += 90) {
        const part = paths.slice(i, i + 90);
        const { results } = await db
          .prepare(
            `SELECT path, data, rev FROM docs WHERE path IN (${part.map(() => "?").join(",")})`,
          )
          .bind(...part)
          .all<DbRow>();
        for (const r of results) out.set(r.path, parse(r));
      }
      return out;
    },
    async children(coll) {
      const { results } = await db
        .prepare(
          "SELECT path, data, rev FROM docs WHERE coll = ? AND data IS NOT NULL",
        )
        .bind(coll)
        .all<DbRow>();
      return results.map(parse);
    },
    async since(rev) {
      const [last, rows] = await Promise.all([
        db.prepare("SELECT n FROM seq WHERE id = 1").first<{ n: number }>(),
        db
          .prepare(
            rev > 0
              ? "SELECT path, data, rev FROM docs WHERE rev > ? ORDER BY rev"
              : "SELECT path, data, rev FROM docs WHERE rev > ? AND data IS NOT NULL ORDER BY rev",
          )
          .bind(rev)
          .all<DbRow>(),
      ]);
      return { rev: last?.n ?? 0, rows: rows.results.map(parse) };
    },
    async lastRev() {
      return (
        (
          await db
            .prepare("SELECT n FROM seq WHERE id = 1")
            .first<{ n: number }>()
        )?.n ?? 0
      );
    },
    async seenWrite(id) {
      return (
        (
          await db
            .prepare("SELECT rev FROM writes WHERE id = ?")
            .bind(id)
            .first<{ rev: number }>()
        )?.rev ?? null
      );
    },
    async commit(rows, rev, who, at, writeId) {
      const stmts = rows.map((r) =>
        db
          .prepare(
            "INSERT INTO docs (path, coll, data, rev, at, who) VALUES (?, ?, ?, ?, ?, ?) " +
              "ON CONFLICT (path) DO UPDATE SET data = excluded.data, rev = excluded.rev, at = excluded.at, who = excluded.who",
          )
          .bind(
            r.path,
            parentOf(r.path),
            r.data === null ? null : JSON.stringify(r.data),
            r.rev,
            at,
            who,
          ),
      );
      stmts.push(db.prepare("UPDATE seq SET n = ? WHERE id = 1").bind(rev));
      if (writeId) {
        stmts.push(
          db
            .prepare(
              "INSERT OR IGNORE INTO writes (id, rev, at) VALUES (?, ?, ?)",
            )
            .bind(writeId, rev, at),
        );
        stmts.push(
          db
            .prepare("DELETE FROM writes WHERE at < ?")
            .bind(at - 7 * 86_400_000),
        );
      }
      stmts.push(
        db
          .prepare("DELETE FROM docs WHERE data IS NULL AND at < ?")
          .bind(at - TOMBSTONE_DAYS * 86_400_000),
      );
      await db.batch(stmts);
    },
    async count() {
      return (
        (
          await db
            .prepare("SELECT COUNT(*) AS n FROM docs")
            .first<{ n: number }>()
        )?.n ?? 0
      );
    },
  };
}

/** The same, in memory, for tests and local dev. */
export function memoryStore(): Store & { rows: Map<string, Row> } {
  const rows = new Map<string, Row>();
  const seen = new Map<string, number>();
  let last = 0;
  return {
    rows,
    async get(paths) {
      const out = new Map<string, Row>();
      for (const p of paths)
        if (rows.has(p)) out.set(p, structuredClone(rows.get(p)!));
      return out;
    },
    async children(coll) {
      return [...rows.values()]
        .filter((r) => r.data && parentOf(r.path) === coll)
        .map((r) => structuredClone(r));
    },
    async since(rev) {
      for (const r of rows.values()) last = Math.max(last, r.rev);
      return {
        rev: last,
        rows: [...rows.values()]
          .filter((r) => r.rev > rev && (rev > 0 || r.data))
          .sort((a, b) => a.rev - b.rev)
          .map((r) => structuredClone(r)),
      };
    },
    async lastRev() {
      // Rows put straight in by a test count too.
      for (const r of rows.values()) last = Math.max(last, r.rev);
      return last;
    },
    async seenWrite(id) {
      return seen.get(id) ?? null;
    },
    async commit(list, rev, _who, _at, writeId) {
      for (const r of list) rows.set(r.path, structuredClone(r));
      last = rev;
      if (writeId) seen.set(writeId, rev);
    },
    async count() {
      return rows.size;
    },
  };
}
