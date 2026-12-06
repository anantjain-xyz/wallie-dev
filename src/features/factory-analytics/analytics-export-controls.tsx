"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { formatUtcDateTime, formatUtcRange } from "@/components/insights/format";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";

import {
  type AnalyticsExportFilters,
  type AnalyticsExportFormat,
  type AnalyticsExportReceipt,
  analyticsExportReceiptSchema,
  factoryAnalyticsExportsPath,
} from "./analytics-export-contracts";

export function AnalyticsExportControls({
  workspaceId,
  factoryId,
  filters,
}: {
  workspaceId: string;
  factoryId: string;
  filters: AnalyticsExportFilters;
}) {
  const [capture, setCapture] = useState<{
    receipt: AnalyticsExportReceipt;
    expired: boolean;
  } | null>(null);
  const [snapshotUnavailable, setSnapshotUnavailable] = useState(false);
  const [downloading, setDownloading] = useState<AnalyticsExportFormat | null>(null);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const requestId = useRef<string | null>(null);
  // Unique per instance: phones and wider screens each mount their own Export.
  const headingId = useId();
  const endpoint = factoryAnalyticsExportsPath(workspaceId, factoryId);
  const snapshot = capture?.receipt ?? null;
  const expired = capture?.expired ?? false;

  const action = useApiAction({
    call: async () => {
      const id = requestId.current ?? crypto.randomUUID();
      requestId.current = id;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...filters, requestId: id }),
      }).catch(() => {
        throw new Error("Connection interrupted. Retry to recover the export request.");
      });
      if (response.status === 410) requestId.current = null;
      return response;
    },
    onSuccess: (payload) => {
      const receipt = analyticsExportReceiptSchema.safeParse(payload);
      if (!receipt.success)
        throw new Error("Could not read the export receipt. Retry the request.");
      requestId.current = null;
      setCapture({
        receipt: receipt.data,
        expired: Date.parse(receipt.data.expiresAt) <= Date.now(),
      });
      setSnapshotUnavailable(false);
    },
    errorText: "Could not create the analytics export.",
    setFlashMessage: setMessage,
  });

  useEffect(() => {
    if (!snapshot || expired) return;
    const timer = window.setTimeout(
      () => {
        setCapture((current) =>
          current && current.receipt === snapshot ? { ...current, expired: true } : current,
        );
      },
      Math.max(0, Date.parse(snapshot.expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [snapshot, expired]);

  const download = snapshot ? endpoint + "/" + encodeURIComponent(snapshot.id) : null;
  async function downloadSnapshot(format: AnalyticsExportFormat) {
    if (!snapshot || !download || downloading || action.isBusy) return;
    if (Date.parse(snapshot.expiresAt) <= Date.now()) {
      setCapture({ receipt: snapshot, expired: true });
      return;
    }
    setDownloading(format);
    setMessage(null);
    let objectUrl: string | undefined;
    try {
      const response = await fetch(download + "?format=" + format, { cache: "no-store" });
      if (response.redirected || [401, 403, 404, 410].includes(response.status)) {
        setSnapshotUnavailable(true);
        setMessage({
          kind: "error",
          text: "This snapshot is no longer available. Check your access or create a new snapshot.",
        });
        return;
      }
      if (response.status === 422 && format === "csv") {
        setMessage({
          kind: "error",
          text: "This snapshot is too large for CSV. Download JSON instead.",
        });
        return;
      }
      if (!response.ok || !response.headers.get("Content-Disposition")?.startsWith("attachment;")) {
        throw new Error("Download unavailable");
      }
      objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = "wallie-analytics-" + snapshot.id + "." + format;
      link.click();
    } catch {
      setMessage({
        kind: "error",
        text: "Could not download this snapshot. Try downloading again.",
      });
    } finally {
      const url = objectUrl;
      if (url) window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      setDownloading(null);
    }
  }

  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-3">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold text-foreground" id={headingId}>
          Export analytics
        </h2>
        <p className="type-secondary text-muted">
          Creates one snapshot of the outcomes for these filters, then offers CSV and JSON. Scorer
          verdicts and the routing change under test aren’t included.
        </p>
        <p className="text-xs text-muted">
          {formatUtcRange(filters.from, filters.to, { endExclusive: true })} ·{" "}
          {filters.compare ? "Includes the previous period" : "This period only"}
        </p>
      </div>
      <button
        className="ui-button min-h-9 px-3 py-1.5 text-sm"
        disabled={action.isBusy || downloading !== null}
        onClick={() => {
          setMessage(null);
          void action.run();
        }}
        type="button"
      >
        <ActionButtonLabel
          idle={expired || snapshotUnavailable ? "Create new snapshot" : "Create snapshot"}
          pending={action.isBusy}
          pendingLabel="Creating snapshot…"
        />
      </button>
      <InlineActionMessage message={message} />
      {snapshot && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3">
          <p className="type-secondary text-muted" role="status">
            {expired ? "Snapshot expired. " : "Captured "}
            {!expired && (
              <>
                <time dateTime={snapshot.createdAt}>{formatUtcDateTime(snapshot.createdAt)}</time>.
                Expires{" "}
                <time dateTime={snapshot.expiresAt}>{formatUtcDateTime(snapshot.expiresAt)}</time>.
              </>
            )}
          </p>
          {!expired &&
            !snapshotUnavailable &&
            (["csv", "json"] as const).map((format) => (
              <a
                className="ui-button px-3 py-2 text-sm"
                aria-disabled={downloading !== null || action.isBusy}
                href={download + "?format=" + format}
                key={format}
                onClick={(event) => {
                  event.preventDefault();
                  void downloadSnapshot(format);
                }}
              >
                {downloading === format ? "Downloading…" : "Download " + format.toUpperCase()}
              </a>
            ))}
        </div>
      )}
    </section>
  );
}

const EXPORT_PANEL_VIEWPORT_MARGIN = 16;

/**
 * Horizontal offset that keeps the right-anchored panel inside the viewport.
 * On a phone the Export button can sit at the left of the header, where a
 * right-anchored panel would open mostly off-screen.
 */
export function exportPanelShift(
  left: number,
  right: number,
  viewportWidth: number,
  margin = EXPORT_PANEL_VIEWPORT_MARGIN,
): number {
  if (left < margin) return margin - left;
  if (right > viewportWidth - margin)
    return Math.max(margin - left, viewportWidth - margin - right);
  return 0;
}

/**
 * The header's one action. The panel stays mounted while closed so a created
 * snapshot and its download links survive closing and reopening it.
 */
export function AnalyticsExportMenu(props: Parameters<typeof AnalyticsExportControls>[0]) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!open || !node) return;
    node.style.translate = "";
    const { left, right } = node.getBoundingClientRect();
    const shift = exportPanelShift(left, right, document.documentElement.clientWidth);
    if (shift !== 0) node.style.translate = `${shift}px 0`;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  return (
    <div
      className="relative"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          setOpen(false);
          root.current?.querySelector<HTMLButtonElement>("button[aria-controls]")?.focus();
        }
      }}
      ref={root}
    >
      <button
        aria-controls={panelId}
        aria-expanded={open}
        className="ui-button min-h-9 px-3 py-1.5 text-sm"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        Export
      </button>
      <div
        className="absolute right-0 z-30 mt-2 w-[min(24rem,calc(100vw-2rem))] rounded-[6px] border border-border bg-sheet p-4 shadow-lg"
        hidden={!open}
        id={panelId}
        ref={panel}
      >
        <AnalyticsExportControls {...props} />
      </div>
    </div>
  );
}
