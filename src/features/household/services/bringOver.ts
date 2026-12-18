// The one-time move from Firebase (docs/adr/0001-cloudflare-stack.md). Signs in to the old Firebase project with
// Google, reads every document of the household (Firestore can't list subcollections from a web app, so they're
// named here), and loads them into Stocked's new database with their paths unchanged. Firebase's sign-in and
// database code load only for this, and the move refuses a database that already has data.
import { app } from "../../../shared/services/firebase";
import type { DocData, Json } from "../../../shared/services/db/model";

/** Every collection under a household, from the old firestore.rules. */
export const SUBCOLLECTIONS = [
  "items",
  "activity",
  "pushSubs",
  "trips",
  "receipts",
  "catalog",
  "settlements",
  "voiceKeys",
  "voiceOpen",
  "recipes",
  "meals",
  "barcodes",
  "aliases",
] as const;

export class BringOverError extends Error {}

/** Firestore values → Stocked's JSON: Timestamps become {"__ts": ms}; references and bytes don't occur. */
export function toJson(v: unknown): Json {
  if (v === null || v === undefined) return null;
  if (
    typeof v === "object" &&
    v &&
    "toMillis" in v &&
    typeof (v as { toMillis: unknown }).toMillis === "function"
  )
    return { __ts: (v as { toMillis(): number }).toMillis() };
  if (Array.isArray(v)) return v.map(toJson);
  if (typeof v === "object") {
    const out: DocData = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>))
      if (x !== undefined) out[k] = toJson(x);
    return out;
  }
  if (typeof v === "number" && !Number.isFinite(v)) return null;
  return v as Json;
}

export type Progress = (text: string) => void;

export async function bringOverFromFirebase(
  expect: { uid: string; householdId: string },
  progress: Progress,
): Promise<{ count: number }> {
  const [{ getAuth, GoogleAuthProvider, signInWithPopup }, fs] =
    await Promise.all([import("firebase/auth"), import("firebase/firestore")]);
  progress("Signing in to the old Stocked with Google…");
  const auth = getAuth(app);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const { user } = await signInWithPopup(auth, provider);
  if (user.uid !== expect.uid)
    throw new BringOverError(
      `That Google account is ${user.uid} on Firebase, but this sign-in is set up as ${expect.uid}. ` +
        "Fix PEOPLE in the Worker's settings, or sign in to Google with the same email.",
    );
  const db = fs.getFirestore(app);
  const me = await fs.getDoc(fs.doc(db, "users", user.uid));
  const hid = String(me.data()?.householdId ?? "");
  if (hid !== expect.householdId)
    throw new BringOverError(
      hid
        ? `Your Firebase household is ${hid}, but the Worker's HOUSEHOLD is ${expect.householdId}. Set HOUSEHOLD to ${hid} and try again.`
        : "Your Firebase account isn't in a household, so there's nothing to bring over.",
    );

  const docs: { path: string; data: DocData }[] = [];
  const hh = await fs.getDoc(fs.doc(db, "households", hid));
  if (!hh.exists()) throw new BringOverError("The Firebase household is gone.");
  docs.push({ path: `households/${hid}`, data: toJson(hh.data()) as DocData });
  docs.push({ path: `users/${user.uid}`, data: toJson(me.data()) as DocData });
  for (const name of SUBCOLLECTIONS) {
    progress(`Reading ${name}…`);
    const snap = await fs
      .getDocs(fs.collection(db, "households", hid, name))
      .catch(() => null);
    for (const d of snap?.docs ?? [])
      docs.push({
        path: `households/${hid}/${name}/${d.id}`,
        data: toJson(d.data()) as DocData,
      });
  }
  // The other member's profile only says which household they're in; Stocked writes it when they first open.

  progress(`Saving ${docs.length} things to the new Stocked…`);
  const res = await fetch("/api/load", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ docs }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    count?: number;
    error?: string;
  };
  await auth.signOut().catch(() => undefined);
  if (!res.ok)
    throw new BringOverError(
      body.error ?? `The server answered ${res.status}.`,
    );
  return { count: body.count ?? docs.length };
}
