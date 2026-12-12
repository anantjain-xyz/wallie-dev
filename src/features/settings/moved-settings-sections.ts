import type { SettingsCategory } from "@/features/settings/settings-categories";
import { workspaceConnectorsPath } from "@/lib/routes";

/**
 * Settings sections that moved to their own page. Old bookmarks and OAuth
 * returns still use these anchors and query parameters.
 */
export const FACTORY_CONNECTORS_SETTINGS_ANCHOR = "connector-resources";

type SettingsQuery = Record<string, string | readonly string[] | undefined>;

function single(value: string | readonly string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

function connectorsHref(
  workspaceSlug: string,
  read: (key: "factory" | "connector" | "slackResult") => string | undefined,
) {
  return workspaceConnectorsPath(workspaceSlug, {
    factory: read("factory"),
    connector: read("connector"),
    slackResult: read("slackResult"),
  });
}

/**
 * Factory connectors moved from Settings → Integrations to Factory → Connectors.
 * Only that section read `connector` and `slackResult`, so either one identifies
 * an old link even though the server never sees its `#connector-resources` hash.
 */
export function movedSettingsSectionRedirect(
  workspaceSlug: string,
  category: SettingsCategory,
  query: SettingsQuery,
): string | null {
  if (category !== "integrations") return null;
  if (query.connector === undefined && query.slackResult === undefined) return null;
  return connectorsHref(workspaceSlug, (key) => single(query[key]));
}

/** The client-side alias for a bare `#connector-resources` link, keeping the factory and result. */
export function movedSettingsHashHref(
  hash: string,
  workspaceSlug: string,
  search: Pick<URLSearchParams, "get">,
): string | null {
  if (hash.replace(/^#/u, "") !== FACTORY_CONNECTORS_SETTINGS_ANCHOR) return null;
  return connectorsHref(workspaceSlug, (key) => search.get(key) ?? undefined);
}
