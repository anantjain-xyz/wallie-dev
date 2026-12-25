"use client";

import { useState } from "react";

import { WorkflowEditor } from "@/features/factory-workflows/workflow-editor";
import type {
  WorkflowAuthoringSnapshot,
  WorkflowEditorCatalog,
} from "@/lib/factory-workflows/authoring-contracts";

const ENDPOINT = "/api/dev-fixture/factory-workflow";

/** Answers the editor's requests in the browser: "Load latest draft" returns the same draft, and nothing is saved. */
export function WorkflowEditorFixture({
  choices,
  factoryId,
  recoveryOwner,
  snapshot,
}: {
  choices: WorkflowEditorCatalog;
  factoryId: string;
  recoveryOwner: string;
  snapshot: WorkflowAuthoringSnapshot;
}) {
  useState(() => {
    if (typeof window === "undefined") return null;
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes(ENDPOINT)) return realFetch(input, init);
      return Promise.resolve(
        (init?.method ?? "GET") === "GET"
          ? Response.json({ choices, snapshot })
          : Response.json({ error: "This fixture does not save changes." }, { status: 409 }),
      );
    };
    return null;
  });
  return (
    <WorkflowEditor
      initial={snapshot}
      choices={choices}
      workspaceSlug="acme"
      factoryId={factoryId}
      canOpenPipeline
      endpoint={ENDPOINT}
      recoveryOwner={recoveryOwner}
    />
  );
}
