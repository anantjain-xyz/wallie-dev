"use client";

import { useEffect, useId, useRef, useState } from "react";

import { useOptionalLiveRegion } from "@/components/ui/live-region";
import { cn } from "@/lib/utils";

import {
  BOT_BRIEF_LIMITS,
  botBriefsApiPath,
  botBriefsErrorCopy,
  botBriefsErrorFromResponse,
  type BotBriefsErrorCode,
  type BotBriefsPayload,
  type BotBriefsSaved,
} from "./bot-briefs-contracts";

export type BotBriefsLoad =
  | { phase: "loading" }
  | { phase: "failed"; error: BotBriefsErrorCode }
  | { phase: "ready"; briefs: BotBriefsPayload };

/**
 * The Briefs section of the default bot's settings dialog
 * (docs/architecture/bots.md, "Briefs"). Off by default. Reads the switch each
 * time the dialog opens and changes it through `set_bot_briefs`, guarded by
 * the revision it read. Only the default bot has it; the dialog does not
 * mount it for any other bot.
 */
export function BotBriefsSection({
  botId,
  botName,
  className,
}: {
  botId: string;
  botName: string;
  className?: string;
}) {
  const [loaded, setLoaded] = useState<BotBriefsLoad>({ phase: "loading" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<BotBriefsErrorCode | null>(null);
  const loadRef = useRef<AbortController | null>(null);
  const { announce } = useOptionalLiveRegion();

  async function load() {
    loadRef.current?.abort();
    const controller = new AbortController();
    loadRef.current = controller;
    setLoaded((current) => (current.phase === "ready" ? current : { phase: "loading" }));
    try {
      const response = await fetch(botBriefsApiPath(botId), {
        cache: "no-store",
        signal: controller.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setLoaded({ phase: "failed", error: botBriefsErrorFromResponse(response.status, body) });
        return;
      }
      setLoaded({ phase: "ready", briefs: body as BotBriefsPayload });
    } catch {
      if (!controller.signal.aborted) setLoaded({ phase: "failed", error: "network" });
    }
  }

  const loadOnMount = useRef(load);
  useEffect(() => {
    loadOnMount.current = load;
  });
  useEffect(() => {
    void loadOnMount.current();
    return () => loadRef.current?.abort();
  }, []);

  async function change(enabled: boolean) {
    if (saving || loaded.phase !== "ready") return;
    const before = loaded.briefs;
    setSaving(true);
    setSaveError(null);
    try {
      const response = await fetch(botBriefsApiPath(botId), {
        body: JSON.stringify({ enabled, expectedRevision: before.revision }),
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const error = botBriefsErrorFromResponse(response.status, body);
        setSaveError(error);
        announce(botBriefsErrorCopy(error));
        // Another tab changed it: show what is stored now.
        if (error === "stale") void load();
        return;
      }
      const saved = body as BotBriefsSaved;
      setLoaded({
        phase: "ready",
        briefs: { ...before, enabled: saved.enabled, revision: saved.revision },
      });
      announce(
        saved.enabled
          ? `Briefs on. ${botName} writes one when a session needs you.`
          : "Briefs off. Session notices still arrive.",
      );
    } catch {
      setSaveError("network");
      announce(botBriefsErrorCopy("network"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <BotBriefsPanel
      botName={botName}
      className={className}
      loaded={loaded}
      onChange={(enabled) => void change(enabled)}
      onReload={() => void load()}
      saveError={saveError}
      saving={saving}
    />
  );
}

/**
 * The Briefs section as the dialog shows it. Pure: `BotBriefsSection` owns the
 * requests; the `/dev/bots` fixtures render this directly.
 */
export function BotBriefsPanel({
  botName,
  className,
  loaded,
  onChange,
  onReload,
  saveError,
  saving,
}: {
  botName: string;
  className?: string;
  loaded: BotBriefsLoad;
  onChange: (enabled: boolean) => void;
  onReload: () => void;
  saveError: BotBriefsErrorCode | null;
  saving: boolean;
}) {
  const headingId = useId();
  const switchId = useId();
  const descriptionId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={cn("space-y-3", className)}
      data-bot-briefs-section=""
    >
      <h3 className="text-sm font-semibold text-foreground" id={headingId}>
        Briefs
      </h3>
      {loaded.phase === "loading" ? (
        <p aria-busy="true" className="text-sm text-muted" role="status">
          Loading…
        </p>
      ) : loaded.phase === "failed" ? (
        <div className="space-y-3">
          <p className="text-sm text-foreground" role="alert">
            Couldn’t load this setting. {botBriefsErrorCopy(loaded.error)}
          </p>
          <button
            className="text-sm text-accent underline underline-offset-2"
            onClick={onReload}
            type="button"
          >
            Try again
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <label className="flex min-h-9 w-fit items-center gap-2 text-sm" htmlFor={switchId}>
            <input
              aria-describedby={descriptionId}
              checked={loaded.briefs.enabled}
              className="size-4 shrink-0 accent-accent"
              disabled={saving}
              id={switchId}
              onChange={(event) => onChange(event.currentTarget.checked)}
              role="switch"
              type="checkbox"
            />
            <span className="font-medium text-foreground">Brief me when a session needs me</span>
          </label>
          <p className="text-sm leading-6 text-muted" id={descriptionId}>
            When one of your sessions is ready for review, asks a question or has a failed run,{" "}
            {botName} reads it and writes a short brief in this chat, under the notice. A brief only
            reads: it never approves, answers or retries anything. Briefs use the workspace’s
            OpenRouter key and count toward your spend limits, at most{" "}
            {BOT_BRIEF_LIMITS.perBotRollingDay} a day.
          </p>
          <p className="text-xs text-muted" data-bot-briefs-last-day="">
            {loaded.briefs.lastDay.queued} of {loaded.briefs.lastDay.cap} briefs in the last 24
            hours.
          </p>
          {saving ? (
            <p className="text-xs text-muted" role="status">
              Saving…
            </p>
          ) : saveError ? (
            <p className="text-sm text-danger" role="alert">
              {botBriefsErrorCopy(saveError)}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
