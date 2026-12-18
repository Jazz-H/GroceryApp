import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { AppUser as User } from "./shared/models/types";
import {
  useActiveTrips,
  useActivity,
  useAliases,
  useCatalog,
  useItems,
  useOnline,
  useReceiptsState,
} from "./shared/hooks/hooks";
import { claimRecap } from "./features/household/services/household";
import {
  monthKey,
  monthLabel,
  monthRecap,
  shiftMonth,
  shiftWeek,
  summarizeMonth,
  weekKey,
  weekLabel,
  weekRecap,
  weekStart,
} from "./features/spend/models/receipts";
import { endTrip, joinTrip } from "./features/trips/services/trips";
import { useVoiceOpenSync } from "./features/list/services/voice";
import { storeDef } from "./shared/models/stores";
import { NavContext, type Tab } from "./shared/hooks/nav";
import {
  notify,
  refreshSubscription,
} from "./features/notifications/services/push";
import type { Household, StoreId, Trip } from "./shared/models/types";
import { ListScreen } from "./features/list/components/ListScreen";
import { TripBanners } from "./features/trips/components/TripBanner";
import { BudgetBar } from "./features/spend/components/BudgetBar";
import { AppChrome } from "./AppChrome";

// The list opens first; every other screen loads the first time it's opened, so the first
// download is only what the list needs.
const Feed = lazy(() =>
  import("./features/activity/components/Feed").then((m) => ({
    default: m.Feed,
  })),
);
const ReceiptFlow = lazy(() =>
  import("./features/spend/components/ReceiptFlow").then((m) => ({
    default: m.ReceiptFlow,
  })),
);
const Settings = lazy(() =>
  import("./features/household/components/Settings").then((m) => ({
    default: m.Settings,
  })),
);
const Spend = lazy(() =>
  import("./features/spend/components/Spend").then((m) => ({
    default: m.Spend,
  })),
);
const Meals = lazy(() =>
  import("./features/meals/components/Meals").then((m) => ({
    default: m.Meals,
  })),
);

/** The tab bar. Us and Settings open from the avatars at the top of each screen. */
const TABS: { id: Tab; label: string }[] = [
  { id: "list", label: "List" },
  { id: "meals", label: "Meals" },
  { id: "spend", label: "Spend" },
];

function tabFromHash(): Tab {
  const h = location.hash.replace("#", "");
  if (h.startsWith("import=")) return "settings";
  if (h.startsWith("receipts=") || h.startsWith("recap-")) return "spend";
  return h === "us" || h === "settings" || h === "spend" || h === "meals"
    ? h
    : "list";
}

export function Shell({
  user,
  household,
}: {
  user: User;
  household: Household;
}) {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const loadedItems = useItems(household.id);
  const items = loadedItems ?? [];
  // Lets "Hey Siri, Stocked" know what's already on the list.
  useVoiceOpenSync(household.id, loadedItems);
  const activity = useActivity(household.id);
  const catalog = useCatalog(household.id);
  const aliases = useAliases(household.id);
  const trips = useActiveTrips(household.id);
  // After you end a trip, offer to add its receipt right away.
  const [receiptFor, setReceiptFor] = useState<StoreId | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  async function finishTrip(trip: Trip) {
    await endTrip(household.id, user.uid, trip);
    setReceiptFor(trip.store);
    // Items checked off at this store since the trip started.
    const checked = items.filter(
      (i) =>
        i.status === "checked" &&
        i.list === "grocery" &&
        i.stores.includes(trip.store) &&
        i.updatedAt >= trip.startedAt,
    ).length;
    void notify(household.id, "trip_end", { store: trip.store, checked });
  }

  async function join(trip: Trip) {
    await joinTrip(household.id, user.uid, trip);
    void notify(household.id, "trip_join", { store: trip.store });
  }
  const online = useOnline();
  const receipts = useReceiptsState(household.id);
  const thisMonth = useMemo(
    () => (receipts ? summarizeMonth(receipts, monthKey(Date.now())) : null),
    [receipts],
  );

  // First open in a new month: send last month's recap to everyone, once per household.
  useEffect(() => {
    if (!receipts) return;
    const last = shiftMonth(monthKey(Date.now()), -1);
    if (household.recapSentFor === last) return;
    const recap = monthRecap(receipts, last);
    if (recap.cents <= 0) return;
    void claimRecap(household.id, last)
      .then((mine) => {
        if (!mine) return;
        return notify(household.id, "recap", {
          month: monthLabel(last).split(" ")[0],
          cents: recap.cents,
          receipts: recap.receipts,
          topStore: recap.topStore ?? undefined,
          topCents: recap.topCents,
          budgetCents: household.budgetCents ?? undefined,
        });
      })
      .catch(() => undefined);
  }, [receipts, household.id, household.recapSentFor, household.budgetCents]);

  // First open in a new week: send last week's recap to everyone, once per household.
  useEffect(() => {
    if (!receipts) return;
    const start = shiftWeek(weekStart(Date.now()), -1);
    const key = weekKey(start);
    if (household.weekRecapSentFor === key) return;
    const recap = weekRecap(receipts, start);
    if (recap.cents <= 0) return;
    // Budget so far in the month the week ended in.
    const month = monthKey(shiftWeek(start, 1) - 1);
    void claimRecap(household.id, key, "weekRecapSentFor")
      .then((mine) => {
        if (!mine) return;
        return notify(household.id, "week_recap", {
          week: weekLabel(start),
          cents: recap.cents,
          receipts: recap.receipts,
          topStore: recap.topStore ?? undefined,
          topCents: recap.topCents,
          prevCents: recap.prevCents,
          month: monthLabel(month).split(" ")[0],
          monthCents: summarizeMonth(receipts, month).cents,
          budgetCents: household.budgetCents ?? undefined,
        });
      })
      .catch(() => undefined);
  }, [
    receipts,
    household.id,
    household.weekRecapSentFor,
    household.budgetCents,
  ]);

  useEffect(() => {
    void refreshSubscription(household.id, user.uid).catch(() => undefined);
    // The service worker renews a subscription the browser rotated; save the new one.
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === "push-resubscribed")
        void refreshSubscription(household.id, user.uid).catch(() => undefined);
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () =>
      navigator.serviceWorker?.removeEventListener("message", onMessage);
  }, [household.id, user.uid]);

  // iOS can leave the page shifted up after the keyboard closes. Put it back.
  useEffect(() => {
    const onBlur = (e: FocusEvent) => {
      if (!(
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement
      ))
        return;
      window.setTimeout(() => {
        const active = document.activeElement;
        if (!(
          active instanceof HTMLInputElement ||
          active instanceof HTMLSelectElement
        ))
          window.scrollTo(0, 0);
      }, 100);
    };
    document.addEventListener("focusout", onBlur);
    return () => document.removeEventListener("focusout", onBlur);
  }, []);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  function go(t: Tab) {
    setTab(t);
    history.replaceState(null, "", t === "list" ? location.pathname : `#${t}`);
  }

  const banners = (
    <TripBanners
      trips={trips}
      household={household}
      uid={user.uid}
      onEnd={(trip) => void finishTrip(trip)}
      onJoin={(trip) => void join(trip)}
    />
  );

  return (
    <NavContext.Provider value={go}>
      <div className="shell">
        <AppChrome />
        {!online && (
          <div className="offline">
            Offline. Changes are saved and will sync when you’re back online.
          </div>
        )}
        {tab !== "list" && banners}
        {/* Keyed by tab so each tab starts at the top instead of inheriting another tab's scroll. */}
        <div
          className={`screen${tab === "list" ? " screen-fixed" : ""}`}
          key={tab}
        >
          {tab === "list" && (
            <ListScreen
              user={user}
              household={household}
              items={items}
              loading={loadedItems === null}
              trips={trips}
              catalog={catalog}
              activity={activity}
              tripBanners={banners}
              budgetBar={(listCents) =>
                thisMonth && (
                  <BudgetBar
                    summary={thisMonth}
                    household={household}
                    listCents={listCents}
                    onOpen={() => go("spend")}
                  />
                )
              }
            />
          )}
          <Suspense fallback={<p className="screen-loading">Loading…</p>}>
            {tab === "spend" && (
              <Spend
                household={household}
                uid={user.uid}
                items={items}
                catalog={catalog}
              />
            )}
            {tab === "meals" && (
              <Meals
                household={household}
                uid={user.uid}
                items={items}
                catalog={catalog}
              />
            )}
            {tab === "us" && <Feed household={household} events={activity} />}
            {tab === "settings" && (
              <Settings user={user} household={household} items={items} />
            )}
          </Suspense>
        </div>
        {receiptFor && (
          <Suspense fallback={null}>
            <ReceiptFlow
              household={household}
              uid={user.uid}
              items={items}
              aliases={aliases}
              initialStore={receiptFor}
              intro={`Trip to ${storeDef(receiptFor).name} finished. Add the receipt now to record what you paid, or close this to skip.`}
              onClose={() => setReceiptFor(null)}
              onSaved={(message) => {
                setToast(message);
                window.setTimeout(() => setToast(null), 4000);
              }}
            />
          </Suspense>
        )}
        {toast && (
          <div className="toast shell-toast" role="status">
            {toast}
          </div>
        )}
        <nav className="tabbar" aria-label="Main">
          {TABS.map((t) => (
            <TabButton
              key={t.id}
              t={t}
              current={tab === t.id}
              onClick={() => go(t.id)}
            />
          ))}
        </nav>
      </div>
    </NavContext.Provider>
  );
}

function TabButton({
  t,
  current,
  onClick,
}: {
  t: { id: Tab; label: string };
  current: boolean;
  onClick: () => void;
}) {
  return (
    <button aria-current={current ? "page" : undefined} onClick={onClick}>
      <TabIcon id={t.id} />
      {t.label}
    </button>
  );
}

function TabIcon({ id }: { id: Tab }) {
  const common = {
    width: 22,
    height: 22,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (id === "list")
    return (
      <svg {...common}>
        <rect x="4" y="3" width="16" height="18" rx="2.5" />
        <path d="M8 8h8M8 12h8M8 16h5" />
      </svg>
    );
  if (id === "meals")
    return (
      <svg {...common}>
        <path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10" />
        <path d="M17 21V3c-2 0-3.5 2.5-3.5 6.5S15 14 17 14" />
      </svg>
    );
  return (
    <svg {...common}>
      <path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </svg>
  );
}
