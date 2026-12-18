import { useState, type FormEvent } from "react";
import type { AppUser as User } from "../../../shared/models/types";
import { signOut } from "../../../shared/services/auth";
import { aiConfigured } from "../../../shared/services/firebase";
import { createHousehold } from "../services/household";
import { BringOverError, bringOverFromFirebase } from "../services/bringOver";

/**
 * Shown when this Stocked server has no household yet: bring everything over from the old Firebase Stocked
 * (the usual case, once), or start fresh. The other person never sees this: once there's a household, Cloudflare
 * Access's list is the invite and they're added the first time they open the app.
 */
export function Onboarding({ user, hid }: { user: User; hid: string }) {
  const [mode, setMode] = useState<"move" | "create">(
    aiConfigured ? "move" : "create",
  );
  const [name, setName] = useState("Our place");
  const [zip, setZip] = useState("28262");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "create") await createHousehold(user, hid, name, zip);
      else {
        const { count } = await bringOverFromFirebase(
          { uid: user.uid, householdId: hid },
          setStatus,
        );
        setStatus(`Brought over ${count} things. Opening your list…`);
        // A full reload picks it all up with a fresh sync.
        setTimeout(() => location.reload(), 800);
        return;
      }
    } catch (err) {
      setError(
        err instanceof BringOverError
          ? err.message
          : `Something went wrong: ${(err as Error).message}`,
      );
      setStatus(null);
      setBusy(false);
    }
  }

  const first = (user.displayName ?? "").split(" ")[0] || "there";
  return (
    <main className="center-page">
      <h1 className="wordmark">Hi {first}</h1>
      <p className="muted">
        Stocked moved to its new home. Bring your list over from the old app
        once, or start fresh.
      </p>
      <div className="segmented" role="tablist">
        <button
          role="tab"
          aria-selected={mode === "move"}
          onClick={() => setMode("move")}
          disabled={!aiConfigured}
        >
          Bring over
        </button>
        <button
          role="tab"
          aria-selected={mode === "create"}
          onClick={() => setMode("create")}
        >
          Start fresh
        </button>
      </div>
      <form className="card form" onSubmit={submit}>
        {mode === "create" ? (
          <>
            <label htmlFor="hh-name">
              Household name
              <input
                id="hh-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                required
              />
            </label>
            <label htmlFor="hh-zip">
              Zip code (for finding your stores later)
              <input
                id="hh-zip"
                value={zip}
                onChange={(e) => setZip(e.target.value)}
                inputMode="numeric"
                maxLength={5}
              />
            </label>
            <button className="btn primary" disabled={busy}>
              {busy ? "Creating…" : "Create household"}
            </button>
          </>
        ) : (
          <>
            <p>
              Signs in to the old Stocked with Google, copies your list,
              receipts, meals and settings here, then signs out of it. Do this
              once, from a computer or a phone browser (not the installed app).
            </p>
            <button className="btn primary" disabled={busy}>
              {busy ? "Bringing it over…" : "Bring over from the old Stocked"}
            </button>
            {status && (
              <p className="hint" role="status">
                {status}
              </p>
            )}
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
      <button className="btn link" onClick={() => signOut()}>
        Not {user.email}? Sign out
      </button>
    </main>
  );
}
