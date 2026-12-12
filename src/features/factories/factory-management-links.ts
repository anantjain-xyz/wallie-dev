import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import {
  workspaceArchivedFactoryPath,
  workspaceFactoryMembersPath,
  workspaceFactoryRowPath,
} from "@/lib/routes";

/**
 * Where each factory's people and identity are edited.
 *
 * An active factory's members, name, slug and archive live on its Factory → Access page. Workspace →
 * Factories keeps the workspace list, create, and the archived-factory panel (restore
 * and reporting), because archived factories are listed only there.
 */
export const FACTORY_MEMBERS_ANCHOR = "factory-members";
export const FACTORY_DETAILS_ANCHOR = "factory-details";

export const factoryMembersHref = workspaceFactoryMembersPath;

/** The archived factory's panel in the workspace list, where it can be restored. */
export const archivedFactoryManagementHref = workspaceArchivedFactoryPath;

export const factoryListRowHref = workspaceFactoryRowPath;

/**
 * The Factory area page an old `?manageFactory=<id>` Settings link now belongs to, or null when the
 * link should stay in Workspace → Factories: archived factories keep their restore panel there, and a factory the
 * viewer cannot manage keeps the "unavailable" notice.
 */
export function forwardedFactoryManagementHref(
  workspaceSlug: string,
  factories: readonly FactorySelectionOption[],
  requested: string | undefined,
) {
  if (!requested) return null;
  const factory = factories.find(({ id }) => id === requested.toLowerCase());
  if (!factory?.canManage || factory.status !== "active") return null;
  return workspaceFactoryMembersPath(workspaceSlug, factory.id);
}
