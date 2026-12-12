"use client";

import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

// The count of mounted editors with unsaved or saving edits. The names are historical: the
// guard once covered only the move to Settings → Personal. `WorkspaceAreaNavigation` now asks
// before every way off the page while the count is above zero.
const PersonalNavigationContext = createContext<{
  blocked: boolean;
  setBlockers: Dispatch<SetStateAction<number>>;
} | null>(null);

export function PersonalSettingsNavigation({ children }: { children: ReactNode }) {
  const [blockers, setBlockers] = useState(0);
  return (
    <PersonalNavigationContext.Provider value={{ blocked: blockers > 0, setBlockers }}>
      {children}
    </PersonalNavigationContext.Provider>
  );
}

/** Report unsaved (`dirty`) or still-saving (`pending`) edits while either is true. */
export function useBlockPersonalSettings(dirty: boolean, pending?: boolean) {
  const setBlockers = useContext(PersonalNavigationContext)?.setBlockers;
  const blocked = dirty || pending === true;
  useLayoutEffect(() => {
    if (!blocked || !setBlockers) return;
    setBlockers((count) => count + 1);
    return () => setBlockers((count) => count - 1);
  }, [blocked, setBlockers]);
}

/** Whether an editor inside the provider has unsaved or saving edits. */
export function usePersonalSettingsBlocked() {
  return useContext(PersonalNavigationContext)?.blocked ?? false;
}
