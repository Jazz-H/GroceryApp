import {
  arrayUnion,
  doc,
  runTransaction,
  updateDoc,
  writeBatch,
} from "../../../shared/services/db";
import type { AppUser as User } from "../../../shared/models/types";
import { db } from "../../../shared/services/firebase";
import {
  DEFAULT_ZONE_ORDER,
  MEMBER_COLORS,
} from "../../../shared/models/stores";
import { newListId } from "../../../shared/models/lists";
import type {
  Household,
  ListDef,
  ListId,
  Member,
  StoreId,
  UserProfile,
} from "../../../shared/models/types";

function memberFor(user: User, color: string): Member {
  const name = (user.displayName ?? user.email ?? "Me").split(" ")[0];
  return { name, color, ...(user.photoURL ? { photoURL: user.photoURL } : {}) };
}

/** Starts a fresh household on this server (when nothing is brought over from Firebase). */
export async function createHousehold(
  user: User,
  hid: string,
  name: string,
  zip: string,
): Promise<string> {
  const batch = writeBatch(db);
  batch.set(doc(db, "households", hid), {
    name: name.trim() || "Home",
    memberIds: [user.uid],
    members: { [user.uid]: memberFor(user, MEMBER_COLORS[0].hex) },
    inviteCode: "",
    zip: zip.trim(),
    zoneOrder: DEFAULT_ZONE_ORDER,
  });
  const profile: UserProfile = { householdId: hid };
  batch.set(doc(db, "users", user.uid), profile, { merge: true });
  await batch.commit();
  return hid;
}

/**
 * Adds the signed-in person to the household the first time they open Stocked. Cloudflare Access already
 * decided they belong (only the two of you are on its list), so there's no invite code any more.
 */
export async function ensureMember(household: Household, user: User) {
  if (household.memberIds.includes(user.uid)) return;
  const used = new Set(Object.values(household.members).map((m) => m.color));
  const color = MEMBER_COLORS.find((c) => !used.has(c.hex)) ?? MEMBER_COLORS[1];
  const batch = writeBatch(db);
  batch.update(doc(db, "households", household.id), {
    memberIds: arrayUnion(user.uid),
    [`members.${user.uid}`]:
      household.members[user.uid] ?? memberFor(user, color.hex),
  });
  batch.set(
    doc(db, "users", user.uid),
    { householdId: household.id },
    { merge: true },
  );
  await batch.commit();
}

export async function updateMember(
  household: Household,
  uid: string,
  patch: Partial<Member>,
) {
  const current = household.members[uid] ?? {
    name: "Me",
    color: MEMBER_COLORS[0].hex,
  };
  await updateDoc(doc(db, "households", household.id), {
    [`members.${uid}`]: { ...current, ...patch },
  });
}

export async function updateZoneOrder(
  household: Household,
  store: StoreId,
  order: string[],
) {
  await updateDoc(doc(db, "households", household.id), {
    [`zoneOrder.${store}`]: order,
  });
}

/** Adds a list after the others; returns its id. The name should already be cleaned. */
export async function addList(
  household: Household,
  name: string,
): Promise<ListId> {
  const id = newListId();
  const lists: ListDef[] = [...(household.lists ?? []), { id, name }];
  await updateDoc(doc(db, "households", household.id), { lists });
  return id;
}

export async function renameList(
  household: Household,
  id: ListId,
  name: string,
) {
  const lists = (household.lists ?? []).map((l) =>
    l.id === id ? { ...l, name } : l,
  );
  await updateDoc(doc(db, "households", household.id), { lists });
}

/** Removes a list from the tabs. Its items should be removed first (see deleteItems). */
export async function removeList(household: Household, id: ListId) {
  const lists = (household.lists ?? []).filter((l) => l.id !== id);
  await updateDoc(doc(db, "households", household.id), { lists });
}

export async function renameHousehold(household: Household, name: string) {
  await updateDoc(doc(db, "households", household.id), {
    name: name.trim().slice(0, 60) || "Home",
  });
}

/**
 * Claims sending last month's (or last week's) recap. Whoever opens the app first in the new
 * period wins; it returns false for everyone after, so the recap goes out once.
 */
export async function claimRecap(
  hid: string,
  period: string,
  field: "recapSentFor" | "weekRecapSentFor" = "recapSentFor",
): Promise<boolean> {
  const ref = doc(db, "households", hid);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists() || snap.data()[field] === period) return false;
    tx.update(ref, { [field]: period });
    return true;
  });
}
