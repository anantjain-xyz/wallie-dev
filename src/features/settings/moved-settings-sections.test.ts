import { describe, expect, it } from "vitest";

import {
  movedSettingsHashHref,
  movedSettingsSectionRedirect,
} from "@/features/settings/moved-settings-sections";

const factory = "00000000-0000-4000-8000-000000000001";

describe("moved settings sections", () => {
  it("redirects an old Slack return to Factory → Connectors with its factory and result", () => {
    expect(
      movedSettingsSectionRedirect("acme", "integrations", {
        category: "integrations",
        factory,
        connector: "slack",
        slackResult: "installed",
      }),
    ).toBe(`/w/acme/connectors?factory=${factory}&connector=slack&slackResult=installed`);
    expect(movedSettingsSectionRedirect("acme", "integrations", { slackResult: "error" })).toBe(
      "/w/acme/connectors?slackResult=error",
    );
  });

  it("leaves other Settings links in place", () => {
    // `factory` alone also scopes the GitHub and Repositories links from the definition editor.
    expect(movedSettingsSectionRedirect("acme", "integrations", { factory })).toBeNull();
    expect(
      movedSettingsSectionRedirect("acme", "personal", {
        category: "personal",
        slackResult: "linked",
      }),
    ).toBeNull();
    expect(
      movedSettingsSectionRedirect("acme", "workspace", { category: "workspace", factory }),
    ).toBeNull();
  });

  it("aliases the bare #connector-resources hash and keeps the query it needs", () => {
    expect(
      movedSettingsHashHref(
        "#connector-resources",
        "acme",
        new URLSearchParams(`category=integrations&factory=${factory}&manageFactory=x`),
      ),
    ).toBe(`/w/acme/connectors?factory=${factory}`);
    expect(movedSettingsHashHref("connector-resources", "acme", new URLSearchParams())).toBe(
      "/w/acme/connectors",
    );
    expect(movedSettingsHashHref("#linear", "acme", new URLSearchParams())).toBeNull();
  });
});
