"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { useRealtimeRecovery } from "@/features/wallie/realtime-recovery-context";
import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";

import { sessionPrMergeStatusSchema, type SessionPrMergeStatus } from "./pr-merge-status";

type PublicConfig = ReturnType<typeof useSupabasePublicConfig>;

/** A missing or unreadable answer is null: the view shows nothing rather than a guess. */
async function readSessionPrMergeStatus(
  config: PublicConfig,
  sessionId: string,
): Promise<SessionPrMergeStatus | null> {
  if (!config) return null;
  try {
    const supabase = await loadSupabaseBrowserClient(config);
    const { data, error } = await supabase.rpc("session_pr_merge_status", {
      p_session_id: sessionId,
    });
    const parsed = sessionPrMergeStatusSchema.safeParse(data);
    return !error && parsed.success ? parsed.data : null;
  } catch {
    // intentional: the merge status is informational; approval and the drain never depend on it.
    return null;
  }
}

/**
 * Whether approving the current stage merges the session's PR, and the latest
 * merge request. Read through RLS; re-read when the merge request, the
 * session's PR sync or a merge-on-approval setting the user can read changes,
 * or when `revalidateKey` (the session's stage and phase) moves.
 */
export function useSessionPrMerge(sessionId: string | undefined, revalidateKey: string) {
  const config = useSupabasePublicConfig();
  const { recovery } = useRealtimeRecovery();
  const [value, setValue] = useState<{ sessionId: string; status: SessionPrMergeStatus } | null>(
    null,
  );
  const sequence = useRef(0);

  const load = useCallback(async () => {
    if (!sessionId) return;
    const request = ++sequence.current;
    const status = await readSessionPrMergeStatus(config, sessionId);
    if (request === sequence.current) setValue(status ? { sessionId, status } : null);
  }, [config, sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    const request = ++sequence.current;
    void readSessionPrMergeStatus(config, sessionId).then((status) => {
      if (request === sequence.current) setValue(status ? { sessionId, status } : null);
    });
    return () => {
      sequence.current += 1;
    };
  }, [config, revalidateKey, sessionId]);

  useEffect(() => {
    if (!config || !sessionId) return;
    return recovery.register({
      key: `pr-merge:${sessionId}`,
      role: "session",
      required: false,
      refresh: load,
      subscribe: (onStatus, isCurrent) =>
        subscribeDeferredAuthenticatedChannel(
          () => loadSupabaseBrowserClient(config),
          (supabase) =>
            supabase
              .channel(`pr-merge:${sessionId}`)
              .on(
                "postgres_changes",
                {
                  event: "*",
                  schema: "public",
                  table: "session_pr_merge_requests",
                  filter: `session_id=eq.${sessionId}`,
                },
                () => {
                  if (isCurrent()) void load();
                },
              )
              .on(
                "postgres_changes",
                {
                  event: "*",
                  schema: "public",
                  table: "session_pr_sync",
                  filter: `session_id=eq.${sessionId}`,
                },
                () => {
                  // The PR is published, closed or merged here, which changes
                  // whether approving the final stage merges it.
                  if (isCurrent()) void load();
                },
              )
              .on(
                "postgres_changes",
                {
                  event: "*",
                  schema: "public",
                  table: "pipeline_merge_on_approval_settings",
                },
                () => {
                  // A manager turned merge on approval on or off. RLS limits
                  // these rows to the user's workspaces; changes are rare, so
                  // any of them re-reads rather than matching the pipeline.
                  if (isCurrent()) void load();
                },
              ),
          onStatus,
          isCurrent,
        ),
    });
  }, [config, load, recovery, sessionId]);

  return value && value.sessionId === sessionId ? value.status : null;
}
