// Stocked's document model on Cloudflare (ADR 0001). The app keeps the shape it had on Firestore: documents
// at paths like "households/H/items/X", each a JSON object. This module is pure and shared by the app (to show
// a change before the server has it) and the Worker (which applies it for real, one write at a time), so both
// reach the same result from the same operations.
//
// On the wire and in D1, a timestamp is {"__ts": ms}. Write-time values (the server's clock, add a number,
// add to a list, delete a field) are {"__op": ...} markers that only appear inside operations.

export type Json =
  null | boolean | number | string | Json[] | { [k: string]: Json };
export type DocData = { [k: string]: Json };

/** Firestore's Timestamp, kept so the app's code reads the same: toMillis(), toDate(), seconds. */
export class Timestamp {
  constructor(
    readonly seconds: number,
    readonly nanoseconds: number,
  ) {}
  static fromMillis(ms: number) {
    const s = Math.floor(ms / 1000);
    return new Timestamp(s, Math.round((ms - s * 1000) * 1e6));
  }
  static fromDate(d: Date) {
    return Timestamp.fromMillis(d.getTime());
  }
  static now() {
    return Timestamp.fromMillis(Date.now());
  }
  toMillis() {
    return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6);
  }
  toDate() {
    return new Date(this.toMillis());
  }
  isEqual(o: Timestamp) {
    return o.seconds === this.seconds && o.nanoseconds === this.nanoseconds;
  }
  valueOf() {
    return String(this.toMillis()).padStart(16, "0");
  }
  toJSON() {
    return { __ts: this.toMillis() };
  }
}

export type Sentinel =
  | { __op: "now" }
  | { __op: "inc"; by: number }
  | { __op: "union"; values: Json[] }
  | { __op: "remove"; values: Json[] }
  | { __op: "del" };

export type Op =
  | { op: "set"; path: string; data: DocData; merge?: boolean }
  | { op: "update"; path: string; data: DocData }
  | { op: "delete"; path: string };

/** Paths are "coll/id" or deeper with an even number of parts, made of safe characters only. */
const SEGMENT = /^[\w.@:+-]{1,200}$/;
export function isDocPath(path: string) {
  const parts = path.split("/");
  return parts.length % 2 === 0 && parts.every((p) => SEGMENT.test(p));
}
export const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
export const idOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const isSentinel = (v: unknown): v is Sentinel =>
  isObj(v) && typeof v.__op === "string";
const isTs = (v: unknown): v is { __ts: number } =>
  isObj(v) && typeof v.__ts === "number" && Object.keys(v).length === 1;

/** App values → JSON for the wire: Timestamps and Dates become {"__ts": ms}, undefined fields are dropped. */
export function encode(v: unknown): Json {
  if (v instanceof Timestamp) return { __ts: v.toMillis() };
  if (v instanceof Date) return { __ts: v.getTime() };
  if (Array.isArray(v))
    return v.map((x) => (x === undefined ? null : encode(x)));
  if (isObj(v)) {
    if (isSentinel(v)) return v as unknown as Json;
    const out: DocData = {};
    for (const [k, x] of Object.entries(v))
      if (x !== undefined) out[k] = encode(x);
    return out;
  }
  if (typeof v === "number" && !Number.isFinite(v)) return null;
  return v as Json;
}

/** Stored JSON → app values: {"__ts": ms} becomes a Timestamp. */
export function decode(v: Json): unknown {
  if (Array.isArray(v)) return v.map(decode);
  if (isObj(v)) {
    if (isTs(v)) return Timestamp.fromMillis(v.__ts);
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = decode(x as Json);
    return out;
  }
  return v;
}

const same = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);

/** What a write-time value becomes, given what the field held before. */
function resolve(
  v: Json,
  before: Json | undefined,
  now: number,
): Json | undefined {
  if (isSentinel(v)) {
    switch (v.__op) {
      case "now":
        return { __ts: now };
      case "inc":
        return (typeof before === "number" ? before : 0) + v.by;
      case "union": {
        const base = Array.isArray(before) ? [...before] : [];
        for (const x of v.values)
          if (!base.some((y) => same(x, y))) base.push(x);
        return base;
      }
      case "remove":
        return Array.isArray(before)
          ? before.filter((y) => !v.values.some((x) => same(x, y)))
          : [];
      case "del":
        return undefined;
    }
  }
  if (isObj(v) && !isTs(v)) {
    const out: DocData = {};
    for (const [k, x] of Object.entries(v)) {
      const r = resolve(x as Json, undefined, now);
      if (r !== undefined) out[k] = r;
    }
    return out;
  }
  return v;
}

/** Firestore's set with merge: maps merge field by field, everything else is replaced. */
function mergeInto(base: DocData, patch: DocData, now: number): DocData {
  const out: DocData = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (isObj(v) && !isSentinel(v) && !isTs(v)) {
      const prev = isObj(out[k]) && !isTs(out[k]) ? (out[k] as DocData) : {};
      out[k] = mergeInto(prev, v as DocData, now);
      continue;
    }
    const r = resolve(v, out[k], now);
    if (r === undefined) delete out[k];
    else out[k] = r;
  }
  return out;
}

/** Firestore's update: each key is a field path ("members.abc.name") replaced on its own. */
function updateFields(base: DocData, patch: DocData, now: number): DocData {
  const out: DocData = structuredClone(base);
  for (const [path, v] of Object.entries(patch)) {
    const keys = path.split(".");
    let node: DocData = out;
    for (const k of keys.slice(0, -1)) {
      if (!isObj(node[k]) || isTs(node[k])) node[k] = {};
      node = node[k] as DocData;
    }
    const last = keys[keys.length - 1];
    const r = resolve(v, node[last], now);
    if (r === undefined) delete node[last];
    else node[last] = r;
  }
  return out;
}

export class WriteError extends Error {
  constructor(
    readonly code:
      "not-found" | "invalid-argument" | "permission-denied" | "aborted",
    message: string,
  ) {
    super(message);
  }
}

/**
 * Applies operations in order to the documents they touch. `docs` holds the current data (null or missing:
 * no document); returns every path that was touched with its new data (null: deleted).
 */
export function applyOps(
  docs: ReadonlyMap<string, DocData | null>,
  ops: readonly Op[],
  now: number,
): Map<string, DocData | null> {
  const changed = new Map<string, DocData | null>();
  const current = (p: string) =>
    changed.has(p) ? changed.get(p)! : (docs.get(p) ?? null);
  for (const o of ops) {
    if (!isDocPath(o.path))
      throw new WriteError("invalid-argument", `Bad path ${o.path}`);
    if (o.op === "delete") {
      changed.set(o.path, null);
      continue;
    }
    if (!isObj(o.data))
      throw new WriteError("invalid-argument", "Data must be an object");
    const before = current(o.path);
    if (o.op === "update") {
      if (!before)
        throw new WriteError("not-found", `No document at ${o.path}`);
      changed.set(o.path, updateFields(before, o.data, now));
    } else if (o.merge)
      changed.set(o.path, mergeInto(before ?? {}, o.data, now));
    else changed.set(o.path, mergeInto({}, o.data, now));
  }
  return changed;
}
