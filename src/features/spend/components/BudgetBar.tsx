import { formatCents } from "../../../shared/models/money";
import type { Household } from "../../../shared/models/types";
import { monthLabel, type MonthSummary } from "../models/receipts";

/** Whole dollars: budgets read better as "$312" than "$312.00". */
function money(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString()}`;
}

/**
 * This month's grocery spend at the bottom of the list, split by who paid, against the budget
 * when one is set. Hidden until there's something to show.
 */
export function BudgetBar({
  summary,
  household,
  listCents,
  onOpen,
}: {
  summary: MonthSummary;
  household: Household;
  /** Estimated total of what's open on the list in view, when any prices are known. */
  listCents?: number;
  onOpen: () => void;
}) {
  const budget = household.budgetCents;
  if (summary.cents <= 0 && !budget) return null;
  const scale = Math.max(budget ?? 0, summary.cents) || 1;
  const month = monthLabel(summary.month).split(" ")[0];
  const left = budget ? budget - summary.cents : null;
  const people = summary.byPerson.filter((p) => p.cents > 0);
  const label = budget
    ? `${month}: ${money(summary.cents)} of ${money(budget)} spent`
    : `${month}: ${money(summary.cents)} spent`;

  return (
    <button type="button" className="budget-bar" onClick={onOpen}>
      <span className="budget-line">
        <span>
          {month} <b>{money(summary.cents)}</b>
          {budget ? ` of ${money(budget)}` : " so far"}
        </span>
        {listCents ? (
          <span>This list about {formatCents(listCents)}</span>
        ) : (
          left !== null && (
            <span className={left < 0 ? "budget-over" : undefined}>
              {left < 0 ? `${money(-left)} over` : `${money(left)} left`}
            </span>
          )
        )}
      </span>
      <span className="budget-track" role="img" aria-label={label}>
        {people.map((p) => (
          <span
            key={p.key}
            className="budget-fill"
            style={{
              width: `${(p.cents / scale) * 100}%`,
              background: household.members[p.key]?.color ?? "var(--muted)",
            }}
          />
        ))}
      </span>
    </button>
  );
}
