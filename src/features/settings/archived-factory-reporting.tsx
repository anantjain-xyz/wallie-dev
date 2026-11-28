"use client";

import { useEffect, useState } from "react";

import { Status } from "@/components/ui/status";
import { ProjectionControls } from "@/features/factory-overview/projection-controls";
import {
  projectionHealthSchema,
  type ProjectionHealth,
} from "@/features/factory-overview/projection-health-contracts";
import {
  projectionRebuildLabels,
  projectionStatuses,
} from "@/features/factory-overview/projection-health-labels";
import { loadSupabaseBrowserClient } from "@/lib/supabase/deferred-browser";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";

export function ArchivedFactoryReporting({
  disabled,
  factoryId,
  onBusyChange,
  workspaceId,
}: {
  disabled: boolean;
  factoryId: string;
  onBusyChange: (busy: boolean) => void;
  workspaceId: string;
}) {
  const config = useSupabasePublicConfig();
  const [health, setHealth] = useState<ProjectionHealth | null | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]);
    void (async () => {
      const supabase = await loadSupabaseBrowserClient(config);
      if (signal.aborted) return null;
      const { data, error } = await supabase
        .rpc("get_factory_flow_projection_health", {
          p_workspace_id: workspaceId,
          p_factory_id: factoryId,
        })
        .abortSignal(signal);
      return error ? null : (projectionHealthSchema.safeParse(data).data ?? null);
    })()
      .catch(() => null)
      .then((receipt) => {
        if (!controller.signal.aborted) setHealth(receipt);
      });
    return () => controller.abort();
  }, [config, factoryId, workspaceId]);

  if (!health?.canManage) {
    return (
      <p className="type-secondary px-4 py-3 text-muted" role="status">
        {health === undefined
          ? "Loading reporting status…"
          : "Reporting controls couldn’t load. Reopen Reporting to try again."}
      </p>
    );
  }
  const rebuilding = health.rebuild.state === "queued" || health.rebuild.state === "building";
  return (
    <>
      <div
        aria-live="polite"
        className="type-secondary flex flex-wrap items-center gap-3 px-4 py-3 text-muted sm:px-5"
      >
        <Status compact {...projectionStatuses[health.status]} />
        {health.rebuild.state !== "idle" ? (
          <>Rebuild: {projectionRebuildLabels[health.rebuild.state]}</>
        ) : null}
      </div>
      <ProjectionControls
        disabled={disabled}
        factoryId={factoryId}
        onBusyChange={onBusyChange}
        onHealthChange={setHealth}
        paused={health.paused}
        rebuilding={rebuilding}
        workspaceId={workspaceId}
      />
    </>
  );
}
