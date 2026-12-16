import type { Household } from "../models/types";
import { HouseholdMenu } from "./HouseholdMenu";

/** A screen's title with the household menu beside it. */
export function ScreenHead({
  title,
  household,
}: {
  title: string;
  household: Household;
}) {
  return (
    <header className="screen-head">
      <h1 className="screen-title">{title}</h1>
      <HouseholdMenu household={household} />
    </header>
  );
}

/** The Stocked mark: three shelves filling up, the last one checked off. */
export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="18" fill="var(--accent)" />
      <g fill="var(--accent-ink)">
        <rect x="14" y="17" width="36" height="5" rx="2.5" />
        <rect x="14" y="30" width="24" height="5" rx="2.5" />
        <rect x="14" y="43" width="16" height="5" rx="2.5" />
      </g>
      <path
        d="M38 45l4 4 9-10"
        fill="none"
        stroke="var(--accent-ink)"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
