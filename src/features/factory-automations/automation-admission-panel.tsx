"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { Status } from "@/components/ui/status";
import { automationAdmissionControlSchema } from "@/lib/factory-automations/admission-control-contracts";

import { automationStatuses } from "./automation-labels";
import type { AutomationScheduleEvidence } from "./automation-schedule-preview";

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
  lastResume,
  schedule,
}: {
  initial: Control | null;
  endpoint: string;
  activeRevision: boolean;
  publishedRevision?: number;
  scheduleTimeZone?: string;
  catchUp?: { through: string; occurrenceAt: string | null } | null;
  lastResume?: { through: string; occurrenceAt: string | null } | null;
  /**
   * Schedule evidence still loading. The control renders without waiting for it;
   * the catch-up and last-resume lines fill in when it arrives.
   */
  schedule?: Promise<AutomationScheduleEvidence> | null;
}) {
  const router = useRouter();
  const [control, setControl] = useState(initial);
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [loaded, setLoaded] = useState<{
    source: Promise<AutomationScheduleEvidence>;
    catchUp: ScheduleEvent;
    lastResume: ScheduleEvent;
  } | null>(null);

  // The control never waits for schedule evidence; its lines fill in when it arrives.
  useEffect(() => {
    if (!schedule) return;
    let current = true;
    void schedule.then((preview) => {
      if (current && preview?.available)
        setLoaded({ source: schedule, catchUp: preview.catchUp, lastResume: preview.lastResume });
    });
    return () => {
      current = false;
    };
  }, [schedule]);
  // A refresh after Pause or Resume passes new evidence to load. What the earlier
  // one said no longer describes this status, so it is not shown in the meantime.
  const evidence = loaded?.source === schedule ? loaded : null;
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
        setFeedback("The automation changed. Check its current status before trying again.");
        router.refresh();
        return;
      }
      if (!response.ok) throw new Error("Control unavailable");
      const parsed = responseSchema.parse(await response.json()).control;
      if (parsed.automationId !== control.automationId) throw new Error("Unexpected automation");
      setControl((current) => newerControl(current, parsed));
      router.refresh();
    } catch {
      setFeedback("Couldn’t confirm the automation status. Refresh this page before trying again.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (!activeRevision) return null;
  const revisionLabel = publishedRevision
    ? `Published revision ${publishedRevision}`
    : "Published revision";
  if (!control)
    return (
      <p className="ui-sheet p-4 text-sm text-danger sm:p-5" role="alert">
        {revisionLabel}: Couldn’t load automation status. Refresh this page to try again.
      </p>
    );
  const status = control.paused ? automationStatuses.paused : automationStatuses.enabled;
  return (
    <div className="ui-sheet min-w-0 space-y-3 p-4 sm:p-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <p className="flex flex-wrap items-center gap-2" role="status">
            <span className="font-medium text-foreground">{revisionLabel}</span>{" "}
            <Status compact label={status.label} value={status.value} />
          </p>
          <div
            className="type-secondary max-w-[65ch] space-y-1 text-muted"
            id="automation-admission-effect"
          >
            <p>
              Up to {control.maxConcurrentSessions} active{" "}
              {control.maxConcurrentSessions === 1 ? "session" : "sessions"} for this automation.{" "}
              <span>
                {control.paused
                  ? "Pending events may be checked again. No session is guaranteed to start."
                  : "Existing sessions keep running when you pause."}
              </span>
            </p>
            {scheduleTimeZone ? (
              <ScheduleLines
                catchUp={evidence ? evidence.catchUp : catchUp}
                lastResume={evidence ? evidence.lastResume : lastResume}
                paused={control.paused}
                timeZone={scheduleTimeZone}
              />
            ) : null}
          </div>
        </div>
        <Button
          type="button"
          className="ui-button shrink-0"
          aria-describedby="automation-admission-effect"
          onClick={() => void update()}
          disabled={pending}
        >
          <ActionButtonLabel
            idle={control.paused ? "Resume new sessions" : "Pause new sessions"}
            pending={pending}
            pendingLabel={control.paused ? "Resuming…" : "Pausing…"}
          />
        </Button>
      </div>
      {feedback ? (
        <p className="text-sm text-danger" role="alert">
          {feedback}
        </p>
      ) : null}
    </div>
  );
}

type ScheduleEvent = { through: string; occurrenceAt: string | null } | null | undefined;

function ScheduleLines({
  catchUp,
  lastResume,
  paused,
  timeZone,
}: {
  catchUp?: ScheduleEvent;
  lastResume?: ScheduleEvent;
  paused: boolean;
  timeZone: string;
}) {
  const format = (date: string) =>
    new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(date));
  return (
    <>
      {paused ? (
        <p>
          {catchUp
            ? catchUp.occurrenceAt
              ? `As of ${format(catchUp.through)} (${timeZone}), resuming would queue one missed event for ${format(catchUp.occurrenceAt)}.`
              : `As of ${format(catchUp.through)} (${timeZone}), resuming wouldn’t queue a missed event.`
            : "Resuming can queue one missed event from the schedule."}
        </p>
      ) : null}
      {lastResume ? (
        <p>
          {lastResume.occurrenceAt
            ? `Last resumed ${format(lastResume.through)} (${timeZone}) and queued one missed event for ${format(lastResume.occurrenceAt)}.`
            : `Last resumed ${format(lastResume.through)} (${timeZone}). No missed event was queued.`}
        </p>
      ) : null}
    </>
  );
}
