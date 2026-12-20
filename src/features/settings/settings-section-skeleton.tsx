import { SkeletonBlock } from "@/components/ui/skeleton";

/**
 * Approximate desktop body height of each Settings section once loaded, so a placeholder
 * holds about the space its section will take and the page below it does not jump.
 * Sections not listed use the default.
 */
const SECTION_BODY_HEIGHTS: Readonly<Record<string, string>> = {
  github: "h-40",
  repository: "h-72",
  linear: "h-80",
  sandbox: "h-96",
  "run-concurrency": "h-32",
  "workspace-secrets": "h-56",
  "connector-resources": "h-56",
  "factory-configuration": "h-32",
  "delivery-policy": "h-96",
  runtime: "h-[28rem]",
  verify: "h-72",
  workspace: "h-56",
  factories: "h-64",
  members: "h-80",
  "oauth-clients": "h-48",
  "workspace-oauth-connections": "h-48",
  "danger-zone": "h-40",
  usage: "h-40",
  "run-history": "h-72",
  maintenance: "h-48",
  profile: "h-40",
  "provider-access": "h-80",
  "archived-bots": "h-24",
  "slack-account": "h-40",
  "connected-clients": "h-48",
  "leave-workspace": "h-40",
};

const DEFAULT_BODY_HEIGHT = "h-56";

/** Same spacing as the loaded section list. */
export const SETTINGS_SECTION_LIST_SPACING = "space-y-7 sm:space-y-8";

/** One section's placeholder: a header (title and tagline) over a body of its loaded height. */
function SettingsSectionPlaceholder({ anchor }: { anchor?: string }) {
  return (
    <div aria-hidden="true" className="min-w-0" data-settings-placeholder={anchor}>
      <div className="settings-section-header mb-3 items-center border-b-0 pb-0">
        <div className="min-w-0 flex-1 space-y-2">
          <SkeletonBlock className="h-5 w-40 max-w-full" />
          <SkeletonBlock className="h-4 w-full max-w-lg" />
        </div>
      </div>
      <div
        className={`${(anchor && SECTION_BODY_HEIGHTS[anchor]) || DEFAULT_BODY_HEIGHT} rounded-content border border-border bg-sheet p-5 sm:p-6`}
      >
        <SkeletonBlock className="h-4 w-48 max-w-full" />
        <SkeletonBlock className="mt-3 h-3.5 w-full max-w-xl" />
      </div>
    </div>
  );
}

/** Placeholders for the given sections, in order, without the loading status wrapper. */
export function SettingsSectionPlaceholders({ anchors }: { anchors: readonly string[] }) {
  return anchors.map((anchor) => <SettingsSectionPlaceholder anchor={anchor} key={anchor} />);
}
