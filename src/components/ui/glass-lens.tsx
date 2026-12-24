"use client";

import { useLinkStatus } from "next/link";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import { useGlassKit } from "@/components/ui/glass";

/**
 * The glass that slides from one option to the next when `value` changes. Render it as the first
 * child of a `ui-segmented` track whose chosen option holds a `<span data-glass-highlight="" />`:
 * that CSS pill is the whole look until the glass loads and wherever it cannot draw. Options with
 * `role="radio"` or `role="tab"` can also be pressed and dragged; links and toggle buttons keep
 * their own semantics and only slide.
 */
export function GlassLens({ value }: { value: string }) {
  const kit = useGlassKit();
  return kit ? <kit.GlassLens surface="liquid" value={value} /> : null;
}

const PendingLink = createContext<{
  pending: string | null;
  setPending: Dispatch<SetStateAction<string | null>>;
} | null>(null);

/**
 * A `GlassLens` for a track of links. A new page often replaces the row it was opened from, which
 * would leave the lens nothing to slide along, so it leaves for the clicked link while that loads.
 */
export function LinkLens({ children, value }: { children: ReactNode; value: string }) {
  const [pending, setPending] = useState<string | null>(null);
  const context = useMemo(() => ({ pending, setPending }), [pending]);
  return (
    <PendingLink value={context}>
      <GlassLens value={pending ?? value} />
      {children}
    </PendingLink>
  );
}

/** The highlight of one option in a `LinkLens`; inside its link, which it asks whether it is loading. */
export function LinkHighlight({ current }: { current: boolean }) {
  const id = useId();
  const { pending: loading } = useLinkStatus();
  const lens = useContext(PendingLink);
  const setPending = lens?.setPending;
  useEffect(() => {
    if (!loading || !setPending) return;
    setPending(id);
    return () => setPending((shown) => (shown === id ? null : shown));
  }, [id, loading, setPending]);
  const shown = lens?.pending ? lens.pending === id : current;
  return shown ? <span data-glass-highlight="" /> : null;
}
