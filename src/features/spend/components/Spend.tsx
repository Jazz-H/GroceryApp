import { useEffect, useMemo, useState } from "react";
import {
  useAliases,
  useReceiptsState,
  useSettlements,
} from "../../../shared/hooks/hooks";
import {
  deleteReceipt,
  setBudget,
  setPaidByForAll,
  setReceiptPaidBy,
  updateReceipts,
} from "../services/receipts";
import { setCategoryFor } from "../../list/services/items";
import {
  CATEGORIES,
  categoryName,
  isCategoryId,
  learnedCategories,
  spendByCategory,
  type CategorySlice,
} from "../../../shared/models/categories";
import { formatCents, parsePrice } from "../../../shared/models/money";
import {
  cardsLabel,
  knownCards,
  singlePayment,
  type KnownCard,
  monthKey,
  monthLabel,
  monthTotals,
  receiptStoreName,
  shortCardName,
  shiftMonth,
  shiftWeek,
  weekStart,
  summarizeMonth,
  toCsv,
} from "../models/receipts";
import type {
  CatalogEntry,
  CategoryId,
  Household,
  Item,
  Receipt,
} from "../../../shared/models/types";
import { CardSelect } from "./CardSelect";
import { ImportReceipts } from "./ImportReceipts";
import { RecapCard } from "./RecapCard";
import { RecapReport } from "./RecapReport";
import { Checkbox } from "../../../shared/components/ui/checkbox";
import { monthPeriod, weekPeriod } from "../models/recapReport";
import { SettleHistory, SettleUp } from "./SettleUp";
import { ReceiptFlow } from "./ReceiptFlow";
import { Avatar, Sheet } from "../../../shared/components/ui";
import { ScreenHead } from "../../../shared/components/ScreenHead";

type RecapLink = { kind: "week" | "month"; at: number } | null;

function recapFromHash(): RecapLink {
  const h = location.hash;
  const kind =
    h === "#recap-week" ? "week" : h === "#recap-month" ? "month" : null;
  return kind && { kind, at: Date.now() };
}

export function Spend({
  household,
  uid,
  items,
  catalog = [],
}: {
  household: Household;
  uid: string;
  items: Item[];
  catalog?: CatalogEntry[];
}) {
  const receiptsState = useReceiptsState(household.id);
  const receipts = useMemo(() => receiptsState ?? [], [receiptsState]);
  const aliases = useAliases(household.id);
  const thisMonth = monthKey(Date.now());
  const [month, setMonth] = useState(thisMonth);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<Receipt | null>(null);
  const [changingPayer, setChangingPayer] = useState(false);
  const [settleHistory, setSettleHistory] = useState(false);
  const settlements = useSettlements(household.id);
  const [settingCards, setSettingCards] = useState(false);
  const cards = useMemo(() => knownCards(receipts), [receipts]);
  const unknownCount = receipts.filter((r) => !r.payments?.length).length;
  const [toast, setToast] = useState<string | null>(null);
  // Tapping a recap notification opens #recap-week or #recap-month: show that card.
  const [recapLink, setRecapLink] = useState(recapFromHash);
  useEffect(() => {
    const onHash = () => {
      const link = recapFromHash();
      if (link) setRecapLink(link);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const [report, setReport] = useState<"week" | "month" | null>(
    () => recapLink?.kind ?? null,
  );
  useEffect(() => {
    if (!recapLink) return;
    window.history.replaceState(null, "", "#spend");
    setReport(recapLink.kind);
  }, [recapLink]);
  const reportPeriod = useMemo(() => {
    if (!report) return null;
    return report === "week"
      ? weekPeriod(shiftWeek(weekStart(Date.now()), -1))
      : monthPeriod(shiftMonth(monthKey(Date.now()), -1));
  }, [report]);

  const summary = useMemo(
    () => summarizeMonth(receipts, month),
    [receipts, month],
  );
  const previous = useMemo(
    () => summarizeMonth(receipts, shiftMonth(month, -1)),
    [receipts, month],
  );
  const history = useMemo(
    () => monthTotals(receipts, month, 6),
    [receipts, month],
  );
  const inMonth = receipts.filter((r) => monthKey(r.purchasedAt) === month);
  const learned = useMemo(() => learnedCategories(catalog), [catalog]);
  const byCategory = useMemo(
    () =>
      spendByCategory(
        receipts.filter((r) => monthKey(r.purchasedAt) === month),
        learned,
        items,
      ),
    [receipts, month, learned, items],
  );
  const categoryMax = Math.max(1, ...byCategory.slices.map((s) => s.cents));
  const [openCategory, setOpenCategory] = useState<CategoryId | null>(null);
  // Headroom above the tallest bar (or the budget line) so the line stays visible.
  const peak =
    Math.max(1, ...history.map((h) => h.cents), household.budgetCents ?? 0) *
    1.15;
  const storeMax = Math.max(1, ...summary.byStore.map((s) => s.cents));

  function showToast(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4000);
  }

  function exportCsv() {
    const blob = new Blob([toCsv(receipts, household.members)], {
      type: "text/csv",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `stocked-receipts-${thisMonth}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const change = summary.cents - previous.cents;

  return (
    <section className="spend">
      <ScreenHead title="Spending" household={household} />

      <ImportReceipts
        household={household}
        uid={uid}
        items={items}
        receipts={receiptsState}
        aliases={aliases}
        onDone={(msg, month) => {
          if (month) setMonth(month);
          showToast(msg);
        }}
      />

      <RecapCard
        kind="week"
        household={household}
        receipts={receipts}
        key={`week-${recapLink?.kind === "week" ? recapLink.at : 0}`}
        forced={recapLink?.kind === "week"}
        onReport={setReport}
      />
      <RecapCard
        kind="month"
        household={household}
        receipts={receipts}
        key={`month-${recapLink?.kind === "month" ? recapLink.at : 0}`}
        forced={recapLink?.kind === "month"}
        onReport={setReport}
      />
      {reportPeriod && (
        <RecapReport
          period={reportPeriod}
          household={household}
          receipts={receipts}
          onSeeMonth={setMonth}
          onClose={() => setReport(null)}
        />
      )}

      <div className="month-nav">
        <button
          className="btn small ghost"
          onClick={() => setMonth(shiftMonth(month, -1))}
          aria-label="Previous month"
        >
          ‹
        </button>
        <span>{monthLabel(month)}</span>
        <button
          className="btn small ghost"
          onClick={() => setMonth(shiftMonth(month, 1))}
          disabled={month >= thisMonth}
          aria-label="Next month"
        >
          ›
        </button>
      </div>

      <div className="card spend-total">
        <span className="spend-label">
          {monthLabel(month)}
          {month === thisMonth ? " so far" : ""}
        </span>
        <div className="big">{formatCents(summary.cents)}</div>
        <p className="muted">
          {summary.count} receipt{summary.count === 1 ? "" : "s"}
          {previous.cents > 0 &&
            ` · ${formatCents(Math.abs(change))} ${change >= 0 ? "more" : "less"} than ${monthLabel(previous.month)}`}
          {summary.savingsCents > 0 &&
            ` · saved ${formatCents(summary.savingsCents)}`}
        </p>
        <Budget
          household={household}
          spent={summary.cents}
          isCurrent={month === thisMonth}
        />
        <button className="btn primary snap" onClick={() => setAdding(true)}>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M3 8h3l2-3h8l2 3h3v12H3z" />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
          Snap a receipt
        </button>
      </div>

      <SettleUp household={household} uid={uid} receipts={receipts} />

      {summary.count > 0 && (
        <div className="card">
          <h2>By store</h2>
          <ul className="bars">
            {summary.byStore.map((s) => (
              <li key={s.key}>
                <span className="bar-label">{receiptStoreName(s.key)}</span>
                <span className="bar-track">
                  <span
                    className="bar"
                    style={{ width: `${(s.cents / storeMax) * 100}%` }}
                  />
                </span>
                <span className="mono">{formatCents(s.cents)}</span>
              </li>
            ))}
          </ul>
          {household.memberIds.length > 1 && (
            <>
              <h2>Who paid</h2>
              <ul className="bars">
                {summary.byPerson.map((p) => {
                  const m = household.members[p.key];
                  return (
                    <li key={p.key}>
                      <span className="bar-label">
                        <Avatar member={m} size={18} />{" "}
                        {m?.name ?? "Former member"}
                      </span>
                      <span className="bar-track">
                        <span
                          className="bar"
                          style={{
                            width: `${(p.cents / summary.cents) * 100}%`,
                            background: m?.color,
                          }}
                        />
                      </span>
                      <span className="mono">{formatCents(p.cents)}</span>
                    </li>
                  );
                })}
              </ul>
              <div className="row-actions">
                <button
                  className="btn link"
                  onClick={() => setChangingPayer(true)}
                >
                  Change who paid…
                </button>
                {settlements.length > 0 && (
                  <button
                    className="btn link"
                    onClick={() => setSettleHistory(true)}
                  >
                    Settle-up history…
                  </button>
                )}
              </div>
            </>
          )}
          {summary.byCard.some((c) => c.key) && (
            <>
              <h2>By card</h2>
              <ul className="bars">
                {summary.byCard.map((c) => (
                  <li key={c.key || "unknown"}>
                    <span className="bar-label">
                      {c.key ? (
                        <>
                          <span className="bar-name">
                            {shortCardName(summary.cardNames[c.key])}
                          </span>
                          <span className="mono bar-tag">•{c.key}</span>
                        </>
                      ) : (
                        "Other / unknown"
                      )}
                    </span>
                    <span className="bar-track">
                      <span
                        className="bar"
                        style={{ width: `${(c.cents / summary.cents) * 100}%` }}
                      />
                    </span>
                    <span className="mono">{formatCents(c.cents)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {unknownCount > 0 && (
            <button className="btn link" onClick={() => setSettingCards(true)}>
              Set card for {unknownCount} receipt{unknownCount === 1 ? "" : "s"}{" "}
              with no card…
            </button>
          )}
        </div>
      )}

      {byCategory.slices.length > 0 && (
        <div className="card">
          <h2>By category</h2>
          <ul className="bars">
            {byCategory.slices.map((s) => (
              <li key={s.key} className="bar-tap">
                <button
                  className="bar-row"
                  onClick={() => setOpenCategory(s.key)}
                  aria-label={`${categoryName(s.key)}: ${formatCents(s.cents)}. See items`}
                >
                  <span className="bar-label">{categoryName(s.key)}</span>
                  <span className="bar-track">
                    <span
                      className="bar"
                      style={{ width: `${(s.cents / categoryMax) * 100}%` }}
                    />
                  </span>
                  <span className="mono">{formatCents(s.cents)}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="hint">
            Item prices only
            {byCategory.otherCents !== 0 &&
              ` · tax, fees and discounts ${formatCents(byCategory.otherCents)}`}
            {byCategory.notItemizedCents > 0 &&
              ` · ${formatCents(byCategory.notItemizedCents)} on receipts with no items listed`}
            . Tap a category to fix one.
          </p>
        </div>
      )}

      <div className="card">
        <h2>Last 6 months</h2>
        <ol className="months" aria-label="Spending by month">
          {history.map((h) => (
            <li key={h.key} aria-current={h.key === month ? "true" : undefined}>
              <button
                onClick={() => setMonth(h.key)}
                aria-label={`${monthLabel(h.key)}: ${formatCents(h.cents)}`}
              >
                <span className="col-track">
                  {household.budgetCents && (
                    <span
                      className="col-budget"
                      style={{
                        bottom: `${(household.budgetCents / peak) * 100}%`,
                      }}
                    />
                  )}
                  <span
                    className="col"
                    style={{ height: `${(h.cents / peak) * 100}%` }}
                  />
                </span>
                <span className="col-label">{monthLabel(h.key, "short")}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>

      <div className="card">
        <h2>Receipts in {monthLabel(month)}</h2>
        {inMonth.length === 0 ? (
          <p className="muted">
            None yet. After a shop, tap <b>Snap a receipt</b> and take a photo.
            Prices on your list update from what you actually paid.
          </p>
        ) : (
          <ul className="receipts">
            {inMonth.map((r) => (
              <li key={r.id}>
                <button onClick={() => setOpen(r)}>
                  <Avatar member={household.members[r.paidBy]} size={24} />
                  <span className="r-main">
                    <b>
                      {r.kind === "tip"
                        ? "Shopper tip"
                        : receiptStoreName(r.store)}
                    </b>
                    <span className="hint">
                      {new Date(r.purchasedAt).toLocaleDateString(undefined, {
                        weekday: "short",
                        month: "short",
                        day: "numeric",
                      })}
                      {r.lines.length > 0 &&
                        ` · ${r.lines.length} item${r.lines.length === 1 ? "" : "s"}`}
                      {` · ${cardsLabel(r) || "card unknown"}`}
                    </span>
                  </span>
                  <span className="mono">{formatCents(r.totalCents)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {receipts.length > 0 && (
          <div className="row-actions">
            <button className="btn link" onClick={exportCsv}>
              Export all to CSV
            </button>
          </div>
        )}
      </div>

      {adding && (
        <ReceiptFlow
          household={household}
          uid={uid}
          items={items}
          aliases={aliases}
          onClose={() => setAdding(false)}
          onSaved={(msg) => {
            showToast(msg);
            setMonth(thisMonth);
          }}
        />
      )}
      {open && (
        <ReceiptDetail
          household={household}
          items={items}
          cards={cards}
          receipt={receipts.find((r) => r.id === open.id) ?? open}
          onClose={() => setOpen(null)}
        />
      )}
      {settingCards && (
        <SetCards
          household={household}
          receipts={receipts}
          cards={cards}
          month={month}
          onClose={() => setSettingCards(false)}
          onDone={(msg) => {
            setSettingCards(false);
            showToast(msg);
          }}
        />
      )}
      {openCategory && (
        <CategorySheet
          slice={
            byCategory.slices.find((s) => s.key === openCategory) ?? {
              key: openCategory,
              cents: 0,
              lines: [],
            }
          }
          month={month}
          onMove={async (name, to) => {
            await setCategoryFor(household.id, uid, [name], to, items);
            showToast(`${name} is now in ${categoryName(to)}.`);
          }}
          onClose={() => setOpenCategory(null)}
        />
      )}
      {settleHistory && (
        <SettleHistory
          household={household}
          onClose={() => setSettleHistory(false)}
        />
      )}
      {changingPayer && (
        <ChangePayer
          household={household}
          receipts={receipts}
          month={month}
          onClose={() => setChangingPayer(false)}
          onDone={(msg) => {
            setChangingPayer(false);
            showToast(msg);
          }}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

function Budget({
  household,
  spent,
  isCurrent,
}: {
  household: Household;
  spent: number;
  isCurrent: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const budget = household.budgetCents;

  if (editing)
    return (
      <>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            const cents = text.trim() ? parsePrice(text) : null;
            if (text.trim() && cents == null)
              return setError(
                "Use a dollar amount like 600. Leave it empty to remove the budget.",
              );
            setError(null);
            setBudget(household, cents);
            setEditing(false);
          }}
        >
          <label htmlFor="budget" className="sr-only">
            Monthly budget in dollars
          </label>
          <input
            id="budget"
            inputMode="decimal"
            autoFocus
            placeholder="Monthly budget, e.g. 600"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "budget-error" : undefined}
          />
          <button className="btn ghost">Save</button>
        </form>
        {error && (
          <p className="error" id="budget-error" role="alert">
            {error}
          </p>
        )}
      </>
    );

  if (!budget)
    return (
      <button className="btn link budget-set" onClick={() => setEditing(true)}>
        Set a monthly budget
      </button>
    );

  const pct = spent / budget;
  const left = budget - spent;
  const state = pct >= 1 ? "over" : pct >= 0.8 ? "near" : "ok";
  return (
    <div className={`budget ${state}`}>
      <div
        className="meter"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={budget}
        aria-valuenow={spent}
        aria-label="Budget used"
      >
        <span style={{ width: `${Math.min(100, pct * 100)}%` }} />
      </div>
      <p>
        {left >= 0
          ? `${formatCents(left)} left of ${formatCents(budget)}`
          : `${formatCents(-left)} over the ${formatCents(budget)} budget`}
        {isCurrent && state === "near" && " · getting close"}{" "}
        <button
          className="btn link"
          onClick={() => {
            setText((budget / 100).toFixed(0));
            setEditing(true);
          }}
        >
          Change
        </button>
      </p>
    </div>
  );
}

function ReceiptDetail({
  household,
  items,
  cards,
  receipt,
  onClose,
}: {
  household: Household;
  items: Item[];
  cards: KnownCard[];
  receipt: Receipt;
  onClose: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const names = new Map(items.map((i) => [i.id, i.name]));
  return (
    <Sheet
      onClose={onClose}
      labelledBy="rd-title"
      title={
        <h2 id="rd-title" className="sheet-title-plain">
          {receipt.kind === "tip"
            ? "Shopper tip"
            : receiptStoreName(receipt.store)}{" "}
          ·{" "}
          {new Date(receipt.purchasedAt).toLocaleDateString(undefined, {
            month: "long",
            day: "numeric",
          })}
        </h2>
      }
    >
      <label className="note-label">
        Paid by
        <select
          value={receipt.paidBy}
          onChange={(e) =>
            setReceiptPaidBy(household.id, receipt, e.target.value)
          }
        >
          {household.memberIds.map((id) => (
            <option key={id} value={id}>
              {household.members[id]?.name ?? "Member"}
            </option>
          ))}
        </select>
      </label>
      {(receipt.payments?.length ?? 0) <= 1 && (
        <label className="note-label" htmlFor="rd-card">
          Card
          <CardSelect
            id="rd-card"
            cards={cards}
            value={receipt.payments?.[0]?.last4 ?? ""}
            valueName={receipt.payments?.[0]?.card}
            onChange={(c) =>
              updateReceipts(household.id, [
                {
                  id: receipt.id,
                  patch: {
                    payments: singlePayment(c, receipt.totalCents) ?? [],
                    ...(c && cards.find((k) => k.last4 === c.last4)?.owner
                      ? {
                          paidBy: cards.find((k) => k.last4 === c.last4)!
                            .owner!,
                        }
                      : {}),
                  },
                },
              ])
            }
          />
        </label>
      )}
      <ul className="rd-lines">
        {receipt.lines.map((l, i) => (
          <li key={i}>
            <span>
              {l.qty > 1 && <span className="mono">{l.qty}× </span>}
              {l.name || l.raw}
              {l.itemId &&
                names.has(l.itemId) &&
                names.get(l.itemId) !== l.name && (
                  <span className="hint"> → {names.get(l.itemId)}</span>
                )}
            </span>
            <span className="mono">{formatCents(l.cents)}</span>
          </li>
        ))}
        {receipt.taxCents > 0 && (
          <li className="muted">
            <span>Tax</span>
            <span className="mono">{formatCents(receipt.taxCents)}</span>
          </li>
        )}
        <li className="rd-total">
          <span>Total</span>
          <span className="mono">{formatCents(receipt.totalCents)}</span>
        </li>
        {(receipt.payments ?? []).map((p, i) => (
          <li key={`p${i}`} className="muted">
            <span>
              {p.card}
              {p.last4 && <span className="mono"> •{p.last4}</span>}
            </span>
            <span className="mono">{formatCents(p.cents)}</span>
          </li>
        ))}
        {!receipt.payments?.length && (
          <li className="muted">
            <span>Card unknown</span>
            <span />
          </li>
        )}
      </ul>
      {receipt.savingsCents > 0 && (
        <p className="hint">
          Saved {formatCents(receipt.savingsCents)} with discounts.
        </p>
      )}
      <div className="sheet-actions">
        {confirm ? (
          <>
            <span className="muted">Remove this receipt from spending?</span>
            <button className="btn ghost" onClick={() => setConfirm(false)}>
              Keep
            </button>
            <button
              className="btn danger"
              onClick={async () => {
                await deleteReceipt(household.id, receipt);
                onClose();
              }}
            >
              Remove
            </button>
          </>
        ) : (
          <>
            <button
              className="btn link danger-text"
              onClick={() => setConfirm(true)}
            >
              Remove receipt
            </button>
            <span className="spacer" />
            <button className="btn ghost" onClick={onClose}>
              Done
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}

function ChangePayer({
  household,
  receipts,
  month,
  onClose,
  onDone,
}: {
  household: Household;
  receipts: Receipt[];
  month: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const ids = household.memberIds;
  const counts = (id: string) => receipts.filter((r) => r.paidBy === id).length;
  // Start from whoever has the most receipts, moving them to someone else.
  const busiest = [...ids].sort((a, b) => counts(b) - counts(a))[0] ?? "";
  const [from, setFrom] = useState(busiest);
  const [to, setTo] = useState(ids.find((id) => id !== busiest) ?? "");
  const [scope, setScope] = useState<"month" | "all">("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = (id: string) => household.members[id]?.name ?? "Member";

  const moving = receipts.filter(
    (r) =>
      r.paidBy === from &&
      (scope === "all" || monthKey(r.purchasedAt) === month),
  );
  const cents = moving.reduce((sum, r) => sum + r.totalCents, 0);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      await setPaidByForAll(household.id, moving, to);
      onDone(
        `Moved ${moving.length} ${moving.length === 1 ? "receipt" : "receipts"} to ${name(to)}.`,
      );
    } catch {
      setError("Couldn’t change them. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <Sheet
      onClose={onClose}
      labelledBy="cp-title"
      title={
        <h2 id="cp-title" className="sheet-title-plain">
          Change who paid
        </h2>
      }
    >
      <label className="note-label">
        Receipts paid by
        <select value={from} onChange={(e) => setFrom(e.target.value)}>
          {ids.map((id) => (
            <option key={id} value={id}>
              {name(id)} ({counts(id)})
            </option>
          ))}
        </select>
      </label>
      <label className="note-label">
        Should be paid by
        <select value={to} onChange={(e) => setTo(e.target.value)}>
          {ids.map((id) => (
            <option key={id} value={id}>
              {name(id)}
            </option>
          ))}
        </select>
      </label>
      <div className="seg" role="radiogroup" aria-label="Which receipts">
        <button
          role="radio"
          aria-checked={scope === "all"}
          onClick={() => setScope("all")}
        >
          All months
        </button>
        <button
          role="radio"
          aria-checked={scope === "month"}
          onClick={() => setScope("month")}
        >
          {monthLabel(month)}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="row-actions">
        <button
          className="btn primary"
          onClick={run}
          disabled={busy || from === to || moving.length === 0}
        >
          {busy
            ? "Moving…"
            : moving.length
              ? `Move ${moving.length} (${formatCents(cents)}) to ${name(to)}`
              : "Nothing to move"}
        </button>
        <button className="btn ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      </div>
    </Sheet>
  );
}

function SetCards({
  household,
  receipts,
  cards,
  month,
  onClose,
  onDone,
}: {
  household: Household;
  receipts: Receipt[];
  cards: KnownCard[];
  month: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [card, setCard] = useState<Pick<KnownCard, "card" | "last4"> | null>(
    cards[0] ? { card: cards[0].card, last4: cards[0].last4 } : null,
  );
  const [scope, setScope] = useState<"month" | "all">("all");
  const owner = card
    ? (cards.find((c) => c.last4 === card.last4)?.owner ?? null)
    : null;
  const [setPayer, setSetPayer] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targets = receipts.filter(
    (r) =>
      !r.payments?.length &&
      (scope === "all" || monthKey(r.purchasedAt) === month),
  );
  const cents = targets.reduce((sum, r) => sum + r.totalCents, 0);

  async function run() {
    if (!card) return;
    setBusy(true);
    setError(null);
    try {
      await updateReceipts(
        household.id,
        targets.map((r) => ({
          id: r.id,
          patch: {
            payments: singlePayment(card, r.totalCents),
            ...(setPayer && owner ? { paidBy: owner } : {}),
          },
        })),
      );
      onDone(
        `Set •${card.last4} on ${targets.length} ${targets.length === 1 ? "receipt" : "receipts"}.`,
      );
    } catch {
      setError("Couldn’t update them. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <Sheet
      onClose={onClose}
      labelledBy="sc-title"
      title={
        <h2 id="sc-title" className="sheet-title-plain">
          Set card
        </h2>
      }
    >
      <p className="muted">For receipts that don’t say which card paid.</p>
      <label className="note-label" htmlFor="sc-card">
        Paid with
        <CardSelect
          id="sc-card"
          cards={cards}
          value={card?.last4 ?? ""}
          onChange={setCard}
        />
      </label>
      {owner && (
        <label className="check-label">
          <Checkbox
            checked={setPayer}
            onCheckedChange={(on) => setSetPayer(on === true)}
          />
          Also set who paid to {household.members[owner]?.name ?? "its owner"}
        </label>
      )}
      <div className="seg" role="radiogroup" aria-label="Which receipts">
        <button
          role="radio"
          aria-checked={scope === "all"}
          onClick={() => setScope("all")}
        >
          All months
        </button>
        <button
          role="radio"
          aria-checked={scope === "month"}
          onClick={() => setScope("month")}
        >
          {monthLabel(month)}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="row-actions">
        <button
          className="btn primary"
          onClick={run}
          disabled={busy || !card || targets.length === 0}
        >
          {busy
            ? "Saving…"
            : targets.length
              ? `Set on ${targets.length} (${formatCents(cents)})`
              : "No receipts without a card"}
        </button>
        <button className="btn ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      </div>
    </Sheet>
  );
}

function CategorySheet({
  slice,
  month,
  onMove,
  onClose,
}: {
  slice: CategorySlice;
  month: string;
  onMove: (name: string, to: CategoryId) => Promise<void>;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet
      onClose={onClose}
      labelledBy="cat-title"
      title={
        <h2 id="cat-title" className="sheet-title-plain">
          {categoryName(slice.key)} · {monthLabel(month)}
        </h2>
      }
    >
      {slice.lines.length === 0 ? (
        <p className="muted">Nothing left in this category.</p>
      ) : (
        <>
          <p className="muted">
            In the wrong place? Pick where it belongs. Stocked remembers it for
            next time.
          </p>
          <ul className="rd-lines cat-lines">
            {slice.lines.map((l) => (
              <li key={l.name}>
                <span className="cat-name">
                  {l.name}
                  {l.count > 1 && <span className="hint"> · {l.count}×</span>}
                </span>
                <select
                  className="cat-move"
                  aria-label={`Category for ${l.name}`}
                  value={slice.key}
                  onChange={async (e) => {
                    if (!isCategoryId(e.target.value)) return;
                    setError(null);
                    try {
                      await onMove(l.name, e.target.value);
                    } catch {
                      setError(
                        "Couldn’t move it. Check your connection and try again.",
                      );
                    }
                  }}
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <span className="mono">{formatCents(l.cents)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="sheet-actions">
        <span className="spacer" />
        <button className="btn ghost" onClick={onClose}>
          Done
        </button>
      </div>
    </Sheet>
  );
}
