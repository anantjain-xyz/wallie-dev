"use client";

import dynamic from "next/dynamic";

/**
 * Keeps the merge setting's form and contracts out of the Policies and
 * Workspace pages' first-load JavaScript. The section reads its setting after
 * mount anyway, so loading it lazily adds no extra wait.
 */
export const MergeOnApprovalSection = dynamic(
  () => import("./merge-on-approval-section").then((module) => module.MergeOnApprovalSection),
  {
    loading: () => (
      <p aria-busy="true" className="text-sm text-muted" role="status">
        Loading merge setting…
      </p>
    ),
  },
);
