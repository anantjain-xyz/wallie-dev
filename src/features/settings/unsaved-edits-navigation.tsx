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

// The count of mounted editors with unsaved or saving edits. `WorkspaceAreaNavigation` asks
// before every way off the page while the count is above zero.
const UnsavedEditsContext = createContext<{
  blocked: boolean;
  setBlockers: Dispatch<SetStateAction<number>>;
} | null>(null);

export function UnsavedEditsProvider({ children }: { children: ReactNode }) {
  const [blockers, setBlockers] = useState(0);
  return (
    <UnsavedEditsContext.Provider value={{ blocked: blockers > 0, setBlockers }}>
      {children}
    </UnsavedEditsContext.Provider>
  );
}

/** Report unsaved (`dirty`) or still-saving (`pending`) edits while either is true. */
export function useReportUnsavedEdits(dirty: boolean, pending?: boolean) {
  const setBlockers = useContext(UnsavedEditsContext)?.setBlockers;
  const blocked = dirty || pending === true;
  useLayoutEffect(() => {
    if (!blocked || !setBlockers) return;
    setBlockers((count) => count + 1);
    return () => setBlockers((count) => count - 1);
  }, [blocked, setBlockers]);
}

/** Whether an editor inside the provider has unsaved or saving edits. */
export function useUnsavedEditsBlocked() {
  return useContext(UnsavedEditsContext)?.blocked ?? false;
}
