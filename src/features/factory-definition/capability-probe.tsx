import { useCallback, useState, type ComponentProps } from "react";

import { SandboxCapabilitySection } from "@/features/settings/sandbox-capability-section";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import { factoryWritableRepositoryIds } from "@/lib/factory-definitions/repository-bindings";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";

type FactoryCapabilityProbeProps = Pick<
  ComponentProps<typeof SandboxCapabilitySection>,
  | "canManage"
  | "onCheckChange"
  | "repositories"
  | "sandboxConnected"
  | "setFlashMessage"
  | "workspaceId"
> & {
  connectionRevision?: string | null;
  definitionEndpoint: string;
  pinnedRepositoryId?: string;
  target: FactoryEditorDocument;
};

export function FactoryCapabilityProbe({
  connectionRevision,
  definitionEndpoint,
  pinnedRepositoryId,
  repositories,
  target,
  ...props
}: FactoryCapabilityProbeProps) {
  const [repositoryId, setRepositoryId] = useState(target.bundle.repositoryId);
  const writableIds = factoryWritableRepositoryIds(target.bundle);
  const writableRepositories = repositories.filter(({ id }) => writableIds.includes(id));
  const provider = target.bundle.sandboxProvider;
  const matchesCurrentSetup = useCallback(
    (check: SandboxCapabilityCheckState) =>
      Boolean(connectionRevision) &&
      check.sandboxProvider === provider &&
      check.sandboxConnectionRevision === connectionRevision,
    [connectionRevision, provider],
  );

  return (
    <SandboxCapabilitySection
      {...props}
      definitionTarget={{
        endpoint: definitionEndpoint,
        id: target.id,
        kind: target.kind,
        repositoryId: pinnedRepositoryId ?? repositoryId,
        onRepositoryChange:
          !pinnedRepositoryId && writableIds.length > 1 ? setRepositoryId : undefined,
      }}
      initialCheck={null}
      matchesCurrentSetup={matchesCurrentSetup}
      repositories={writableRepositories}
    />
  );
}
