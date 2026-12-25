"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type MouseEventHandler, type ReactNode } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonAnchor } from "@/components/ui/button";
import { ContentSection } from "@/components/ui/page-sections";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { type FlashMessage } from "@/features/settings/settings-types";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  benchmarkComparisonExportReceiptSchema,
  type BenchmarkComparisonExportReceipt,
} from "@/lib/factory-benchmarks/comparison-contracts";

const dateTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});
const count = new Intl.NumberFormat("en-US");

function ExportParts({
  guardExpiry,
  href,
  pages,
  kind,
}: {
  guardExpiry: MouseEventHandler<HTMLAnchorElement>;
  href: string;
  pages: number;
  kind: "trials" | "configurations";
}) {
  const [showParts, setShowParts] = useState(false);
  const { label, partLabel, segment } =
    kind === "trials"
      ? { label: "Trial rows", partLabel: "trial", segment: "parts" }
      : { label: "Configuration rows", partLabel: "configuration", segment: "candidate-parts" };
  return (
    <details className="ui-sheet" onToggle={(event) => setShowParts(event.currentTarget.open)}>
      <summary className="type-label cursor-pointer px-3 py-2 focus-visible:-outline-offset-2!">
        {label} · {count.format(pages)} {pages === 1 ? "part" : "parts"}
      </summary>
      {showParts ? (
        <ul className="flex flex-wrap gap-2 px-3 pb-3">
          {Array.from({ length: pages }, (_, index) => {
            const ordinal = index + 1;
            return (
              <li key={ordinal}>
                <ButtonAnchor
                  className="ui-button"
                  download
                  href={`${href}/${segment}/${ordinal}`}
                  onClick={guardExpiry}
                >
                  Download {partLabel} part {ordinal}
                </ButtonAnchor>
              </li>
            );
          })}
        </ul>
      ) : null}
    </details>
  );
}

function ExportEntry({
  endpoint,
  initialNow,
  receipt,
}: {
  endpoint: string;
  initialNow: string;
  receipt: BenchmarkComparisonExportReceipt;
}) {
  const [timedOut, setTimedOut] = useState(false);
  const clientDeadline = useRef(Infinity);
  const remaining = Date.parse(receipt.expiresAt) - Date.parse(initialNow);
  const expired = timedOut || remaining <= 0;
  const href = `${endpoint}/${encodeURIComponent(receipt.exportId)}`;
  const capturedAt = dateTime.format(new Date(receipt.capturedAt));
  useEffect(() => {
    if (expired) return;
    clientDeadline.current = performance.now() + remaining;
    const timer = window.setTimeout(() => setTimedOut(true), remaining);
    return () => window.clearTimeout(timer);
  }, [expired, remaining]);

  const guardExpiry: MouseEventHandler<HTMLAnchorElement> = (event) => {
    if (!expired && performance.now() < clientDeadline.current) return;
    event.preventDefault();
    setTimedOut(true);
  };

  return (
    <li className="space-y-3 px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="type-label">
            <time dateTime={receipt.capturedAt}>{capturedAt} UTC</time>
          </p>
          <p className="type-secondary text-muted" aria-live="polite">
            {count.format(receipt.trialCount)} {receipt.trialCount === 1 ? "trial" : "trials"} ·{" "}
            {expired ? "Expired" : "Expires"}{" "}
            <time dateTime={receipt.expiresAt}>
              {dateTime.format(new Date(receipt.expiresAt))} UTC
            </time>
          </p>
        </div>
        {!expired ? (
          <ButtonAnchor
            className="ui-button"
            download
            href={href}
            aria-label={`Download manifest of the snapshot taken ${capturedAt} UTC`}
            onClick={guardExpiry}
          >
            Download manifest
          </ButtonAnchor>
        ) : null}
      </div>
      {expired ? (
        <p className="type-secondary text-muted">
          Create a new snapshot to download these results.
        </p>
      ) : (
        <>
          <ExportParts
            guardExpiry={guardExpiry}
            href={href}
            pages={receipt.pageCount}
            kind="trials"
          />
          <ExportParts
            guardExpiry={guardExpiry}
            href={href}
            pages={receipt.candidatePageCount}
            kind="configurations"
          />
        </>
      )}
    </li>
  );
}

export function BenchmarkComparisonExports({
  details,
  endpoint,
  initialNow,
  initialReceipts,
  pagination,
}: {
  /** The frozen inputs and cost, rendered on the server beside the snapshots. */
  details?: ReactNode;
  endpoint: string;
  initialNow: string;
  initialReceipts: BenchmarkComparisonExportReceipt[];
  pagination?: ReactNode;
}) {
  const router = useRouter();
  const [created, setCreated] = useState<{
    receipt: BenchmarkComparisonExportReceipt;
    /** The server's time when the receipt arrived. */
    receivedAt: string;
  } | null>(null);
  const loaded = useRef({ serverTime: 0, clientTime: 0 });
  useEffect(() => {
    loaded.current = { serverTime: Date.parse(initialNow), clientTime: performance.now() };
  }, [initialNow]);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [needsReplay, setNeedsReplay] = useState(false);
  const requestId = useRef<string | null>(null);
  const action = useApiAction({
    call: async () => {
      const id = requestId.current ?? crypto.randomUUID();
      requestId.current = id;
      setNeedsReplay(true);
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: id }),
      }).catch(() => {
        throw new Error("Couldn’t confirm the snapshot was saved. Retry the same request.");
      });
      if (response.status >= 500) {
        throw new Error("Couldn’t confirm the snapshot was saved. Retry the same request.");
      }
      if (response.status === 410) {
        requestId.current = null;
        setNeedsReplay(false);
      }
      return response;
    },
    onSuccess: (payload) => {
      const parsed = benchmarkComparisonExportReceiptSchema.safeParse(payload);
      if (!parsed.success)
        throw new Error("Couldn’t confirm the snapshot was saved. Retry the same request.");
      requestId.current = null;
      setNeedsReplay(false);
      const { serverTime, clientTime } = loaded.current;
      setCreated({
        receipt: parsed.data,
        receivedAt: new Date(serverTime + performance.now() - clientTime).toISOString(),
      });
      router.refresh();
    },
    errorText: "Could not create the snapshot.",
    successText: "Snapshot saved.",
    setFlashMessage: setMessage,
  });
  const receipts = created
    ? [
        created.receipt,
        ...initialReceipts.filter(({ exportId }) => exportId !== created.receipt.exportId),
      ]
    : initialReceipts;
  return (
    <ContentSection
      actions={
        <Button
          className="ui-button"
          disabled={action.isBusy}
          onClick={() => {
            setMessage(null);
            void action.run();
          }}
          type="button"
        >
          <ActionButtonLabel
            idle={needsReplay ? "Retry snapshot request" : "Create snapshot"}
            pending={action.isBusy}
            pendingLabel="Saving snapshot…"
          />
        </Button>
      }
      description="What was frozen, what it cost to run, and a snapshot you can hand to someone else."
      headingId="result-exports-heading"
      id="result-exports"
      title="Run details and exports"
    >
      <div className="ui-sheet min-w-0">
        <div
          className={
            details
              ? "grid min-w-0 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0"
              : "min-w-0"
          }
        >
          {details}
          <div className="min-w-0">
            <h3 className="type-label px-4 pt-4 sm:px-5 sm:pt-5">Snapshots</h3>
            {message ? (
              <div className="px-4 pt-3 sm:px-5">
                <InlineActionMessage message={message} />
              </div>
            ) : null}
            {receipts.length ? (
              <ul className="divide-y divide-border" aria-label="Snapshots">
                {receipts.map((receipt) => (
                  <ExportEntry
                    key={receipt.exportId}
                    endpoint={endpoint}
                    initialNow={receipt === created?.receipt ? created.receivedAt : initialNow}
                    receipt={receipt}
                  />
                ))}
              </ul>
            ) : (
              <p className="type-secondary px-4 py-3 text-muted sm:px-5">
                No snapshots yet. A snapshot saves the trial rows, the configuration rows and the
                totals as they are now, so you can hand them to someone else.
              </p>
            )}
            {pagination}
          </div>
        </div>
      </div>
    </ContentSection>
  );
}
