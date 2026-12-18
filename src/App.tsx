import { useEffect } from "react";
import type { AppUser as User } from "./shared/models/types";
import {
  HouseholdMissing,
  householdId,
  useAuthUser,
  useHousehold,
} from "./shared/hooks/hooks";
import { ensureMember } from "./features/household/services/household";
import { Onboarding } from "./features/household/components/Onboarding";
import { Shell } from "./Shell";
import { SignIn } from "./features/household/components/SignIn";

export function App() {
  const user = useAuthUser();
  if (user.status === "loading") return <Splash />;
  if (user.status === "error") return <SignIn error={user.error.message} />;
  if (!user.value)
    return (
      <SignIn error="Stocked doesn’t know this sign-in. Sign in with the email on Stocked’s list." />
    );
  return <LoadedHousehold user={user.value} hid={householdId()} />;
}

function LoadedHousehold({ user, hid }: { user: User; hid: string }) {
  const household = useHousehold(hid);
  const ready = household.status === "ready" ? household.value : null;
  // The second person is let in by Cloudflare Access; the first time they open Stocked they're added.
  useEffect(() => {
    if (ready && !ready.memberIds.includes(user.uid))
      void ensureMember(ready, user).catch(() => undefined);
  }, [ready, user]);

  if (household.status === "loading") return <Splash />;
  if (household.status === "error")
    return household.error instanceof HouseholdMissing ? (
      <Onboarding user={user} hid={hid} />
    ) : (
      <Splash message={household.error.message} />
    );
  return <Shell user={user} household={household.value} />;
}

function Splash({ message }: { message?: string }) {
  return (
    <main className="splash">
      <h1 className="wordmark">Stocked</h1>
      <p className="muted">{message ?? "Loading…"}</p>
    </main>
  );
}
