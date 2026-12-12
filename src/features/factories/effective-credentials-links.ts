import type { AgentProvider } from "@/lib/agent-config/contracts";
import { workspaceFactoryDefinitionPath, workspaceSettingsPath } from "@/lib/routes";

/**
 * Where each effective-credentials readout sends people to fix what it shows.
 * Kept in one place so the targets can move with the Settings restructure.
 */
export const effectiveCredentialsLinks = {
  /** Personal → Provider access, opened on one provider. */
  providerAccess(workspaceSlug: string, provider: AgentProvider) {
    return `${workspaceSettingsPath(workspaceSlug, { category: "personal", provider })}#provider-access`;
  },
  /** The workspace's sandbox connections. */
  sandboxConnection(workspaceSlug: string) {
    return `${workspaceSettingsPath(workspaceSlug, { category: "integrations" })}#sandbox`;
  },
  /** Runtime & Releases → Service credentials for one saved revision. */
  serviceCredentials(workspaceSlug: string, factoryId: string, revisionId?: string) {
    return `${workspaceFactoryDefinitionPath(workspaceSlug, {
      factory: factoryId,
      revision: revisionId,
    })}#service-credentials`;
  },
  /** The sandbox check for one saved revision and its primary repository. */
  capabilityCheck(
    workspaceSlug: string,
    factoryId: string,
    target: { revisionId: string; repositoryId: string },
  ) {
    return `${workspaceFactoryDefinitionPath(workspaceSlug, {
      factory: factoryId,
      revision: target.revisionId,
      capabilityRepository: target.repositoryId,
    })}#capability-check`;
  },
};
