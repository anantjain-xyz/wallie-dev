import Link from "next/link";

import { workspaceRunDetailPath } from "@/lib/routes";

import type { BenchmarkTaskChoice } from "./suites-data";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

export function BenchmarkTaskSource({
  guardNavigation,
  source,
  workspaceSlug,
}: {
  /** Builds the link's `onNavigate` for its href, so an unsaved-draft guard can hold it. */
  guardNavigation?: (href: string) => (event: { preventDefault: () => void }) => void;
  source: BenchmarkTaskChoice["source"];
  workspaceSlug: string;
}) {
  if (!source) return <span className="text-muted">Source run unavailable</span>;
  const href = workspaceRunDetailPath(workspaceSlug, source.runId, { attempt: source.attempt });
  return (
    <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
      <Link
        className="underline underline-offset-4"
        href={href}
        onNavigate={guardNavigation?.(href)}
      >
        {[source.title, source.stage, source.attempt && `Attempt ${source.attempt}`]
          .filter(Boolean)
          .join(" · ")}
      </Link>
      <p className="type-secondary text-muted">{dateFormat.format(new Date(source.createdAt))}</p>
    </div>
  );
}
