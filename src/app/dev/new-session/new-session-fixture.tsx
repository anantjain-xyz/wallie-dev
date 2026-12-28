"use client";

import { useState } from "react";

import { CreateSessionDialog } from "@/features/sessions/create-session-dialog";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const factory = { id: "22222222-2222-4222-8222-222222222222", name: "Default factory" };
const repository = { id: "33333333-3333-4333-8333-333333333333", fullName: "acme/app" };
const planStageId = "44444444-4444-4444-8444-444444444444";
const buildStageId = "55555555-5555-4555-8555-555555555555";

/** Opens the dialog and answers its option requests in the browser, so it needs no workspace. */
export function NewSessionFixture({ renamedPlan }: { renamedPlan: boolean }) {
  useState(() => {
    if (typeof window === "undefined") return null;
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(`/api/workspaces/${workspaceId}/session-factories`)) {
        return Promise.resolve(Response.json({ factories: [factory] }));
      }
      if (url.includes(`/api/workspaces/${workspaceId}/session-repositories`)) {
        const plan = renamedPlan ? { name: "Spec", slug: "spec" } : { name: "Plan", slug: "plan" };
        return Promise.resolve(
          Response.json({
            canAutoApprovePlanStage: true,
            defaultGithubRepositoryId: repository.id,
            factoryId: factory.id,
            linearIssueLinking: true,
            pipelineId: "66666666-6666-4666-8666-666666666666",
            repositoryOptions: [repository],
            stageOptions: [
              { ...plan, description: "", id: planStageId, position: 1 },
              { description: "", id: buildStageId, name: "Build", position: 2, slug: "build" },
            ],
            ...(renamedPlan ? { renamedPlanStageId: planStageId } : {}),
          }),
        );
      }
      return realFetch(input, init);
    };
    return null;
  });
  return (
    <CreateSessionDialog
      creationScope={{ kind: "factory", factory }}
      initialFactories={[factory]}
      onClose={() => undefined}
      onPreviewChange={() => undefined}
      open
      userId="77777777-7777-4777-8777-777777777777"
      workspaceId={workspaceId}
    />
  );
}
