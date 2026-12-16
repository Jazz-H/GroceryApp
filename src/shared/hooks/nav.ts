import { createContext, useContext } from "react";

/** The app's screens. List, Meals and Spend are tabs; Us and Settings open from the avatars. */
export type Tab = "list" | "meals" | "spend" | "us" | "settings";

/** Lets any screen switch screens, for the household menu in each screen's header. */
export const NavContext = createContext<((tab: Tab) => void) | null>(null);

export function useNav(): ((tab: Tab) => void) | null {
  return useContext(NavContext);
}
