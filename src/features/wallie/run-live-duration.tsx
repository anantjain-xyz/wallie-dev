"use client";

import { useEffect, useState } from "react";

import { formatDurationMs } from "@/components/insights/format";

/**
 * Elapsed time from `startedAt` for a run that has not finished. Renders the server's value first
 * (from `initialNow`), then advances on the client clock every second.
 */
export function LiveRunDuration({
  startedAt,
  initialNow,
  style,
}: {
  startedAt: string;
  initialNow: string;
  style?: "short" | "precise";
}) {
  const [nowMs, setNowMs] = useState(() => Date.parse(initialNow));
  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, []);
  const startMs = Date.parse(startedAt);
  return (
    <>
      {formatDurationMs(Number.isFinite(startMs) ? Math.max(0, nowMs - startMs) : null, { style })}
    </>
  );
}
