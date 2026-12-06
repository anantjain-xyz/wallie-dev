"use client";

import { useEffect, useState } from "react";

import { TimeDisplay } from "@/components/shared/time-display";

export type SessionStageFeedbackEntry = {
  createdAt: string;
  text: string;
  version: number;
};

export function parseLatestFeedback(value: unknown): SessionStageFeedbackEntry | null {
  if (!value || typeof value !== "object" || !("latestFeedback" in value)) return null;
  const feedback = (value as { latestFeedback: unknown }).latestFeedback;
  if (!feedback || typeof feedback !== "object") return null;
  const { createdAt, text, version } = feedback as Record<string, unknown>;
  return typeof createdAt === "string" &&
    typeof text === "string" &&
    text.trim() &&
    typeof version === "number"
    ? { createdAt, text, version }
    : null;
}

/** The reviewer's newest request for changes on this stage, quoted where the page starts. */
export function SessionStageFeedback({
  initialNow,
  refreshKey,
  sessionId,
  stageName,
  stageSlug,
}: {
  initialNow: string;
  /** Changes when a new rejection may have been recorded. */
  refreshKey: string;
  sessionId: string;
  stageName: string;
  stageSlug: string;
}) {
  const requestKey = `${sessionId}:${stageSlug}:${refreshKey}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    feedback: SessionStageFeedbackEntry | null;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/sessions/${sessionId}/artifacts?stage=${encodeURIComponent(stageSlug)}`, {
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: unknown) => setLoaded({ key: requestKey, feedback: parseLatestFeedback(body) }))
      .catch(() => {
        // Feedback is supplementary; the version history still records the rejection.
      });
    return () => controller.abort();
  }, [requestKey, sessionId, stageSlug]);

  const feedback = loaded?.key === requestKey ? loaded.feedback : null;
  if (!feedback) return null;
  return (
    <figure className="mt-3 min-w-0 border-l-2 border-warning pl-3">
      <figcaption className="type-label text-muted">
        Feedback on {stageName} v{feedback.version} ·{" "}
        <TimeDisplay absoluteStyle="short" initialNow={initialNow} value={feedback.createdAt} />
      </figcaption>
      <blockquote className="mt-1 whitespace-pre-wrap break-words type-body text-foreground [overflow-wrap:anywhere]">
        {feedback.text}
      </blockquote>
    </figure>
  );
}
