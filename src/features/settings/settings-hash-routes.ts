import {
  FACTORY_ROW_ANCHOR_PREFIX,
  type SettingsCategory,
} from "@/features/settings/settings-categories";

/*
 * Hash aliases for Settings anchors. A bare `/settings#<alias>` link (or an
 * old bookmark) resolves to the category and anchor that now hold the
 * section. Plain (non-client) module so server code, such as a redirect map,
 * can import it.
 */

type SettingsHashRoute = {
  anchor: string;
  category: SettingsCategory;
};

const HASH_ROUTES: Record<string, SettingsHashRoute> = {
  "cloud-execution": { anchor: "verify", category: "integrations" },
  "connected-clients": { anchor: "connected-clients", category: "personal" },
  "connector-resources": { anchor: "connector-resources", category: "integrations" },
  "delivery-policy": { anchor: "delivery-policy", category: "integrations" },
  "coding-agent": { anchor: "runtime", category: "integrations" },
  "danger-zone": { anchor: "danger-zone", category: "workspace" },
  factories: { anchor: "factories", category: "workspace" },
  "factory-configuration": { anchor: "factory-configuration", category: "integrations" },
  "factory-management": { anchor: "factory-management", category: "workspace" },
  "factory-setup": { anchor: "factory-setup", category: "workspace" },
  github: { anchor: "github", category: "integrations" },
  linear: { anchor: "linear", category: "integrations" },
  "linear-routing": { anchor: "linear", category: "integrations" },
  maintenance: { anchor: "maintenance", category: "advanced" },
  members: { anchor: "members", category: "workspace" },
  "oauth-clients": { anchor: "oauth-clients", category: "workspace" },
  pipeline: { anchor: "pipeline", category: "integrations" },
  profile: { anchor: "profile", category: "personal" },
  "provider-access": { anchor: "provider-access", category: "personal" },
  repository: { anchor: "repository", category: "integrations" },
  "run-concurrency": { anchor: "run-concurrency", category: "integrations" },
  "run-history": { anchor: "run-history", category: "advanced" },
  runtime: { anchor: "runtime", category: "integrations" },
  sandbox: { anchor: "sandbox", category: "integrations" },
  secrets: { anchor: "workspace-secrets", category: "integrations" },
  usage: { anchor: "usage", category: "advanced" },
  vercel: { anchor: "sandbox", category: "integrations" },
  verify: { anchor: "verify", category: "integrations" },
  workspace: { anchor: "workspace", category: "workspace" },
  "workspace-oauth-connections": { anchor: "workspace-oauth-connections", category: "workspace" },
  "workspace-secrets": { anchor: "workspace-secrets", category: "integrations" },
};

export function isFactoryRowAnchor(anchor: string) {
  return (
    anchor.startsWith(FACTORY_ROW_ANCHOR_PREFIX) &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
      anchor.slice(FACTORY_ROW_ANCHOR_PREFIX.length),
    )
  );
}

export function resolveSettingsHashRoute(hash: string): SettingsHashRoute | null {
  const anchorId = hash.replace(/^#/u, "");
  if (isFactoryRowAnchor(anchorId)) return { anchor: anchorId, category: "workspace" };
  return Object.hasOwn(HASH_ROUTES, anchorId) ? HASH_ROUTES[anchorId] : null;
}
