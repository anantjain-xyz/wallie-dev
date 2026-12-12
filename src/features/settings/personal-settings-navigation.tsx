"use client";

import Link from "next/link";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  type ComponentProps,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

type GuardReason = "pending" | "dirty" | "changes";
type GuardCounts = Record<GuardReason, number>;
const warningCopy = {
  pending: "Wait for your changes to finish saving, then open Personal.",
  dirty: "Save or discard your unsaved changes before opening Personal.",
  changes: "Finish your changes before opening Personal.",
} satisfies Record<GuardReason, string>;

const PersonalNavigationContext = createContext<{
  reason: GuardReason | null;
  setBlockers: Dispatch<SetStateAction<GuardCounts>>;
} | null>(null);

export function PersonalSettingsNavigation({ children }: { children: ReactNode }) {
  const [blockers, setBlockers] = useState<GuardCounts>({ dirty: 0, pending: 0, changes: 0 });
  return (
    <PersonalNavigationContext.Provider
      value={{
        reason: blockers.pending
          ? "pending"
          : blockers.dirty
            ? "dirty"
            : blockers.changes
              ? "changes"
              : null,
        setBlockers,
      }}
    >
      {children}
    </PersonalNavigationContext.Provider>
  );
}

export function useBlockPersonalSettings(dirtyOrLegacyBlocked: boolean, pending?: boolean) {
  const setBlockers = useContext(PersonalNavigationContext)?.setBlockers;
  const reason: GuardReason | null = pending
    ? "pending"
    : dirtyOrLegacyBlocked
      ? pending === undefined
        ? "changes"
        : "dirty"
      : null;
  useLayoutEffect(() => {
    if (!reason || !setBlockers) return;
    const change = (delta: 1 | -1) =>
      setBlockers((counts) => ({
        ...counts,
        [reason]: counts[reason] + delta,
      }));
    change(1);
    return () => change(-1);
  }, [reason, setBlockers]);
}

/** Whether an editor inside the provider has unsaved or saving edits. */
export function usePersonalSettingsBlocked() {
  return (useContext(PersonalNavigationContext)?.reason ?? null) !== null;
}

export function usePersonalSettingsGuard() {
  const reason = useContext(PersonalNavigationContext)?.reason ?? null;
  const blocked = reason !== null;
  const [showWarning, setShowWarning] = useState(false);
  if (!blocked && showWarning) setShowWarning(false);
  const stopNavigation = useCallback(() => {
    if (!blocked) return false;
    setShowWarning(true);
    return true;
  }, [blocked]);
  const warning =
    reason && showWarning ? (
      <p className="my-1 w-full type-secondary text-muted" role="status">
        {warningCopy[reason]}
      </p>
    ) : null;
  return { stopNavigation, warning };
}

export function PersonalSettingsLink(props: Omit<ComponentProps<typeof Link>, "onNavigate">) {
  const { stopNavigation, warning } = usePersonalSettingsGuard();
  return (
    <>
      <Link
        {...props}
        onNavigate={(event) => {
          if (stopNavigation()) event.preventDefault();
        }}
      />
      {warning}
    </>
  );
}
