"use client";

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
import { VerifySetupSection } from "@/features/settings/verify-setup-section";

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
