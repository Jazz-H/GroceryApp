import { describe, expect, it } from "vitest";
import { allowedPath, memoryStore, Writer } from "./store";

describe("writer", () => {
  it("OnlyTheHouseholdAndYourOwnProfile_CanBeWritten", () => {
    expect(allowedPath("households/h1", "h1", "u1")).toBe(true);
    expect(allowedPath("households/h1/items/x", "h1", "u1")).toBe(true);
    expect(allowedPath("users/u1", "h1", "u1")).toBe(true);
    expect(allowedPath("users/u2", "h1", "u1")).toBe(false);
    expect(allowedPath("households/h2/items/x", "h1", "u1")).toBe(false);
    expect(allowedPath("invites/abc", "h1", "u1")).toBe(false);
  });

  it("TwoPhonesCheckingDifferentFields_BothLand", async () => {
    const store = memoryStore();
    const w = new Writer(store, "h1");
    await w.apply(
      {
        ops: [
          { op: "set", path: "households/h1/items/a", data: { name: "Milk" } },
        ],
      },
      "u1",
      1,
    );
    await w.apply(
      {
        ops: [
          {
            op: "update",
            path: "households/h1/items/a",
            data: { status: "checked" },
          },
        ],
      },
      "u1",
      2,
    );
    await w.apply(
      {
        ops: [
          { op: "update", path: "households/h1/items/a", data: { note: "2%" } },
        ],
      },
      "u2",
      3,
    );
    expect(store.rows.get("households/h1/items/a")).toMatchObject({
      data: { name: "Milk", status: "checked", note: "2%" },
      rev: 3,
    });
  });

  it("AResentWrite_IsAppliedOnce", async () => {
    const store = memoryStore();
    const w = new Writer(store, "h1");
    const write = {
      id: "w1",
      ops: [
        {
          op: "set",
          path: "households/h1/c/a",
          data: { n: { __op: "inc", by: 1 } },
          merge: true,
        },
      ],
    };
    await w.apply(write, "u1", 1);
    const again = await w.apply(write, "u1", 2);
    expect(again.rows).toEqual([]);
    expect(store.rows.get("households/h1/c/a")?.data).toEqual({ n: 1 });
  });

  it("ATransactionThatReadStaleData_IsRefused", async () => {
    const store = memoryStore();
    const w = new Writer(store, "h1");
    await w.apply(
      { ops: [{ op: "set", path: "households/h1", data: { recap: "" } }] },
      "u1",
      1,
    );
    const read = [{ path: "households/h1", rev: 1 }];
    await w.apply(
      {
        ops: [
          { op: "update", path: "households/h1", data: { recap: "2026-11" } },
        ],
        reads: read,
      },
      "u1",
      2,
    );
    await expect(
      w.apply(
        {
          ops: [
            { op: "update", path: "households/h1", data: { recap: "2026-11" } },
          ],
          reads: read,
        },
        "u2",
        3,
      ),
    ).rejects.toMatchObject({ code: "aborted" });
  });

  it("BringingOverFromFirebase_OnlyIntoAnEmptyDatabase", async () => {
    const store = memoryStore();
    const w = new Writer(store, "h1");
    const out = await w.load(
      [
        { path: "households/h1", data: { name: "Home" } },
        { path: "users/u2", data: { householdId: "h1" } },
      ],
      "u1",
      1,
    );
    expect(out).toEqual({ rev: 2, count: 2 });
    await expect(
      w.load([{ path: "households/h1/items/a", data: {} }], "u1", 2),
    ).rejects.toMatchObject({
      code: "aborted",
    });
  });
});
