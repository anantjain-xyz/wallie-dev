import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { FACTORY_ROW_ANCHOR_PREFIX } from "@/features/settings/settings-categories";
import { workspaceGovernancePath, workspaceSettingsPath } from "@/lib/routes";

/**
 * Where each factory's people and identity are edited.
 *
 * An active factory's members, name, slug and archive live on its Factory → Access page. Settings →
 * Workspace → Factories keeps the workspace list, create, and the archived-factory panel (restore
 * and reporting), because archived factories are listed only there.
 */
export const FACTORY_MEMBERS_ANCHOR = "factory-members";
export const FACTORY_DETAILS_ANCHOR = "factory-details";
export const FACTORY_MANAGEMENT_ANCHOR = "factory-management";

export function factoryMembersHref(workspaceSlug: string, factoryId: string) {
  return `${workspaceGovernancePath(workspaceSlug, { factory: factoryId })}#${FACTORY_MEMBERS_ANCHOR}`;
}

export function factoryDetailsHref(workspaceSlug: string, factoryId: string) {
  return `${workspaceGovernancePath(workspaceSlug, { factory: factoryId })}#${FACTORY_DETAILS_ANCHOR}`;
}

/** The archived factory's panel in the workspace list, where it can be restored. */
export function archivedFactoryManagementHref(workspaceSlug: string, factoryId: string) {
  return `${workspaceSettingsPath(workspaceSlug, {
    category: "workspace",
    manageFactory: factoryId,
  })}#${FACTORY_MANAGEMENT_ANCHOR}`;
}

export function factoryListRowHref(workspaceSlug: string, factoryId: string) {
  return `${workspaceSettingsPath(workspaceSlug, { category: "workspace" })}#${FACTORY_ROW_ANCHOR_PREFIX}${factoryId}`;
}

/**
 * The Factory area page an old `?manageFactory=<id>` Settings link now belongs to, or null when the
 * link should stay in Settings: archived factories keep their restore panel there, and a factory the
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
  return factoryMembersHref(workspaceSlug, factory.id);
}
