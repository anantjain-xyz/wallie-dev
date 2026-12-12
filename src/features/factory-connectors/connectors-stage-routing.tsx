"use client";

import { useState } from "react";

import { useFactoryPageLeaveGuard } from "@/features/factories/use-factory-page-leave-guard";
import { FactoryLinearStageRouting } from "@/features/settings/factory-linear-stage-routing";
import { InlineActionMessage } from "@/features/settings/settings-ui";

/**
 * This factory's Linear stage routing on Factory → Connectors, with the page's
 * leave guard. While routing edits are unsaved it asks before a reload, a link
 * to another page or factory, a sidebar navigation (the page's factory switch
 * goes through the same guard), or browser Back/Forward drops them. Loaded on
 * demand, so the form and its dialogs stay out of the page's first-load JavaScript.
 */
export function ConnectorsStageRouting({
  factoryId,
  factoryName,
  workspaceId,
}: {
  factoryId: string;
  factoryName: string;
  workspaceId: string;
}) {
  const [dirty, setDirty] = useState(false);
  const { dialog, historyNotice } = useFactoryPageLeaveGuard(dirty, factoryId, {
    description: "Leaving this page will discard your unsaved stage routing edits.",
  });
  return (
    <>
      <FactoryLinearStageRouting
        factoryId={factoryId}
        factoryName={factoryName}
        onDirtyChange={setDirty}
        workspaceId={workspaceId}
      />
      {historyNotice ? (
        <InlineActionMessage message={{ kind: "error", text: historyNotice }} />
      ) : null}
      {dialog}
    </>
  );
}
