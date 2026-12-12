import { describe, expect, it } from "vitest";

import {
  legacySettingsQueryHome,
  SETTINGS_SECTION_HOMES,
  settingsAnchorHome,
  settingsForwardHref,
  type SettingsHomeContext,
} from "@/features/settings/settings-section-homes";

const slug = "acme";
const factory = "6b1f0c7e-2f4c-4d7e-9d2a-0c5f3b8a1e42";
const defaultFactory = "00000000-0000-4000-8000-000000000001";
const area = `/w/${slug}/workspace`;
const settings = `/w/${slug}/settings`;
const definition = `/w/${slug}/definition`;
const policies = `/w/${slug}/policies`;
const connectors = `/w/${slug}/connectors`;

function context(search = "", canManage = true, isOwner = canManage): SettingsHomeContext {
  return {
    canManage,
    defaultFactoryId: defaultFactory,
    isOwner,
    query: new URLSearchParams(search),
    workspaceSlug: slug,
  };
}

function home(anchor: string, search = "", canManage = true, isOwner = canManage) {
  return settingsAnchorHome(`#${anchor}`, context(search, canManage, isOwner))?.href;
}

/**
 * The whole old → new table, for the workspace owner following a bare `/settings#<anchor>` link
 * and the same link with `?factory=<id>`. Every row of `SETTINGS_SECTION_HOMES` must appear.
 */
const EXPECTED: Record<string, [withoutFactory: string, withFactory: string]> = {
  profile: [`${settings}#profile`, `${settings}#profile`],
  "provider-access": [`${settings}#provider-access`, `${settings}#provider-access`],
  "slack-account": [`${settings}#slack-account`, `${settings}#slack-account`],
  "connected-clients": [`${settings}#connected-clients`, `${settings}#connected-clients`],
  "leave-workspace": [`${settings}#leave-workspace`, `${settings}#leave-workspace`],
  workspace: [`${area}#workspace`, `${area}#workspace`],
  "danger-zone": [`${area}#danger-zone`, `${area}#danger-zone`],
  members: [`${area}/members#members`, `${area}/members#members`],
  factories: [`${area}/factories#factories`, `${area}/factories?factory=${factory}#factories`],
  "factory-setup": [
    `${area}/factories#factories`,
    `${area}/factories?factory=${factory}#factory-setup`,
  ],
  "factory-management": [`${area}/factories#factories`, `${area}/factories#factories`],
  "oauth-clients": [`${area}/access#oauth-clients`, `${area}/access#oauth-clients`],
  "workspace-oauth-connections": [
    `${area}/access#workspace-oauth-connections`,
    `${area}/access#workspace-oauth-connections`,
  ],
  github: [`${area}/integrations#github`, `${area}/integrations?factory=${factory}#github`],
  repository: [
    `${area}/integrations#repository`,
    `${area}/integrations?factory=${factory}#repository`,
  ],
  linear: [`${area}/integrations#linear`, `${area}/integrations?factory=${factory}#linear`],
  "linear-routing": [
    `${area}/integrations#linear`,
    `${area}/integrations?factory=${factory}#linear`,
  ],
  // Factory → Connectors, for the link's factory or else the default one.
  "linear-stage-routing": [
    `${connectors}?factory=${defaultFactory}#linear-stage-routing`,
    `${connectors}?factory=${factory}#linear-stage-routing`,
  ],
  sandbox: [`${area}/integrations#sandbox`, `${area}/integrations?factory=${factory}#sandbox`],
  vercel: [`${area}/integrations#sandbox`, `${area}/integrations?factory=${factory}#sandbox`],
  "run-concurrency": [
    `${area}/integrations#run-concurrency`,
    `${area}/integrations?factory=${factory}#run-concurrency`,
  ],
  "workspace-secrets": [
    `${area}/integrations#workspace-secrets`,
    `${area}/integrations?factory=${factory}#workspace-secrets`,
  ],
  secrets: [
    `${area}/integrations#workspace-secrets`,
    `${area}/integrations?factory=${factory}#workspace-secrets`,
  ],
  verify: [`${area}/integrations#verify`, `${area}/integrations?factory=${factory}#verify`],
  "cloud-execution": [
    `${area}/integrations#verify`,
    `${area}/integrations?factory=${factory}#verify`,
  ],
  usage: [`${area}/usage#usage`, `${area}/usage#usage`],
  // Mostly per-factory retention: Factory → Policies. Exports stayed in Workspace → Usage.
  "run-history": [
    `${policies}?factory=${defaultFactory}#run-retention`,
    `${policies}?factory=${factory}#run-retention`,
  ],
  maintenance: [`${area}/usage#maintenance`, `${area}/usage#maintenance`],
  "connector-resources": [`/w/${slug}/connectors`, `/w/${slug}/connectors?factory=${factory}`],
  pipeline: [
    `${definition}?factory=${defaultFactory}#definition-field-stages`,
    `${definition}?factory=${factory}#definition-field-stages`,
  ],
  // Default-factory editors kept in Workspace → Integrations until they move under Factory.
  "factory-configuration": [
    `${area}/integrations#factory-configuration`,
    `${area}/integrations#factory-configuration`,
  ],
  "delivery-policy": [
    `${policies}?factory=${defaultFactory}#delivery-policy`,
    `${policies}?factory=${factory}#delivery-policy`,
  ],
  runtime: [`${area}/integrations#runtime`, `${area}/integrations#runtime`],
  "coding-agent": [`${area}/integrations#runtime`, `${area}/integrations#runtime`],
};

describe("Settings section homes", () => {
  it("covers every row of the table", () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(SETTINGS_SECTION_HOMES).sort());
  });

  it.each(Object.entries(EXPECTED))("#%s lands on its new home", (anchor, [bare, scoped]) => {
    expect(home(anchor)).toBe(bare);
    expect(home(anchor, `factory=${factory}`)).toBe(scoped);
  });

  it("marks the rows still waiting for their final home", () => {
    const pending = Object.entries(SETTINGS_SECTION_HOMES)
      .filter(([, row]) => "pending" in row)
      .map(([anchor]) => anchor)
      .sort();
    expect(pending).toEqual(["coding-agent", "factory-configuration", "runtime"]);
  });

  it("only stays on Settings for personal sections", () => {
    const personal = Object.entries(SETTINGS_SECTION_HOMES)
      .filter(([, row]) => row.scope === "personal")
      .map(([anchor]) => anchor);
    expect(personal).toEqual([
      "profile",
      "provider-access",
      "slack-account",
      "connected-clients",
      "leave-workspace",
    ]);
  });

  it("sends everyone but the owner from the old Danger zone to Settings → Leave workspace", () => {
    // The owner deletes the workspace in Workspace → General; admins and members only leave.
    expect(home("danger-zone", "", true, true)).toBe(`${area}#danger-zone`);
    expect(home("danger-zone", "", true, false)).toBe(`${settings}#leave-workspace`);
    expect(home("danger-zone", "", false)).toBe(`${settings}#leave-workspace`);
  });

  it("sends members to the read-only Factory overview instead of the owner-only editor", () => {
    expect(home("pipeline", "", false)).toBe(`/w/${slug}/factory?factory=${defaultFactory}`);
    expect(home("pipeline", `factory=${factory}`, false)).toBe(
      `/w/${slug}/factory?factory=${factory}`,
    );
  });

  it("lands viewers who cannot open Factory → Policies on a page they can open", () => {
    // Policies is owners and admins only, as the old retention section was. Anyone else,
    // including a factory manager who is not a workspace admin, gets Usage, not a 404.
    expect(home("run-history", "", false)).toBe(`${area}/usage#usage`);
    expect(home("run-history", `factory=${factory}`, false)).toBe(`${area}/usage#usage`);
    expect(home("delivery-policy", "", false)).toBe(`/w/${slug}/factory?factory=${defaultFactory}`);
    expect(home("delivery-policy", `factory=${factory}`, false)).toBe(
      `/w/${slug}/factory?factory=${factory}`,
    );
    // Connectors opens for every member; it shows stage routing read only to non-managers.
    expect(home("linear-stage-routing", `factory=${factory}`, false)).toBe(
      `${connectors}?factory=${factory}#linear-stage-routing`,
    );
  });

  it("falls back to workspace pages when no factory is known", () => {
    const noFactory = (anchor: string) =>
      settingsAnchorHome(`#${anchor}`, {
        canManage: true,
        query: new URLSearchParams(),
        workspaceSlug: slug,
      })?.href;
    expect(noFactory("run-history")).toBe(`${area}/usage#run-exports`);
    expect(noFactory("linear-stage-routing")).toBe(`${connectors}#linear-stage-routing`);
    expect(noFactory("delivery-policy")).toBe(`${area}/integrations#delivery-policy`);
  });

  it("keeps the query each destination reads", () => {
    expect(home("provider-access", "category=personal&provider=cursor")).toBe(
      `${settings}?provider=cursor#provider-access`,
    );
    expect(home("slack-account", "slackResult=linked")).toBe(
      `${settings}?slackResult=linked#slack-account`,
    );
    expect(home("connected-clients", "oauthView=history&afterOAuthGrant=g1")).toBe(
      `${settings}?oauthView=history&afterOAuthGrant=g1#connected-clients`,
    );
    expect(home("oauth-clients", "afterOAuthClient=c1&afterOAuthGrant=g1")).toBe(
      `${area}/access?afterOAuthClient=c1&afterOAuthGrant=g1#oauth-clients`,
    );
    expect(home("factory-management", `manageFactory=${factory}`)).toBe(
      `${area}/factories?manageFactory=${factory}#factory-management`,
    );
    expect(
      home("connector-resources", `factory=${factory}&connector=slack&slackResult=error`),
    ).toBe(`/w/${slug}/connectors?factory=${factory}&connector=slack&slackResult=error`);
  });

  it("resolves factory rows and rejects unknown anchors", () => {
    expect(home(`factory-row-${factory}`)).toBe(`${area}/factories#factory-row-${factory}`);
    expect(home("factory-row-invalid")).toBeUndefined();
    expect(home("unknown")).toBeUndefined();
    expect(home("toString")).toBeUndefined();
    expect(home("rate-limits")).toBeUndefined();
    expect(settingsAnchorHome("#%E0%A4%A", context())).toBeNull();
  });
});

// `?category=personal|integrations|workspace|advanced` are legacy input only: nothing in the app
// builds them any more, but old bookmarks, links and callbacks still carry them, so these rows
// pin how they keep forwarding.
describe("legacySettingsQueryHome", () => {
  const query = (search: string) => legacySettingsQueryHome(slug, new URLSearchParams(search));

  it.each<[string, string | null]>([
    ["", null],
    ["category=personal", null],
    ["category=personal&slackResult=linked", null],
    ["slackResult=linked", null],
    ["codex_connect=success&provider=codex", null],
    ["provider=cursor", null],
    ["category=unknown", null],
    ["category=integrations", `${area}/integrations`],
    [`category=integrations&factory=${factory}`, `${area}/integrations?factory=${factory}`],
    ["github=installed", `${area}/integrations?github=installed`],
    ["category=integrations&github=error", `${area}/integrations?github=error`],
    ["category=workspace", area],
    [`category=workspace&factory=${factory}`, `${area}/factories?factory=${factory}`],
    [`category=workspace&manageFactory=${factory}`, `${area}/factories?manageFactory=${factory}`],
    [`manageFactory=${factory}`, `${area}/factories?manageFactory=${factory}`],
    ["category=workspace&afterOAuthClient=c1", `${area}/access?afterOAuthClient=c1`],
    [
      "afterOAuthClient=c1&afterOAuthGrant=g1",
      `${area}/access?afterOAuthClient=c1&afterOAuthGrant=g1`,
    ],
    ["category=advanced", `${area}/usage`],
    [`category=advanced&factory=${factory}`, `${area}/usage`],
    [
      `category=integrations&factory=${factory}&connector=slack&slackResult=installed`,
      `/w/${slug}/connectors?factory=${factory}&connector=slack&slackResult=installed`,
    ],
    ["category=integrations&slackResult=error", `/w/${slug}/connectors?slackResult=error`],
  ])("?%s", (search, expected) => {
    expect(query(search)).toBe(expected);
  });
});

describe("settingsForwardHref", () => {
  function forward(search: string, hash: string, canManage = true, isOwner = canManage) {
    const params = new URLSearchParams(search);
    return settingsForwardHref({
      context: { ...context(search, canManage, isOwner), query: params },
      hash,
      legacyHref: legacySettingsQueryHome(slug, params),
      search,
    });
  }

  it("stays on Settings for personal URLs", () => {
    expect(forward("", "")).toBeNull();
    expect(forward("", "#profile")).toBeNull();
    expect(forward("codex_connect=success&provider=codex", "#provider-access")).toBeNull();
    expect(forward("", "#not-a-section")).toBeNull();
    expect(forward("", "#leave-workspace", false)).toBeNull();
  });

  it("drops only the category from an old personal link", () => {
    expect(forward("category=personal&provider=codex", "#provider-access")).toBeNull();
    expect(forward("category=integrations&codex_connect=success", "#provider-access")).toBe(
      `${settings}?codex_connect=success#provider-access`,
    );
  });

  it("sends a hash-only link to the section's new page", () => {
    expect(forward("", "#members")).toBe(`${area}/members#members`);
    expect(forward("", "#sandbox")).toBe(`${area}/integrations#sandbox`);
    expect(forward(`factory=${factory}`, "#github")).toBe(
      `${area}/integrations?factory=${factory}#github`,
    );
  });

  it("lets the hash pick the page within an old category", () => {
    expect(forward("category=workspace", "#members")).toBe(`${area}/members#members`);
    expect(forward("category=workspace", "#oauth-clients")).toBe(`${area}/access#oauth-clients`);
    expect(forward("category=workspace", "#danger-zone")).toBe(`${area}#danger-zone`);
    expect(forward("category=workspace", "#danger-zone", true, false)).toBe(
      `${settings}#leave-workspace`,
    );
    expect(forward("", "#danger-zone", false)).toBe(`${settings}#leave-workspace`);
    expect(forward("category=advanced", "#maintenance")).toBe(`${area}/usage#maintenance`);
    expect(forward(`category=advanced&factory=${factory}`, "#run-history")).toBe(
      `${policies}?factory=${factory}#run-retention`,
    );
    expect(forward(`category=advanced&factory=${factory}`, "#run-history", false)).toBe(
      `${area}/usage#usage`,
    );
    expect(forward("category=integrations", "#pipeline", false)).toBe(
      `/w/${slug}/factory?factory=${defaultFactory}`,
    );
  });

  it("falls back to the category's page, keeping an unknown hash", () => {
    expect(forward("category=workspace", "")).toBe(area);
    expect(forward("category=integrations", "#retired")).toBe(`${area}/integrations#retired`);
    expect(forward("github=installed", "")).toBe(`${area}/integrations?github=installed`);
  });
});
