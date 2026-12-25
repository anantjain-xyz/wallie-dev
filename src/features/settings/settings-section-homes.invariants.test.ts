import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  SETTINGS_SECTION_HOMES,
  settingsAnchorHome,
  settingsForwardHref,
  type SettingsHomeContext,
} from "@/features/settings/settings-section-homes";

const context: SettingsHomeContext = {
  canManage: true,
  query: new URLSearchParams(),
  workspaceSlug: "acme",
};

const KNOWN = Object.keys(SETTINGS_SECTION_HOMES);
const INHERITED = Object.getOwnPropertyNames(Object.prototype);

describe("settingsAnchorHome", () => {
  // Fix: f789017e (#871)
  it("finds a home for every listed anchor and, factory rows aside, for nothing else, inherited object keys included", () => {
    for (const anchor of KNOWN) {
      expect(settingsAnchorHome(`#${anchor}`, context)?.href, anchor).toMatch(/^\/w\/acme\//);
    }
    const unknown = fc
      .oneof(
        { arbitrary: fc.string({ unit: "grapheme" }), weight: 2 },
        { arbitrary: fc.stringMatching(/^[a-z][a-z-]{0,20}$/), weight: 2 },
        // One edit away from a real anchor.
        {
          arbitrary: fc
            .tuple(fc.constantFrom(...KNOWN), fc.constantFrom("x", "-", " "))
            .map((parts) => parts.join("")),
          weight: 1,
        },
      )
      .filter((anchor) => !KNOWN.includes(anchor) && !anchor.startsWith("factory-row-"));

    const check = (anchor: string) => {
      const hash = `#${encodeURIComponent(anchor)}`;
      expect(settingsAnchorHome(hash, context), anchor).toBeNull();
      expect(
        settingsForwardHref({ context, hash, legacyHref: null, search: "" }),
        anchor,
      ).toBeNull();
    };
    // `factory-row-<id>` anchors are generated, not listed.
    INHERITED.forEach(check);
    fc.assert(fc.property(unknown, check), { numRuns: 300 });
  });
});
