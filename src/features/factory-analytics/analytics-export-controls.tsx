"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { formatUtcDateTime, formatUtcRange } from "@/components/insights/format";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonAnchor } from "@/components/ui/button";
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

type ExportCapture = { receipt: AnalyticsExportReceipt; expired: boolean };
type ExportState = {
  capture: ExportCapture | null;
  snapshotUnavailable: boolean;
  /** The pending request's identity, reused by a retry after an interruption. */
  requestId: string | null;
};

const EMPTY_EXPORT_STATE: ExportState = {
  capture: null,
  snapshotUnavailable: false,
  requestId: null,
};
const exportStates = new Map<string, ExportState>();
const exportListeners = new Set<() => void>();

function subscribeExportState(listener: () => void) {
  exportListeners.add(listener);
  return () => exportListeners.delete(listener);
}

/**
 * Snapshot state shared by every Export control for the same filters: the
 * phone summary row and the page header each mount one, and an evidence view
 * shows only the header's, so a receipt or a retry identity must not belong
 * to one instance.
 */
function useSharedExportState(key: string) {
  const state = useSyncExternalStore(
    subscribeExportState,
    () => exportStates.get(key) ?? EMPTY_EXPORT_STATE,
    () => EMPTY_EXPORT_STATE,
  );
  const update = useCallback(
    (change: (current: ExportState) => Partial<ExportState>) => {
      const current = exportStates.get(key) ?? EMPTY_EXPORT_STATE;
      exportStates.set(key, { ...current, ...change(current) });
      exportListeners.forEach((listener) => listener());
    },
    [key],
  );
  return [state, update] as const;
}

/** Test hook: forget every shared snapshot. */
export function resetAnalyticsExportStateForTests() {
  exportStates.clear();
}

export function AnalyticsExportControls({
  workspaceId,
  factoryId,
  filters,
}: {
  workspaceId: string;
  factoryId: string;
  filters: AnalyticsExportFilters;
}) {
  const [{ capture, snapshotUnavailable, requestId }, update] = useSharedExportState(
    JSON.stringify([workspaceId, factoryId, filters]),
  );
  const setCapture = (capture: ExportCapture) => update(() => ({ capture }));
  const setSnapshotUnavailable = (value: boolean) => update(() => ({ snapshotUnavailable: value }));
  const setRequestId = (value: string | null) => update(() => ({ requestId: value }));
  const [downloading, setDownloading] = useState<AnalyticsExportFormat | null>(null);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  // Unique per instance: phones and wider screens each mount their own Export.
  const headingId = useId();
  const endpoint = factoryAnalyticsExportsPath(workspaceId, factoryId);
  const snapshot = capture?.receipt ?? null;
  const expired = capture?.expired ?? false;

  const action = useApiAction({
    call: async () => {
      const id = requestId ?? crypto.randomUUID();
      setRequestId(id);
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...filters, requestId: id }),
      }).catch(() => {
        throw new Error("Connection interrupted. Retry to recover the export request.");
      });
      if (response.status === 410) setRequestId(null);
      return response;
    },
    onSuccess: (payload) => {
      const receipt = analyticsExportReceiptSchema.safeParse(payload);
      if (!receipt.success)
        throw new Error("Could not read the export receipt. Retry the request.");
      setRequestId(null);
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
        update(({ capture: current }) => ({
          capture:
            current && current.receipt === snapshot ? { ...current, expired: true } : current,
        }));
      },
      Math.max(0, Date.parse(snapshot.expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [snapshot, expired, update]);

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
      <Button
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
      </Button>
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
              <ButtonAnchor
                className="ui-button px-3 py-2 text-sm"
                aria-disabled={downloading !== null || action.isBusy}
                download
                href={download + "?format=" + format}
                key={format}
                onClick={(event) => {
                  event.preventDefault();
                  void downloadSnapshot(format);
                }}
              >
                {downloading === format ? "Downloading…" : "Download " + format.toUpperCase()}
              </ButtonAnchor>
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
    const place = () => {
      // Under reduced motion every property has a very short transition, so without
      // `transition-none` a resize would measure the panel's old width.
      node.style.translate = "";
      const { left, right } = node.getBoundingClientRect();
      const shift = exportPanelShift(left, right, document.documentElement.clientWidth);
      if (shift !== 0) node.style.translate = `${shift}px 0`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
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
      <Button
        aria-controls={panelId}
        aria-expanded={open}
        className="ui-button min-h-9 px-3 py-1.5 text-sm"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        Export
      </Button>
      <div
        className="absolute right-0 z-30 mt-2 w-[min(24rem,calc(100vw-2rem))] rounded-overlay border border-(--glass-edge) bg-(--glass-fill) p-4 shadow-(--shadow-elevated) transition-none backdrop-filter-(--glass-filter)"
        hidden={!open}
        id={panelId}
        ref={panel}
      >
        <AnalyticsExportControls {...props} />
      </div>
    </div>
  );
}
