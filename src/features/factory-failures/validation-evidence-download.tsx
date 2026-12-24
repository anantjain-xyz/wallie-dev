"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export function ValidationEvidenceDownload({
  assetBase,
  assetId,
  label,
  report,
}: {
  assetBase: string;
  assetId: string;
  label: string;
  report?: boolean;
}) {
  const [state, setState] = useState<"idle" | "pending" | "error" | "unavailable">("idle");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function download() {
    if (request.current || state === "unavailable") return;
    const controller = new AbortController();
    request.current = controller;
    setState("pending");
    try {
      const response = await fetch(`${assetBase}/${assetId}`, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      if (response.status >= 500 || response.status === 429) throw new Error();
      const filename = `evidence-${assetId}.txt`;
      if (
        !response.ok ||
        response.headers.get("Content-Disposition") !== `attachment; filename="${filename}"`
      ) {
        if (!controller.signal.aborted) setState("unavailable");
        return;
      }
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setState("idle");
    } catch {
      if (!controller.signal.aborted) setState("error");
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return (
    <div>
      <Button
        aria-disabled={state === "pending" || state === "unavailable"}
        aria-label={state === "error" ? `Retry download: ${label}` : undefined}
        className={
          report
            ? "type-secondary bg-transparent break-words text-left underline underline-offset-4 aria-disabled:cursor-not-allowed aria-disabled:text-muted"
            : "ui-button aria-disabled:cursor-not-allowed aria-disabled:text-muted"
        }
        onClick={() => void download()}
        type="button"
      >
        {state === "pending" ? "Downloading…" : state === "error" ? "Retry download" : label}
      </Button>
      {state === "error" || state === "unavailable" ? (
        <p className="type-secondary mt-2 text-muted" role="alert">
          {state === "unavailable"
            ? "This file is unavailable. You can still review the check and other evidence."
            : "Couldn’t download this file."}
        </p>
      ) : null}
    </div>
  );
}
