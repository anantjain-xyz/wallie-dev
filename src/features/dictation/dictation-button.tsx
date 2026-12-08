"use client";

import { useEffect, useId } from "react";

import { MicIcon } from "@/components/shared/icons/mic-icon";
import { Spinner } from "@/components/shared/spinner";
import { useDictationAvailability } from "@/components/dictation/dictation-availability-context";
import { useDictation } from "@/features/dictation/use-dictation";
import { cn } from "@/lib/utils";

export type DictationButtonProps = {
  /** Set false to cancel any active recording, e.g. when a sheet closes. */
  active?: boolean;
  className?: string;
  disabled?: boolean;
  /** Test override; defaults to the workspace context. */
  enabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onTranscript: (text: string) => void;
  /** Test override; defaults to the active workspace from context. */
  workspaceId?: string;
};

function formatElapsed(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function RecordingWaveform({ levels }: { levels: number[] }) {
  return (
    <span
      aria-hidden="true"
      className="flex h-4 items-center gap-px text-danger"
      data-dictation-waveform=""
    >
      {levels.map((level, index) => (
        <span
          className="w-0.5 rounded-full bg-current transition-[height] duration-75 ease-out"
          data-dictation-bar=""
          key={index}
          style={{ height: `${Math.max(15, Math.round(level * 100))}%` }}
        />
      ))}
    </span>
  );
}

/**
 * Record-then-transcribe control for composer surfaces. Renders nothing when
 * dictation is unconfigured or the browser lacks MediaRecorder support, so
 * callers can place it unconditionally.
 */
export function DictationButton({
  active,
  className,
  disabled = false,
  enabled,
  onBusyChange,
  onTranscript,
  workspaceId,
}: DictationButtonProps) {
  const availability = useDictationAvailability();
  const resolvedEnabled = enabled ?? availability.enabled;
  const resolvedWorkspaceId = workspaceId ?? availability.workspaceId;
  const statusId = useId();
  const { cancel, clearError, elapsedSeconds, error, levels, start, state, stop, supported } =
    useDictation({
      onBusyChange,
      onTranscript,
      workspaceId: resolvedWorkspaceId,
    });

  useEffect(() => {
    if (active === false) cancel();
  }, [active, cancel]);

  if (!resolvedEnabled || !resolvedWorkspaceId || !supported) {
    return null;
  }

  const busy = state === "requesting" || state === "transcribing";

  return (
    <div className={cn("min-w-0", className)} data-dictation-state={state}>
      <div className="flex flex-wrap items-center gap-1">
        <span aria-live="polite" className="sr-only" id={statusId}>
          {state === "requesting"
            ? "Starting dictation"
            : state === "recording"
              ? `Recording, ${formatElapsed(elapsedSeconds)} elapsed`
              : state === "transcribing"
                ? "Transcribing recording"
                : ""}
        </span>
        {state === "recording" ? (
          <>
            <span className="inline-flex items-center gap-1.5 ps-1">
              <RecordingWaveform levels={levels} />
              <span aria-hidden="true" className="text-xs font-medium tabular-nums text-danger">
                {formatElapsed(elapsedSeconds)}
              </span>
            </span>
            <button className="ui-composer-action ui-touch-target" onClick={stop} type="button">
              Stop
            </button>
            <button
              aria-label="Cancel dictation"
              className="ui-composer-action ui-touch-target"
              onClick={cancel}
              type="button"
            >
              Cancel
            </button>
          </>
        ) : (
          <button
            aria-busy={busy}
            aria-describedby={statusId}
            className="ui-composer-action ui-touch-target"
            disabled={disabled || busy}
            onClick={() => {
              clearError();
              start();
            }}
            type="button"
          >
            {busy ? <Spinner /> : <MicIcon />}
            {state === "requesting"
              ? "Starting…"
              : state === "transcribing"
                ? "Transcribing…"
                : "Dictate"}
          </button>
        )}
      </div>
      {error ? (
        <p className="mt-1 text-xs text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
