import "server-only";

import { cache } from "react";

import { mapOnboardingResumeState } from "@/features/onboarding/flow";
import { loadAuthenticatedWorkspaceContext } from "@/features/workspaces/authenticated-context";
import { loadOwnProfileDisplay } from "@/lib/auth";
import { approximatePayloadSizeBytes, withServerTiming } from "@/lib/server-timing";
import { getWorkspaceAvatarUrl } from "@/lib/storage/workspace-avatar";

/** Shared by the layout and its pages, so a full page load reads the row once. */
export const loadWorkspaceOnboardingRow = cache(async (workspaceSlug: string) => {
  const { supabase, workspace } = await loadAuthenticatedWorkspaceContext(workspaceSlug);
  const { data, error } = await supabase
    .from("workspace_onboarding")
    .select("current_step, status")
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (error) throw error;
  return data;
});

export const loadWorkspaceLayoutContext = cache(async (workspaceSlug: string) => {
  return withServerTiming("workspace.layout", { workspaceSlug }, async (timing) => {
    const { currentMember, supabase, user, workspace } = await timing.segment(
      "auth-workspace-context",
      () => loadAuthenticatedWorkspaceContext(workspaceSlug),
      (context) => ({
        payloadBytes: approximatePayloadSizeBytes({
          userId: context.user.id,
          workspace: context.workspace,
        }),
        rows: 1,
      }),
    );

    const [onboardingRow, viewerProfile] = await Promise.all([
      timing.segment(
        "workspace-onboarding",
        () => loadWorkspaceOnboardingRow(workspaceSlug),
        (row) => ({
          payloadBytes: approximatePayloadSizeBytes(row),
          rows: row ? 1 : 0,
        }),
      ),
      timing.segment(
        "viewer-profile",
        () => loadOwnProfileDisplay(supabase, user.id),
        (profile) => ({
          payloadBytes: approximatePayloadSizeBytes(profile),
          rows: profile.found ? 1 : 0,
        }),
      ),
    ]);

    return {
      currentMember,
      onboarding: mapOnboardingResumeState(onboardingRow),
      supabase,
      user,
      viewerAvatarUrl: viewerProfile.avatarUrl,
      workspace,
      workspaceAvatarUrl: getWorkspaceAvatarUrl(workspace.avatar_path),
    };
  });
});
