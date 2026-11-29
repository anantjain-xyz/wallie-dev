"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { automationAdmissionControlSchema } from "@/lib/factory-automations/admission-control-contracts";

const responseSchema = z.object({ control: automationAdmissionControlSchema });
type Control = z.infer<typeof automationAdmissionControlSchema>;

function newerControl(current: Control | null, incoming: Control | null) {
  return incoming && (!current || incoming.generation > current.generation) ? incoming : current;
}

export function AutomationAdmissionPanel({
  initial,
  endpoint,
  activeRevision,
  publishedRevision,
  scheduleTimeZone,
  catchUp,
}: {
  initial: Control | null;
  endpoint: string;
  activeRevision: boolean;
  publishedRevision?: number;
  scheduleTimeZone?: string;
  catchUp?: { through: string; occurrenceAt: string | null } | null;
}) {
  const router = useRouter();
  const [control, setControl] = useState(initial);
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const latest = newerControl(control, initial);
  if (latest !== control) setControl(latest);

  async function update() {
    if (!control || !activeRevision || busy.current) return;
    busy.current = true;
    setPending(true);
    setFeedback("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        signal: AbortSignal.timeout(15_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedGeneration: control.generation,
          paused: !control.paused,
          maxConcurrentSessions: control.maxConcurrentSessions,
        }),
      });
      if (response.status === 409) {
        const latest = await fetch(endpoint, {
          cache: "no-store",
          signal: AbortSignal.timeout(8_000),
        });
        if (!latest.ok) throw new Error("Control unavailable");
        const parsed = responseSchema.parse(await latest.json()).control;
        if (parsed.automationId !== control.automationId) throw new Error("Unexpected automation");
        setControl((current) => newerControl(current, parsed));
        setFeedback("The rule changed. Check its current status before trying again.");
        router.refresh();
        return;
      }
      if (!response.ok) throw new Error("Control unavailable");
      const parsed = responseSchema.parse(await response.json()).control;
      if (parsed.automationId !== control.automationId) throw new Error("Unexpected automation");
      setControl((current) => newerControl(current, parsed));
      router.refresh();
    } catch {
      setFeedback("Couldn’t confirm the rule status. Refresh this page before trying again.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (!activeRevision) return null;
  const revisionLabel = publishedRevision
    ? `Published revision ${publishedRevision}`
    : "Published revision";
  const format = (date: string) =>
    new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: scheduleTimeZone,
    }).format(new Date(date));
  if (!control)
    return (
      <p className="text-sm text-danger" role="alert">
        {revisionLabel}: Couldn’t load rule status. Refresh this page to try again.
      </p>
    );
  return (
    <div className="space-y-2 border-t border-border pt-4">
      <p className="text-sm font-medium" role="status">
        {revisionLabel} · {control.paused ? "Paused" : "Enabled"}
      </p>
      <p className="text-xs text-muted">
        Up to {control.maxConcurrentSessions} active{" "}
        {control.maxConcurrentSessions === 1 ? "session" : "sessions"} for this rule.
      </p>
      <div className="space-y-1 text-sm text-muted" id="automation-admission-effect">
        <p>
          {control.paused
            ? "Pending events may be checked again. No session is guaranteed to start."
            : "Existing sessions keep running."}
        </p>
        {control.paused && scheduleTimeZone ? (
          <p>
            {catchUp
              ? catchUp.occurrenceAt
                ? `As of ${format(catchUp.through)} (${scheduleTimeZone}), resuming would queue one missed event for ${format(catchUp.occurrenceAt)}.`
                : `As of ${format(catchUp.through)} (${scheduleTimeZone}), resuming wouldn’t queue a missed event.`
              : "Resuming can queue one missed event from the schedule."}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        className="ui-button"
        aria-describedby="automation-admission-effect"
        onClick={() => void update()}
        disabled={pending}
      >
        <ActionButtonLabel
          idle={control.paused ? "Resume new sessions" : "Pause new sessions"}
          pending={pending}
          pendingLabel={control.paused ? "Resuming…" : "Pausing…"}
        />
      </button>
      {feedback ? (
        <p className="text-sm text-danger" role="alert">
          {feedback}
        </p>
      ) : null}
    </div>
  );
}
