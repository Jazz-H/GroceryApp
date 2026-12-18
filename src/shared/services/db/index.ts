// The slice of Firestore's API that Stocked uses, on Stocked's own sync (ADR 0001). The features keep calling
// doc, collection, onSnapshot, writeBatch and friends exactly as before; reads come from the device copy and
// queries run here on the device (one household's data is small), writes go through engine.write.
import { engine } from "./engine";
import {
  Timestamp,
  WriteError,
  decode,
  encode,
  idOf,
  isDocPath,
  parentOf,
  type DocData,
  type Json,
  type Op,
} from "./model";

export { Timestamp };
export type DocumentData = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export type Firestore = { readonly kind: "db" };
export const db: Firestore = { kind: "db" };

export class CollectionReference {
  readonly type = "collection";
  constructor(readonly path: string) {}
  get id() {
    return idOf(this.path);
  }
}
export class DocumentReference {
  readonly type = "document";
  constructor(readonly path: string) {}
  get id() {
    return idOf(this.path);
  }
  get parent() {
    return new CollectionReference(parentOf(this.path));
  }
}

const autoId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) =>
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789".charAt(
      b % 62,
    ),
  ).join("");

export function collection(
  parent: Firestore | DocumentReference,
  ...segments: string[]
): CollectionReference {
  const base = parent instanceof DocumentReference ? [parent.path] : [];
  return new CollectionReference([...base, ...segments].join("/"));
}

export function doc(
  parent: Firestore | CollectionReference,
  ...segments: string[]
): DocumentReference {
  if (parent instanceof CollectionReference)
    return new DocumentReference(
      [parent.path, ...(segments.length ? segments : [autoId()])].join("/"),
    );
  const path = segments.join("/");
  if (!isDocPath(path))
    throw new WriteError("invalid-argument", `Bad document path ${path}`);
  return new DocumentReference(path);
}

// ---------- Queries ----------

type WhereOp =
  | "=="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  | "in"
  | "not-in"
  | "array-contains"
  | "array-contains-any";
type Constraint =
  | { kind: "where"; field: string; op: WhereOp; value: unknown }
  | { kind: "orderBy"; field: string; dir: "asc" | "desc" }
  | { kind: "limit"; n: number };

export class Query {
  readonly type = "query";
  constructor(
    readonly coll: CollectionReference,
    readonly constraints: Constraint[],
  ) {}
}
export const where = (
  field: string,
  op: WhereOp,
  value: unknown,
): Constraint => ({
  kind: "where",
  field,
  op,
  value,
});
export const orderBy = (
  field: string,
  dir: "asc" | "desc" = "asc",
): Constraint => ({
  kind: "orderBy",
  field,
  dir,
});
export const limit = (n: number): Constraint => ({ kind: "limit", n });
export function query(q: CollectionReference | Query, ...cs: Constraint[]) {
  return q instanceof Query
    ? new Query(q.coll, [...q.constraints, ...cs])
    : new Query(q, cs);
}

function field(d: DocData, path: string): Json | undefined {
  let v: Json | undefined = d;
  for (const k of path.split(".")) {
    if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
    v = (v as DocData)[k];
  }
  return v;
}
/** Comparable form: timestamps as numbers, Timestamp objects from the app too. */
function key(v: unknown): unknown {
  if (v instanceof Timestamp) return v.toMillis();
  if (v && typeof v === "object" && "__ts" in v)
    return (v as { __ts: number }).__ts;
  return v;
}
const eq = (a: unknown, b: unknown) =>
  JSON.stringify(key(a)) === JSON.stringify(key(b));
function cmp(a: unknown, b: unknown): number {
  const x = key(a);
  const y = key(b);
  const rank = (v: unknown) =>
    v === null
      ? 0
      : typeof v === "boolean"
        ? 1
        : typeof v === "number"
          ? 2
          : typeof v === "string"
            ? 3
            : 4;
  if (rank(x) !== rank(y)) return rank(x) - rank(y);
  if (typeof x === "number" || typeof x === "string" || typeof x === "boolean")
    return x < (y as typeof x) ? -1 : x > (y as typeof x) ? 1 : 0;
  return 0;
}
function matches(
  d: DocData,
  c: Extract<Constraint, { kind: "where" }>,
): boolean {
  const v = field(d, c.field);
  const w = c.value;
  switch (c.op) {
    case "==":
      return v !== undefined && eq(v, w);
    case "!=":
      return v !== undefined && !eq(v, w);
    case "<":
      return v !== undefined && cmp(v, w) < 0;
    case "<=":
      return v !== undefined && cmp(v, w) <= 0;
    case ">":
      return v !== undefined && cmp(v, w) > 0;
    case ">=":
      return v !== undefined && cmp(v, w) >= 0;
    case "in":
      return Array.isArray(w) && w.some((x) => eq(v, x));
    case "not-in":
      return v !== undefined && Array.isArray(w) && !w.some((x) => eq(v, x));
    case "array-contains":
      return Array.isArray(v) && v.some((x) => eq(x, w));
    case "array-contains-any":
      return (
        Array.isArray(v) &&
        Array.isArray(w) &&
        v.some((x) => w.some((y) => eq(x, y)))
      );
  }
}

function run(q: Query): [string, DocData][] {
  let rows = engine.children(q.coll.path);
  const orders: Extract<Constraint, { kind: "orderBy" }>[] = [];
  let max = Infinity;
  for (const c of q.constraints) {
    if (c.kind === "where") rows = rows.filter(([, d]) => matches(d, c));
    else if (c.kind === "orderBy") orders.push(c);
    else max = c.n;
  }
  // Like Firestore, ordering by a field leaves out documents that don't have it.
  for (const o of orders)
    rows = rows.filter(([, d]) => field(d, o.field) !== undefined);
  rows.sort(([pa, a], [pb, b]) => {
    for (const o of orders) {
      const c = cmp(field(a, o.field), field(b, o.field));
      if (c) return o.dir === "desc" ? -c : c;
    }
    return pa < pb ? -1 : pa > pb ? 1 : 0;
  });
  return rows.slice(0, max);
}

// ---------- Snapshots ----------

export type SnapshotMetadata = {
  hasPendingWrites: boolean;
  fromCache: boolean;
};

export class DocumentSnapshot {
  readonly metadata: SnapshotMetadata;
  constructor(
    readonly ref: DocumentReference,
    private readonly raw: DocData | null,
  ) {
    this.metadata = {
      hasPendingWrites: engine.hasPending(ref.path),
      fromCache: !engine.synced,
    };
  }
  get id() {
    return this.ref.id;
  }
  exists(): this is QueryDocumentSnapshot {
    return this.raw !== null;
  }

  data(_options?: { serverTimestamps?: string }): DocumentData | undefined {
    return this.raw ? (decode(this.raw) as DocumentData) : undefined;
  }
  get(path: string): unknown {
    return this.raw ? decode(field(this.raw, path) ?? null) : undefined;
  }
}
/** A snapshot known to exist (every one a query returns), so data() is never undefined. */
export class QueryDocumentSnapshot extends DocumentSnapshot {
  override data(_options?: { serverTimestamps?: string }): DocumentData {
    return super.data() ?? {};
  }
}

export class QuerySnapshot {
  readonly metadata: SnapshotMetadata;
  constructor(readonly docs: QueryDocumentSnapshot[]) {
    this.metadata = {
      hasPendingWrites: docs.some((d) => d.metadata.hasPendingWrites),
      fromCache: !engine.synced,
    };
  }
  get empty() {
    return this.docs.length === 0;
  }
  get size() {
    return this.docs.length;
  }
  forEach(fn: (d: QueryDocumentSnapshot) => void) {
    this.docs.forEach(fn);
  }
}

const snapDoc = (ref: DocumentReference) =>
  new DocumentSnapshot(ref, engine.get(ref.path));
const snapQuery = (q: Query) =>
  new QuerySnapshot(
    run(q).map(
      ([p, d]) => new QueryDocumentSnapshot(new DocumentReference(p), d),
    ),
  );
const asQuery = (r: CollectionReference | Query) =>
  r instanceof Query ? r : new Query(r, []);

type Opts = { includeMetadataChanges?: boolean };
type ErrorFn = (e: WriteError) => void;

type DocNext = (s: DocumentSnapshot) => void;
type QueryNext = (s: QuerySnapshot) => void;
export function onSnapshot(
  ref: DocumentReference,
  next: DocNext,
  error?: ErrorFn,
): () => void;
export function onSnapshot(
  ref: DocumentReference,
  opts: Opts,
  next: DocNext,
  error?: ErrorFn,
): () => void;
export function onSnapshot(
  ref: CollectionReference | Query,
  next: QueryNext,
  error?: ErrorFn,
): () => void;
export function onSnapshot(
  ref: CollectionReference | Query,
  opts: Opts,
  next: QueryNext,
  error?: ErrorFn,
): () => void;
export function onSnapshot(
  ref: DocumentReference | CollectionReference | Query,
  ...args: unknown[]
): () => void {
  const opts = (typeof args[0] === "object" ? args.shift() : {}) as Opts;
  const next = args[0] as (s: unknown) => void;
  const isDoc = ref instanceof DocumentReference;
  const coll = isDoc
    ? null
    : asQuery(ref as CollectionReference | Query).coll.path;
  const emit = () =>
    next(isDoc ? snapDoc(ref) : snapQuery(asQuery(ref as Query)));
  let live = true;
  queueMicrotask(() => live && emit());
  const off = engine.subscribe(({ paths, meta }) => {
    if (meta) {
      if (opts.includeMetadataChanges || isDoc) emit();
      return;
    }
    for (const p of paths)
      if (isDoc ? p === (ref as DocumentReference).path : parentOf(p) === coll)
        return emit();
  });
  return () => {
    live = false;
    off();
  };
}

export async function getDoc(ref: DocumentReference) {
  return snapDoc(ref);
}
export async function getDocs(q: CollectionReference | Query) {
  return snapQuery(asQuery(q));
}

// ---------- Writes ----------

export const serverTimestamp = () => ({ __op: "now" }) as unknown as Timestamp;
export const increment = (by: number) =>
  ({ __op: "inc", by }) as unknown as number;
export const arrayUnion = (...values: unknown[]) =>
  ({ __op: "union", values: values.map(encode) }) as unknown as never;
export const arrayRemove = (...values: unknown[]) =>
  ({ __op: "remove", values: values.map(encode) }) as unknown as never;
export const deleteField = () => ({ __op: "del" }) as unknown as never;

const data = (d: unknown) => encode(d) as DocData;

export class WriteBatch {
  protected ops: Op[] = [];
  set(ref: DocumentReference, d: DocumentData, options?: { merge?: boolean }) {
    this.ops.push({
      op: "set",
      path: ref.path,
      data: data(d),
      merge: !!options?.merge,
    });
    return this;
  }
  update(ref: DocumentReference, d: DocumentData) {
    this.ops.push({ op: "update", path: ref.path, data: data(d) });
    return this;
  }
  delete(ref: DocumentReference) {
    this.ops.push({ op: "delete", path: ref.path });
    return this;
  }
  commit(): Promise<void> {
    return this.ops.length ? engine.write(this.ops) : Promise.resolve();
  }
}

export const writeBatch = (_db: Firestore) => new WriteBatch();

export const setDoc = (
  ref: DocumentReference,
  d: DocumentData,
  options?: { merge?: boolean },
) => new WriteBatch().set(ref, d, options).commit();
export const updateDoc = (ref: DocumentReference, d: DocumentData) =>
  new WriteBatch().update(ref, d).commit();
export const deleteDoc = (ref: DocumentReference) =>
  new WriteBatch().delete(ref).commit();
export async function addDoc(coll: CollectionReference, d: DocumentData) {
  const ref = doc(coll);
  await setDoc(ref, d);
  return ref;
}

class Transaction extends WriteBatch {
  reads: { path: string; rev: number }[] = [];
  async get(ref: DocumentReference) {
    this.reads.push({ path: ref.path, rev: engine.serverRev(ref.path) });
    return snapDoc(ref);
  }
  commitTx() {
    return this.ops.length
      ? engine.write(this.ops, this.reads)
      : Promise.resolve();
  }
}

/** Reads, then writes only if nothing it read changed on the server meanwhile; retries a few times. */
export async function runTransaction<T>(
  _db: Firestore,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const tx = new Transaction();
    const result = await fn(tx);
    try {
      await tx.commitTx();
      return result;
    } catch (e) {
      if ((e as WriteError).code !== "aborted" || attempt >= 4) throw e;
    }
  }
}
