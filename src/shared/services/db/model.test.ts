import { describe, expect, it } from "vitest";
import {
  applyOps,
  decode,
  encode,
  isDocPath,
  Timestamp,
  type DocData,
} from "./model";

const run = (
  before: Record<string, DocData | null>,
  ops: Parameters<typeof applyOps>[1],
  now = 1000,
) => Object.fromEntries(applyOps(new Map(Object.entries(before)), ops, now));

describe("document model", () => {
  it("SetWithoutMerge_ReplacesTheDocument", () => {
    expect(
      run({ "c/a": { x: 1, y: 2 } }, [
        { op: "set", path: "c/a", data: { x: 3 } },
      ]),
    ).toEqual({ "c/a": { x: 3 } });
  });

  it("SetWithMerge_MergesNestedMapsFieldByField", () => {
    const out = run({ "c/a": { m: { a: 1, b: 2 }, k: 1 } }, [
      { op: "set", path: "c/a", data: { m: { b: 3 } }, merge: true },
    ]);
    expect(out["c/a"]).toEqual({ m: { a: 1, b: 3 }, k: 1 });
  });

  it("Update_SetsDottedFieldPathsAndNeedsTheDoc", () => {
    expect(
      run({ "c/a": { members: { u1: { name: "J" } } } }, [
        {
          op: "update",
          path: "c/a",
          data: { "members.u1.name": "Jazz", "members.u2.name": "Mads" },
        },
      ])["c/a"],
    ).toEqual({ members: { u1: { name: "Jazz" }, u2: { name: "Mads" } } });
    expect(() =>
      run({}, [{ op: "update", path: "c/a", data: { x: 1 } }]),
    ).toThrow(/No document/);
  });

  it("WriteTimeValues_ResolveAgainstWhatWasThere", () => {
    const out = run(
      { "c/a": { n: 2, tags: ["a"], gone: 1 } },
      [
        {
          op: "update",
          path: "c/a",
          data: {
            n: { __op: "inc", by: 3 },
            tags: { __op: "union", values: ["a", "b"] },
            gone: { __op: "del" },
            at: { __op: "now" },
          },
        },
      ],
      5000,
    );
    expect(out["c/a"]).toEqual({ n: 5, tags: ["a", "b"], at: { __ts: 5000 } });
  });

  it("IncrementOnANewDoc_StartsFromZero", () => {
    expect(
      run({}, [
        {
          op: "set",
          path: "c/a",
          data: { count: { __op: "inc", by: 0 } },
          merge: true,
        },
      ])["c/a"],
    ).toEqual({
      count: 0,
    });
  });

  it("OpsInOneWrite_SeeEachOther", () => {
    const out = run({}, [
      { op: "set", path: "c/a", data: { x: 1 } },
      { op: "update", path: "c/a", data: { y: 2 } },
      { op: "delete", path: "c/b" },
    ]);
    expect(out).toEqual({ "c/a": { x: 1, y: 2 }, "c/b": null });
  });

  it("Timestamps_RoundTrip", () => {
    const t = Timestamp.fromMillis(1_765_000_000_123);
    const back = decode(
      encode({ at: t, list: [t], skip: undefined }) as DocData,
    ) as { at: Timestamp };
    expect(back.at.toMillis()).toBe(1_765_000_000_123);
    expect(Object.keys(back)).toEqual(["at", "list"]);
  });

  it("Paths_AreCheckedForShape", () => {
    expect(isDocPath("households/h1/items/x")).toBe(true);
    expect(isDocPath("households/h1/items")).toBe(false);
    expect(isDocPath("a/b c")).toBe(false);
  });
});
