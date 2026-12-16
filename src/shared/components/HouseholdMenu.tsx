import { useState, type ReactNode } from "react";
import { useNav, type Tab } from "../hooks/nav";
import type { Household } from "../models/types";
import { Avatar, Sheet } from "./ui";

/** Both members' avatars, top right of every screen. Opens Us (activity) and Settings. */
export function HouseholdMenu({ household }: { household: Household }) {
  const go = useNav();
  const [open, setOpen] = useState(false);
  const members = household.memberIds
    .map((id) => household.members[id])
    .filter(Boolean);

  function pick(tab: Tab) {
    setOpen(false);
    go?.(tab);
  }

  return (
    <>
      <button
        type="button"
        className="household-btn"
        aria-label="Activity and settings"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {members.map((m, i) => (
          <Avatar key={i} member={m} size={32} />
        ))}
      </button>
      {open && (
        <Sheet
          onClose={() => setOpen(false)}
          labelledBy="household-menu-title"
          title={
            <h2 id="household-menu-title" className="sheet-title-plain">
              {members.map((m) => m.name).join(" and ")}
            </h2>
          }
        >
          <div className="household-menu">
            <MenuRow
              onClick={() => pick("us")}
              label="Activity"
              detail="Everything either of you changed"
              icon={<UsIcon />}
            />
            <MenuRow
              onClick={() => pick("settings")}
              label="Settings"
              detail="Invite code, stores, notifications, budget"
              icon={<GearIcon />}
            />
          </div>
        </Sheet>
      )}
    </>
  );
}

function MenuRow({
  label,
  detail,
  icon,
  onClick,
}: {
  label: string;
  detail: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className="household-row" onClick={onClick}>
      <span className="household-row-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="household-row-text">
        <b>{label}</b>
        <span>{detail}</span>
      </span>
    </button>
  );
}

const stroke = {
  width: 22,
  height: 22,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function UsIcon() {
  return (
    <svg {...stroke}>
      <circle cx="9" cy="9" r="3.2" />
      <circle cx="16.5" cy="10" r="2.6" />
      <path d="M3.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5M14.5 15.2c2.6-.4 4.9 1 5.8 3.8" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg {...stroke}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" />
    </svg>
  );
}
