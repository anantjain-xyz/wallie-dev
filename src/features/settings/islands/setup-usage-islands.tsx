"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

import type { SettingsPageData } from "@/features/settings/data";
import { useIslandFeedback } from "@/features/settings/islands/island-feedback";
import {
  latestSettingsDataChange,
  registerSettingsDataReplayConsumer,
  replaySettingsDataChanges,
  SETTINGS_DATA_CHANGED,
  type SettingsDataChangedDetail,
} from "@/features/settings/settings-island-events";
import { MaintenancePanel } from "@/features/settings/maintenance-panel";
import { VerifySetupSection } from "@/features/settings/verify-setup-section";

export const RunExportsIsland = dynamic(
  () =>
    import("@/features/settings/run-exports-controls").then((module) => module.RunExportsControls),
  {
    ssr: false,
    loading: () => (
      <p aria-busy="true" className="ui-sheet px-4 py-3 type-body text-muted" role="status">
        Loading exports…
      </p>
    ),
  },
);

export function VerifySetupIsland({
  defaultFactoryId,
  defaultFactoryName,
  initialData,
  pipelineRecoveryHref,
}: {
  defaultFactoryId?: string;
  defaultFactoryName?: string;
  initialData: SettingsPageData;
  pipelineRecoveryHref?: string;
}) {
  const [replayedThrough] = useState(latestSettingsDataChange);
  const [data, setData] = useState(() => replaySettingsDataChanges(initialData, "verify-setup"));
  const { feedback, setMessage } = useIslandFeedback();
  useEffect(() => {
    return registerSettingsDataReplayConsumer(
      initialData.workspace.id,
      "verify-setup",
      replayedThrough,
      setData,
    );
  }, [initialData.workspace.id, replayedThrough]);
  useEffect(() => {
    const handleDataChange = (event: Event) => {
      const { update, workspaceId } = (event as CustomEvent<SettingsDataChangedDetail>).detail;
      if (workspaceId !== initialData.workspace.id) return;
      setData((current) => (typeof update === "function" ? update(current) : update));
    };
    window.addEventListener(SETTINGS_DATA_CHANGED, handleDataChange);
    return () => window.removeEventListener(SETTINGS_DATA_CHANGED, handleDataChange);
  }, [initialData.workspace.id]);
  return (
    <>
      {feedback}
      <VerifySetupSection
        data={data}
        defaultFactoryId={defaultFactoryId}
        defaultFactoryName={defaultFactoryName}
        pipelineRecoveryHref={pipelineRecoveryHref}
        setData={setData}
        setFlashMessage={setMessage}
      />
    </>
  );
}

export function MaintenanceIsland({
  canManage,
  workspaceId,
  workspaceName,
}: {
  canManage: boolean;
  workspaceId: string;
  workspaceName: string;
}) {
  if (!canManage) {
    return null;
  }

  return (
    <MaintenancePanel key={workspaceId} workspaceId={workspaceId} workspaceName={workspaceName} />
  );
}
