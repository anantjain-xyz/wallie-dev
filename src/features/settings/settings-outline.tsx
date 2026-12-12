"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

type SettingsOutlineItem = Readonly<{ id: string; label: string }>;

type OmissionCounts = Readonly<Record<string, number>>;

const SettingsOutlineContext = createContext<{
  items: readonly SettingsOutlineItem[];
  omitted: OmissionCounts;
  setOmitted: Dispatch<SetStateAction<OmissionCounts>>;
} | null>(null);

/**
 * Holds the Settings outline. The outline is known before any section renders: it is the
 * section registry. A section that turns out not to render (for example one whose data
 * failed to load) removes itself with `useOmitSettingsOutline`, so the outline never waits
 * on the DOM. Outside this provider (on Workspace area pages) the hook does nothing.
 */
export function SettingsOutlineProvider({
  children,
  items,
}: {
  children: ReactNode;
  items: readonly SettingsOutlineItem[];
}) {
  const [omitted, setOmitted] = useState<OmissionCounts>({});
  const value = useMemo(() => ({ items, omitted, setOmitted }), [items, omitted]);
  return (
    <SettingsOutlineContext.Provider value={value}>{children}</SettingsOutlineContext.Provider>
  );
}

/** The sections Settings will render, or null outside Settings. */
export function useSettingsOutline() {
  const context = useContext(SettingsOutlineContext);
  return useMemo(
    () =>
      context
        ? { items: context.items.filter(({ id }) => !context.omitted[id]) }
        : null,
    [context],
  );
}

/** Removes these sections from the outline while the calling component is mounted. */
export function useOmitSettingsOutline(ids: readonly string[]) {
  const setOmitted = useContext(SettingsOutlineContext)?.setOmitted;
  const key = ids.join(" ");
  useEffect(() => {
    if (!key || !setOmitted) return;
    const keys = key.split(" ");
    const change = (delta: 1 | -1) =>
      setOmitted((current) => {
        const next = { ...current };
        for (const id of keys) {
          const count = (next[id] ?? 0) + delta;
          if (count > 0) next[id] = count;
          else delete next[id];
        }
        return next;
      });
    change(1);
    return () => change(-1);
  }, [key, setOmitted]);
}

/** Server-renderable form of `useOmitSettingsOutline`, for error states. */
export function OmitSettingsOutline({ ids }: { ids: readonly string[] }) {
  useOmitSettingsOutline(ids);
  return null;
}
