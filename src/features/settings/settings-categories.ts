/**
 * The former Settings `?category=` keys. Settings is personal only now; old URLs with a
 * category are forwarded by `settings-section-homes.ts`. The keys still name the data scopes
 * `loadSettingsPageData` loads for the Workspace area pages (`advanced` is Usage & retention).
 */
export type SettingsCategory = "integrations" | "workspace" | "advanced" | "personal";

export const FACTORY_ROW_ANCHOR_PREFIX = "factory-row-";
