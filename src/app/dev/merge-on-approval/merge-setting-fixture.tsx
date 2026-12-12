"use client";

import { useState } from "react";

import { MergeOnApprovalSection } from "@/features/settings/merge-on-approval-section";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const pipelineId = "55555555-5555-4555-8555-555555555555";

/** Answers the section's setting request in the browser so the fixture needs no workspace. */
export function MergeSettingFixture() {
  useState(() => {
    if (typeof window === "undefined") return null;
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(`/api/workspaces/${workspaceId}/merge-on-approval`)) {
        return Promise.resolve(
          Response.json({
            setting: { pipelineId, mergeOnApproval: true, revision: 0, updatedAt: null },
          }),
        );
      }
      return realFetch(input, init);
    };
    return null;
  });
  return <MergeOnApprovalSection canManage pipelineId={pipelineId} workspaceId={workspaceId} />;
}
