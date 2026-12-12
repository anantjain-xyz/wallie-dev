"use client";

import {
  SETTINGS_SECTION_LIST_SPACING,
  SettingsSectionPlaceholders,
} from "@/features/settings/settings-section-skeleton";
import { useSettingsOutline } from "@/features/settings/settings-outline";

/** Used when the skeleton renders outside the Settings frame and the outline is unknown. */
const FALLBACK_ANCHORS = ["github", "repository", "linear"] as const;

/**
 * The content column while a Settings category loads. The title row and category rail
 * belong to the route layout and stay mounted, so this draws only the sections: one
 * placeholder per section the rail lists, each about its loaded height.
 */
export function SettingsLoadingSkeleton() {
  const outline = useSettingsOutline();
  const anchors = outline?.items.length ? outline.items.map(({ id }) => id) : FALLBACK_ANCHORS;
  return (
    <section
      aria-busy="true"
      aria-label="Loading settings"
      className={SETTINGS_SECTION_LIST_SPACING}
      data-route-loading
      role="status"
    >
      <SettingsSectionPlaceholders anchors={anchors} />
    </section>
  );
}
