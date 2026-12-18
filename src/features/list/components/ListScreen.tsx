import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { AppUser as User } from "../../../shared/models/types";
import {
  addItems,
  deleteItems,
  moveItem,
  pickUpOrder,
  placeOrder,
  setChecked,
} from "../services/items";
import { saveRecipe } from "../../meals/services/meals";
import { startTrip } from "../../trips/services/trips";
import { aisleLabel, buildBoard, itemsInView } from "../models/aisles";
import { cardLook, groupIntoCards, partnerAddsToday } from "../models/cards";
import { estimate, formatCents, lineCents } from "../../../shared/models/money";
import { DEFAULT_STORE, STORES, storeDef } from "../../../shared/models/stores";
import { parseQuickAdd, type QuickAdd } from "../../../shared/models/text";
import { suggestUsuals, type Usual } from "../models/usuals";
import { BarcodeIcon, RecipeIcon } from "../../../shared/components/icons";
import { QuickList } from "./QuickList";
import { notify } from "../../notifications/services/push";
import type {
  ActivityEvent,
  CatalogEntry,
  Household,
  Item,
  ListId,
  StoreId,
  Trip,
  TripMode,
} from "../../../shared/models/types";
import { ItemSheet } from "./ItemSheet";
import { ListTabs } from "./ListTabs";
import { listName } from "../../../shared/models/lists";
import { HouseholdMenu } from "../../../shared/components/HouseholdMenu";
import { BrandMark } from "../../../shared/components/ScreenHead";
import { markerStyle, Sheet, SortIcon } from "../../../shared/components/ui";

type StoreFilter = StoreId | "all";

// Loaded the first time they're opened: the scanner brings a barcode reader and the recipe
// sheet brings the recipe reader, neither of which the list needs to open.
const BarcodeScanner = lazy(() =>
  import("./BarcodeScanner").then((m) => ({ default: m.BarcodeScanner })),
);
const RecipeSheet = lazy(() =>
  import("../../meals/components/RecipeSheet").then((m) => ({
    default: m.RecipeSheet,
  })),
);

function readPref<T extends string>(
  key: string,
  fallback: T,
  allowed: readonly T[],
): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}
function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode: fine to forget */
  }
}

const FILTERS: readonly StoreFilter[] = ["all", ...STORES.map((s) => s.id)];

/** How long a removal waits for Undo before it really happens. */
const UNDO_MS = 6000;

/** Target's own search for an item, which opens the Target app on phones that have it. */
function targetSearchUrl(name: string): string {
  return "https://www.target.com/s?searchTerm=" + encodeURIComponent(name);
}

function readCart(): Set<string> {
  try {
    return new Set(
      JSON.parse(localStorage.getItem("fb.cart") ?? "[]") as string[],
    );
  } catch {
    return new Set();
  }
}
function writeCart(ids: Set<string>) {
  writePref("fb.cart", JSON.stringify([...ids]));
}

export function ListScreen({
  user,
  household,
  items,
  loading = false,
  trips,
  catalog = [],
  activity = [],
  tripBanners,
  budgetBar,
}: {
  user: User;
  household: Household;
  items: Item[];
  loading?: boolean;
  trips: Trip[];
  catalog?: CatalogEntry[];
  activity?: ActivityEvent[];
  /** Trips in progress, shown under the add box. */
  tripBanners?: ReactNode;
  /** This month's spend, under the list; given the estimated total of what's open in view. */
  budgetBar?: (listCents?: number) => ReactNode;
}) {
  const [list, setList] = useState<ListId>("grocery");
  // If the list being shown is deleted (here or on the other phone), go back to Grocery.
  const listGone =
    list !== "grocery" &&
    list !== "nice" &&
    !household.lists?.some((l) => l.id === list);
  if (listGone) setList("grocery");
  // The quick list adds to Grocery, so it keeps `list` on 'grocery' while it's showing.
  const [quick, setQuick] = useState(false);
  const [store, setStoreState] = useState<StoreFilter>(() =>
    readPref("fb.store", "all", FILTERS),
  );
  const [sortByAisle, setSortState] = useState(
    () => readPref("fb.sort", "off", ["on", "off"] as const) === "on",
  );
  const [editing, setEditing] = useState<Item | null>(null);
  const [tripSheet, setTripSheet] = useState(false);
  const [adding, setAdding] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [recipeOpen, setRecipeOpen] = useState(false);
  const keyboardProxy = useRef<HTMLInputElement>(null);

  /** A tap on a blank line, the empty message or a group heading opens the add pop-up.
   *  Taps on items (and their buttons) keep doing what they do. */
  function onBoardTap(e: MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    const blank =
      target === e.currentTarget ||
      target.classList.contains("empty") ||
      target.classList.contains("grp") ||
      target.classList.contains("clear-row");
    if (!blank || loading) return;
    keyboardProxy.current?.focus();
    setAdding(true);
  }

  // Store picked inside the trip sheet when it was opened from the All view.
  const [tripStore, setTripStore] = useState<StoreId | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // A notification about a trip opens that store's list (#list/target).
  useEffect(() => {
    const apply = () => {
      const m = /^#list\/(\w+)$/.exec(location.hash);
      const s = m?.[1] as StoreFilter | undefined;
      if (!s || !FILTERS.includes(s)) return;
      setStoreState(s);
      writePref("fb.store", s);
      setList("grocery");
      setQuick(false);
      history.replaceState(null, "", location.pathname);
    };
    apply();
    window.addEventListener("hashchange", apply);
    return () => window.removeEventListener("hashchange", apply);
  }, []);

  const setStore = (s: StoreFilter) => {
    setStoreState(s);
    writePref("fb.store", s);
  };
  const setSort = (on: boolean) => {
    setSortState(on);
    writePref("fb.sort", on ? "on" : "off");
  };

  // ---- Removals wait UNDO_MS for Undo, hidden from the board meanwhile ----
  const [pending, setPending] = useState<{
    items: Item[];
    label: string;
  } | null>(null);
  const pendingRef = useRef(pending);
  const pendingTimer = useRef(0);
  const commitPending = useCallback(() => {
    const p = pendingRef.current;
    if (!p) return;
    window.clearTimeout(pendingTimer.current);
    pendingRef.current = null;
    setPending(null);
    void deleteItems(household.id, user.uid, p.items);
    // Everything else it touches is a ref or a stable setter, so this is
    // stable across renders — which is what lets the listener effect below
    // depend on it instead of suppressing the rule.
  }, [household.id, user.uid]);
  function removeWithUndo(toRemove: Item[]) {
    if (!toRemove.length) return;
    commitPending();
    const p = {
      items: toRemove,
      label:
        toRemove.length === 1
          ? "Removed " + toRemove[0].name
          : "Removed " + toRemove.length + " items",
    };
    pendingRef.current = p;
    setPending(p);
    pendingTimer.current = window.setTimeout(commitPending, UNDO_MS);
  }
  function undoRemove() {
    window.clearTimeout(pendingTimer.current);
    pendingRef.current = null;
    setPending(null);
  }
  // Don't lose a removal when the app is closed, hidden or left for another tab.
  useEffect(() => {
    const onHide = () =>
      document.visibilityState === "hidden" && commitPending();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", commitPending);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", commitPending);
      commitPending();
    };
    // commitPending, not []. The cleanup commits the pending removal, so an
    // effect that re-ran every render would commit immediately and there
    // would be no undo window at all. useCallback above keeps it stable, so
    // this re-binds only when the household or user changes.
  }, [commitPending]);

  const visibleItems = useMemo(() => {
    const hidden = new Set(pending?.items.map((i) => i.id));
    return hidden.size ? items.filter((i) => !hidden.has(i.id)) : items;
  }, [items, pending]);
  const onList = useMemo(
    () => visibleItems.filter((i) => i.list === list),
    [visibleItems, list],
  );

  // ---- Usuals ----
  const usuals = useMemo(
    () => suggestUsuals(catalog, activity, visibleItems),
    [catalog, activity, visibleItems],
  );

  // ---- Target pickup order ----
  const [pickupMode, setPickupMode] = useState(false);
  const [cart, setCartState] = useState<Set<string>>(readCart);
  const setCart = (next: Set<string>) => {
    setCartState(next);
    writeCart(next);
  };
  const showPickup = store === "target" && list === "grocery";
  const cartItems = onList.filter(
    (i) => cart.has(i.id) && i.status === "open" && i.stores.includes("target"),
  );
  const orderedInView = itemsInView(onList, store).filter(
    (i) => i.status === "ordered",
  );
  async function onOrderPlaced() {
    const n = cartItems.length;
    await placeOrder(household.id, user.uid, cartItems, "target");
    setCart(new Set());
    setPickupMode(false);
    flash(
      "Order placed: " +
        n +
        (n === 1 ? " item" : " items") +
        " moved to “Ordered for pickup”",
    );
  }
  const rows = useMemo(
    () =>
      buildBoard(onList, {
        store,
        sortByAisle,
        zoneOrder: household.zoneOrder,
      }),
    [onList, store, sortByAisle, household.zoneOrder],
  );
  const blocks = useMemo(() => groupIntoCards(rows), [rows]);
  const partnerNews = useMemo(() => {
    const counts = partnerAddsToday(activity, user.uid);
    return [...counts.entries()]
      .map(
        ([id, n]) =>
          `${household.members[id]?.name ?? "Someone"} added ${n} ${n === 1 ? "thing" : "things"} today`,
      )
      .join(" · ");
  }, [activity, user.uid, household.members]);
  const checkedInView = itemsInView(onList, store).filter(
    (i) => i.status === "checked",
  );
  const activeTrip =
    store !== "all"
      ? trips.find((t) => t.store === store)
      : trips.find((t) => t.participants.includes(user.uid));
  const inMyTrip = trips.some((t) => t.participants.includes(user.uid));

  // A trip turns on aisle order. When the trip ends (from the banner, or by the partner), put
  // the sort back the way it was. Only on a real end: not on first load, when trips are still [].
  const wasInTrip = useRef<boolean | null>(null);
  useEffect(() => {
    const before = wasInTrip.current;
    wasInTrip.current = inMyTrip;
    if (before === true && !inMyTrip) {
      const saved = readPref("fb.sortBeforeTrip", "", [
        "on",
        "off",
        "",
      ] as const);
      if (saved) setSort(saved === "on");
      try {
        localStorage.removeItem("fb.sortBeforeTrip");
      } catch {
        /* private mode */
      }
    }
  }, [inMyTrip]);
  const counts = (s: StoreFilter) =>
    itemsInView(onList, s).filter((i) => i.status === "open").length;

  function flash(message: string) {
    setToast(message);
    window.setTimeout(() => setToast((t) => (t === message ? null : t)), 3500);
  }

  async function onAdd(text: string, target: StoreId) {
    await addEntries(parseQuickAdd(text), target);
  }

  /** A usual is added exactly as named (no quantity parsing), at the store it's bought at. */
  async function addUsual(u: Usual) {
    await addEntries([{ name: u.name, qty: 1 }], u.store);
  }

  async function addEntries(entries: QuickAdd[], target: StoreId) {
    if (!entries.length) return;
    const { added, skipped } = await addItems(household.id, user.uid, entries, {
      list,
      store: target,
      existing: visibleItems,
      catalog,
    });
    if (skipped.length)
      flash(
        `${skipped.join(", ")} ${skipped.length === 1 ? "is" : "are"} already on the list`,
      );
    else if (added.length > 1) flash(`Added ${added.length} items`);
    if (added.length && list === "grocery") {
      // The partner's phone merges quick adds into one notification (see public/push-sw.js).
      void notify(household.id, "adds", {
        items: added.slice(0, 20),
        count: added.length,
      });
    }
  }

  async function onStartTrip(mode: TripMode) {
    const target = store === "all" ? tripStore : store;
    if (!target) return;
    setTripSheet(false);
    setTripStore(null);
    // Show that store's list for the trip.
    if (store !== target) setStore(target);
    writePref("fb.sortBeforeTrip", sortByAisle ? "on" : "off");
    setSort(true);
    await startTripAt(target, mode);
  }

  async function startTripAt(store: StoreId, mode: TripMode) {
    await startTrip(household.id, user.uid, store, mode);
    const open = itemsInView(onList, store).filter(
      (i) => i.status === "open",
    ).length;
    void notify(household.id, "trip_start", { store, mode, open });
  }

  return (
    <section className="list-screen">
      <header className="brand-head">
        <BrandMark />
        <span className="brand-word">
          Stocked<span aria-hidden="true">.</span>
        </span>
        {list === "grocery" && !activeTrip && (
          <button className="btn shop" onClick={() => setTripSheet(true)}>
            Shop
          </button>
        )}
        <HouseholdMenu household={household} />
      </header>

      <InlineAdd
        placeholder={
          list === "grocery" ? "What do we need?" : "Add something nice"
        }
        label={`Add to ${listName(list, { lists: household.lists })}`}
        onAdd={(text) => onAdd(text, store === "all" ? DEFAULT_STORE : store)}
        onMore={() => setAdding(true)}
      />
      {list === "grocery" && !quick && (
        <UsualsRow usuals={usuals} onPick={addUsual} />
      )}
      {partnerNews && <p className="partner-news">{partnerNews}</p>}
      {tripBanners}

      <ListTabs
        household={household}
        uid={user.uid}
        items={items}
        list={list}
        quick={quick}
        onPick={(next, isQuick) => {
          setQuick(isQuick);
          setList(next);
        }}
      />

      <div className="store-pills">
        <div className="pill-stores" role="group" aria-label="Store">
          {FILTERS.map((s) => (
            <button
              key={s}
              className="spill"
              aria-pressed={store === s}
              onClick={() => setStore(s)}
            >
              {s === "all" ? "All" : storeDef(s).name}
              <span className="n">{counts(s)}</span>
            </button>
          ))}
        </div>
        <button
          className="sort-btn"
          aria-pressed={sortByAisle}
          aria-label={
            sortByAisle
              ? "Sorted by aisle. Sort by when added"
              : "Sort by aisle"
          }
          title={sortByAisle ? "Aisle order" : "Order added"}
          onClick={() => setSort(!sortByAisle)}
        >
          <SortIcon />
        </button>
      </div>

      {/* iOS only raises the keyboard for a field focused during the tap itself, so the tap
          focuses this hidden field and the add pop-up's field takes over from it. */}
      <input
        ref={keyboardProxy}
        className="keyboard-proxy"
        aria-hidden="true"
        tabIndex={-1}
      />

      {quick ? (
        <QuickList
          catalog={catalog}
          items={visibleItems}
          store={store}
          onAdd={(e) => addEntries([{ name: e.name, qty: 1 }], e.store)}
        />
      ) : (
        <div className="board cards" aria-live="polite" onClick={onBoardTap}>
          {showPickup && (
            <div className="pickup-bar">
              {pickupMode ? (
                <>
                  <span>Find each item on Target, then mark it Added.</span>
                  <button
                    className="btn small primary"
                    disabled={!cartItems.length}
                    onClick={onOrderPlaced}
                  >
                    Order placed ({cartItems.length})
                  </button>
                  <button
                    className="btn small ghost"
                    onClick={() => setPickupMode(false)}
                  >
                    Done
                  </button>
                </>
              ) : (
                <>
                  <span>Ordering for pickup?</span>
                  <button
                    className="btn small ghost"
                    onClick={() => setPickupMode(true)}
                  >
                    Build pickup order
                  </button>
                </>
              )}
            </div>
          )}

          {blocks.length === 0 && (
            <p className="empty">
              {loading
                ? "Loading the list…"
                : list === "grocery"
                  ? store === "all"
                    ? "Nothing on the list. Type in the box above to add something."
                    : `Nothing for ${storeDef(store).name} yet. Type in the box above to add something.`
                  : `Nothing on ${listName(list, household)} yet. Type in the box above to add something.`}
            </p>
          )}

          {blocks.map((block) => {
            if (block.kind === "store")
              return (
                <h2 className="store-head" key={block.key}>
                  {block.label}
                </h2>
              );
            const look = cardLook(block.title);
            const open = block.rows.filter(
              (r) => r.item.status === "open",
            ).length;
            return (
              <section className="card list-card" key={block.key}>
                {block.title && (
                  <div className="card-head">
                    <span
                      className="card-icon"
                      style={{ background: look.tint, color: look.ink }}
                      aria-hidden="true"
                    >
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.1"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d={look.icon} />
                      </svg>
                    </span>
                    <h3 className="grp">{block.title}</h3>
                    {block.ordered ? (
                      <button
                        className="btn small ghost"
                        onClick={() =>
                          pickUpOrder(
                            household.id,
                            user.uid,
                            orderedInView,
                            store === "all"
                              ? (orderedInView[0]?.stores[0] ?? DEFAULT_STORE)
                              : store,
                          )
                        }
                      >
                        Picked up
                      </button>
                    ) : (
                      <span className="card-count">{open || "✓"}</span>
                    )}
                  </div>
                )}
                {block.rows.map((row) => {
                  const { item } = row;
                  const author = household.members[item.createdBy];
                  const line = lineCents(item, row.store);
                  const aisle = item.storeInfo[row.store]?.aisle?.label;
                  const checker = item.checkedBy
                    ? household.members[item.checkedBy]?.name
                    : undefined;
                  return (
                    <div
                      className={`it marker${item.status === "checked" ? " done" : ""}${item.status === "ordered" ? " is-ordered" : ""}`}
                      key={item.id}
                      style={markerStyle(
                        (item.checkedBy &&
                          household.members[item.checkedBy]?.color) ||
                          author?.color,
                      )}
                    >
                      <button
                        className="ck"
                        aria-label={`${item.status === "checked" ? "Uncheck" : "Check off"} ${item.name}`}
                        aria-pressed={item.status === "checked"}
                        onClick={() =>
                          setChecked(
                            household.id,
                            user.uid,
                            item,
                            item.status !== "checked",
                            store === "all" ? undefined : store,
                          )
                        }
                        title={checker ? `Checked by ${checker}` : undefined}
                      />
                      <button className="nm" onClick={() => setEditing(item)}>
                        {item.name}
                        {item.qty > 1 && (
                          <span className="qty"> ×{item.qty}</span>
                        )}
                        {item.substitute && item.status !== "checked" && (
                          <span className="sub">or {item.substitute}</span>
                        )}
                      </button>
                      <span className="meta">
                        {pickupMode && showPickup && item.status === "open" && (
                          <>
                            <a
                              className="find"
                              href={targetSearchUrl(item.name)}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={
                                "Find " + item.name + " on Target.com"
                              }
                            >
                              Find ↗
                            </a>
                            <button
                              className="cart"
                              aria-pressed={cart.has(item.id)}
                              aria-label={
                                item.name + " added to the Target cart"
                              }
                              onClick={() => {
                                const next = new Set(cart);
                                if (next.has(item.id)) next.delete(item.id);
                                else next.add(item.id);
                                setCart(next);
                              }}
                            >
                              {cart.has(item.id) ? "✓ Added" : "Added?"}
                            </button>
                          </>
                        )}
                        {store === "all" && !sortByAisle && (
                          <span className="mag">
                            {storeDef(item.stores[0]).short}
                          </span>
                        )}
                        {aisle && !sortByAisle && (
                          <span className="ai">{aisleLabel(aisle)}</span>
                        )}
                        {list !== "grocery" && (
                          <button
                            className="to-grocery"
                            onClick={() =>
                              moveItem(household.id, user.uid, item, "grocery")
                            }
                            aria-label={`Move ${item.name} to Grocery`}
                            title="Move to Grocery"
                          >
                            → Grocery
                          </button>
                        )}
                        <span
                          className="who"
                          title={author ? `Added by ${author.name}` : undefined}
                          aria-label={
                            author ? `Added by ${author.name}` : undefined
                          }
                        >
                          {(author?.name ?? "?").charAt(0).toUpperCase()}
                        </span>
                        <span className={`pr${line == null ? " none" : ""}`}>
                          {line == null ? "–" : formatCents(line)}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </section>
            );
          })}

          {checkedInView.length > 0 && (
            <div className="clear-row">
              <button
                className="btn link"
                onClick={() => removeWithUndo(checkedInView)}
              >
                Clear checked ({checkedInView.length})
              </button>
            </div>
          )}
        </div>
      )}

      {!quick &&
        budgetBar?.(
          list === "grocery"
            ? estimate(onList, store).cents || undefined
            : undefined,
        )}

      {adding && (
        <AddSheet
          defaultStore={store === "all" ? DEFAULT_STORE : store}
          list={list}
          lists={household.lists}
          onAdd={onAdd}
          usuals={list === "grocery" ? usuals : []}
          onPickUsual={addUsual}
          onClose={() => setAdding(false)}
          onScan={() => {
            setAdding(false);
            setScanning(true);
          }}
          onRecipe={() => {
            setAdding(false);
            setRecipeOpen(true);
          }}
        />
      )}
      {scanning && (
        <Suspense fallback={null}>
          <BarcodeScanner
            hid={household.id}
            onClose={() => setScanning(false)}
            onName={(name) => {
              setScanning(false);
              void addEntries(
                [{ name, qty: 1 }],
                store === "all" ? DEFAULT_STORE : store,
              );
            }}
          />
        </Suspense>
      )}
      {recipeOpen && (
        <Suspense fallback={null}>
          <RecipeSheet
            items={visibleItems}
            defaultStore={store === "all" ? DEFAULT_STORE : store}
            onAdd={addEntries}
            onSave={(r, source) =>
              saveRecipe(household.id, user.uid, {
                title: r.title,
                source,
                ingredients: r.ingredients,
              }).then(() => undefined)
            }
            onClose={() => setRecipeOpen(false)}
          />
        </Suspense>
      )}

      {pending ? (
        <div className="toast with-action" role="status">
          <span>{pending.label}</span>
          <button className="btn small invert" onClick={undoRemove}>
            Undo
          </button>
        </div>
      ) : (
        toast && (
          <div className="toast" role="status">
            {toast}
          </div>
        )
      )}

      {editing && (
        <ItemSheet
          key={editing.id}
          item={items.find((i) => i.id === editing.id) ?? editing}
          household={household}
          uid={user.uid}
          focusStore={store === "all" ? editing.stores[0] : store}
          onRemove={(item) => removeWithUndo([item])}
          onClose={() => setEditing(null)}
        />
      )}

      {tripSheet && store === "all" && !tripStore && (
        <Sheet
          onClose={() => setTripSheet(false)}
          labelledBy="trip-title"
          title={
            <h2 id="trip-title" className="sheet-title-plain">
              Where are you shopping?
            </h2>
          }
        >
          <div className="trip-choices">
            {STORES.map((s) => (
              <button
                className="choice"
                key={s.id}
                onClick={() => setTripStore(s.id)}
              >
                <b>{s.name}</b>
                <span>
                  {counts(s.id)} {counts(s.id) === 1 ? "item" : "items"} on the
                  list
                </span>
              </button>
            ))}
          </div>
        </Sheet>
      )}

      {tripSheet && (store !== "all" || tripStore) && (
        <Sheet
          onClose={() => {
            setTripSheet(false);
            setTripStore(null);
          }}
          labelledBy="trip-title"
          title={
            <h2 id="trip-title" className="sheet-title-plain">
              Start a trip to{" "}
              {storeDef(store === "all" ? tripStore! : store).name}
            </h2>
          }
        >
          <p className="muted">
            The list switches to aisle order. Your partner sees the trip and
            every check-off live.
          </p>
          <div className="trip-choices">
            <button className="choice" onClick={() => onStartTrip("together")}>
              <b>Shopping together</b>
              <span>Both phones check off the same list</span>
            </button>
            <button className="choice" onClick={() => onStartTrip("solo")}>
              <b>Shopping solo</b>
              <span>Your partner can add things while you’re there</span>
            </button>
          </div>
        </Sheet>
      )}
    </section>
  );
}

/** The add box at the top of the list. Enter adds; the options button opens the full add sheet
 *  (another store, scan a barcode, from a recipe). */
function InlineAdd({
  placeholder,
  label,
  onAdd,
  onMore,
}: {
  placeholder: string;
  label: string;
  onAdd: (text: string) => Promise<void>;
  onMore: () => void;
}) {
  const [text, setText] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    setText("");
    await onAdd(value);
  }
  return (
    <form className="inline-add" onSubmit={submit}>
      <label htmlFor="inline-add-input" className="sr-only">
        {label}
      </label>
      <input
        id="inline-add-input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        enterKeyHint="done"
      />
      <button
        type="button"
        className="inline-add-more"
        aria-label="More ways to add: another store, barcode, recipe"
        onClick={onMore}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
      <button
        className="inline-add-go"
        aria-label="Add"
        disabled={!text.trim()}
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
    </form>
  );
}

/** One-tap chips for things you buy regularly that aren't on the list. */
function UsualsRow({
  usuals,
  onPick,
}: {
  usuals: Usual[];
  onPick: (u: Usual) => void;
}) {
  if (!usuals.length) return null;
  return (
    <div
      className="usuals"
      role="group"
      aria-label="You usually buy: tap to add"
    >
      <span className="usuals-label">You usually buy</span>
      <div className="usuals-row">
        {usuals.map((u) => (
          <button
            type="button"
            key={u.key}
            className="usual"
            onClick={() => onPick(u)}
            aria-label={"Add " + u.name}
            title={
              "Last added " +
              u.daysSince +
              (u.daysSince === 1 ? " day" : " days") +
              " ago"
            }
          >
            <span aria-hidden="true">+</span> {u.name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Pop-up for adding items, opened by tapping a blank part of the board. */
function AddSheet({
  defaultStore,
  list,
  lists,
  onAdd,
  usuals,
  onPickUsual,
  onClose,
  onScan,
  onRecipe,
}: {
  defaultStore: StoreId;
  list: ListId;
  lists: Household["lists"];
  onAdd: (text: string, store: StoreId) => Promise<void>;
  usuals: Usual[];
  onPickUsual: (u: Usual) => void;
  onClose: () => void;
  onScan: () => void;
  onRecipe: () => void;
}) {
  const [text, setText] = useState("");
  const [target, setTarget] = useState<StoreId>(defaultStore);
  const input = useRef<HTMLInputElement>(null);

  // Takes focus over from the hidden field the tap focused, so the phone keyboard stays up.
  useEffect(() => input.current?.focus(), []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    const value = text;
    onClose();
    await onAdd(value, target);
  }

  const where = listName(list, { lists });
  return (
    <Sheet
      onClose={onClose}
      labelledBy="add-sheet-title"
      title={
        <h2 id="add-sheet-title" className="sheet-title-plain">
          Add to {where}
        </h2>
      }
    >
      <form className="add-sheet" onSubmit={submit}>
        <label htmlFor="add-sheet-input" className="sr-only">
          Items to add
        </label>
        <input
          id="add-sheet-input"
          ref={input}
          className="sheet-name"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={
            list === "grocery" ? "eggs, 2 milk, bread" : "something nice"
          }
          autoComplete="off"
          enterKeyHint="done"
          aria-describedby="add-sheet-hint"
        />
        <p className="hint" id="add-sheet-hint">
          Separate items with commas. “2 milk” or “bread x3” sets the quantity.
        </p>
        <div className="add-extras">
          <button type="button" className="btn ghost" onClick={onScan}>
            <BarcodeIcon />
            Scan barcode
          </button>
          <button type="button" className="btn ghost" onClick={onRecipe}>
            <RecipeIcon />
            From a recipe
          </button>
        </div>
        <UsualsRow usuals={usuals} onPick={onPickUsual} />
        <div className="segmented small" role="group" aria-label="Store">
          {STORES.map((s) => (
            <button
              type="button"
              key={s.id}
              aria-pressed={target === s.id}
              onClick={() => setTarget(s.id)}
            >
              {s.name}
            </button>
          ))}
        </div>
        <div className="sheet-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!text.trim()}>
            Add
          </button>
        </div>
      </form>
    </Sheet>
  );
}
