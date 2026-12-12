import { FACTORY_ROW_ANCHOR_PREFIX } from "@/features/settings/factory-row-anchor";
import {
  FACTORY_LINEAR_STAGE_ROUTING_ANCHOR,
  factoryDeliveryPolicyPath,
  factoryLinearStageRoutingPath,
  factoryRunRetentionPath,
} from "@/lib/factory-section-routes";
import {
  factorySettingsPath,
  personalSettingsPath,
  workspaceAppConnectionsPath,
  workspaceAreaPath,
  workspaceArchivedFactoryPath,
  workspaceConnectorsPath,
  workspaceDangerZonePath,
  workspaceFactoriesPath,
  workspaceFactoryDefinitionPath,
  workspaceFactoryListPath,
  workspaceFactoryPath,
  workspaceFactoryRowPath,
  workspaceGeneralPath,
  workspaceIntegrationsPath,
  workspaceMembersPath,
  workspaceOAuthClientsPath,
  workspacePersonalSlackPath,
  workspaceSettingsPath,
  workspaceUsageAndRetentionPath,
} from "@/lib/routes";

/*
 * Where every section that used to be on the Settings page lives now.
 *
 * Settings is personal only. Its workspace sections moved to the Workspace area
 * (`/w/<slug>/workspace/...`) and its per-factory sections under Factory
 * (`?factory=<id>`). Old bookmarks, in-app links and OAuth returns still carry
 * the old `?category=` and `#anchor`, so this one table drives both forwards:
 * the Settings page's server redirect for the query, and its client forward for
 * the hash, which the server never sees. Every destination comes from a
 * `src/lib/routes.ts` or `src/lib/factory-section-routes.ts` helper, so when a
 * destination moves, only its helper changes. Plain module: server and client
 * code both import it; the app shell does not.
 */

export type SettingsHomeScope = "personal" | "workspace" | "factory";

type QueryReader = Pick<URLSearchParams, "get">;

/** What an old Settings URL carried, and who is following it. */
export type SettingsHomeContext = {
  workspaceSlug: string;
  /** Workspace owner or admin: the role the old section checked. */
  canManage: boolean;
  /** The workspace default factory, for per-factory homes when the old URL names none. */
  defaultFactoryId?: string;
  /** Workspace owner: the one role that deletes the workspace rather than leaving it. */
  isOwner?: boolean;
  /** The old URL's query string. */
  query: QueryReader;
};

type SettingsHome = {
  scope: SettingsHomeScope;
  href: (context: SettingsHomeContext) => string;
  /**
   * Set while the section still waits for its final home: the href is the
   * section's current place, and the note says what moves it.
   */
  pending?: string;
};

function read(query: QueryReader, key: string) {
  return query.get(key) || undefined;
}

/** The factory an old per-factory link meant: its `?factory=`, else the default factory. */
function scopedFactory({ defaultFactoryId, query }: SettingsHomeContext) {
  return read(query, "factory") ?? defaultFactoryId;
}

const personal = (href: SettingsHome["href"]): SettingsHome => ({ scope: "personal", href });
const workspace = (href: SettingsHome["href"], pending?: string): SettingsHome => ({
  scope: "workspace",
  href,
  ...(pending ? { pending } : {}),
});
const factory = (href: SettingsHome["href"], pending?: string): SettingsHome => ({
  scope: "factory",
  href,
  ...(pending ? { pending } : {}),
});

const PENDING_DEFAULT_FACTORY =
  "Default-factory editor kept in Workspace → Integrations until it moves under Factory.";

const integrations = (section: Parameters<typeof workspaceIntegrationsPath>[1]) =>
  workspace(({ workspaceSlug, query }) =>
    workspaceIntegrationsPath(workspaceSlug, section, { factory: read(query, "factory") }),
  );

const defaultFactoryEditor = (section: Parameters<typeof factorySettingsPath>[1]) =>
  factory(
    ({ workspaceSlug }) => factorySettingsPath(workspaceSlug, section),
    PENDING_DEFAULT_FACTORY,
  );

/**
 * Every Settings anchor and legacy alias, keyed by the hash an old link carries.
 * Exported for the tests, which check each row.
 */
export const SETTINGS_SECTION_HOMES = {
  // Personal: stays on Settings.
  profile: personal(({ workspaceSlug }) => personalSettingsPath(workspaceSlug, "profile")),
  "provider-access": personal(({ workspaceSlug, query }) =>
    personalSettingsPath(workspaceSlug, "provider-access", { provider: read(query, "provider") }),
  ),
  "slack-account": personal(({ workspaceSlug, query }) =>
    workspacePersonalSlackPath(workspaceSlug, read(query, "slackResult")),
  ),
  "connected-clients": personal(({ workspaceSlug, query }) =>
    personalSettingsPath(workspaceSlug, "connected-apps", {
      afterOAuthGrant: read(query, "afterOAuthGrant"),
      oauthView: read(query, "oauthView") === "history" ? "history" : undefined,
    }),
  ),
  "leave-workspace": personal(({ workspaceSlug }) =>
    personalSettingsPath(workspaceSlug, "leave-workspace"),
  ),

  // Workspace → General. The old Danger zone held Delete workspace for the owner and Leave
  // workspace for everyone else; leaving is personal, so it is on Settings now.
  workspace: workspace(({ workspaceSlug }) => workspaceGeneralPath(workspaceSlug)),
  "danger-zone": workspace(({ isOwner, workspaceSlug }) =>
    isOwner
      ? workspaceDangerZonePath(workspaceSlug)
      : personalSettingsPath(workspaceSlug, "leave-workspace"),
  ),

  // Workspace → Members.
  members: workspace(({ workspaceSlug }) => workspaceMembersPath(workspaceSlug)),

  // Workspace → Factories.
  factories: workspace(({ workspaceSlug, query }) =>
    workspaceFactoryListPath(workspaceSlug, read(query, "factory")),
  ),
  "factory-setup": workspace(({ workspaceSlug, query }) =>
    workspaceFactoriesPath(workspaceSlug, read(query, "factory")),
  ),
  "factory-management": workspace(({ workspaceSlug, query }) => {
    const managed = read(query, "manageFactory");
    // The Factories page forwards an active factory to its Access page, as Settings did.
    return managed
      ? workspaceArchivedFactoryPath(workspaceSlug, managed)
      : workspaceFactoryListPath(workspaceSlug);
  }),

  // Workspace → OAuth clients (owners and admins; others see the page's notice).
  "oauth-clients": workspace(({ workspaceSlug, query }) =>
    workspaceOAuthClientsPath(workspaceSlug, {
      afterOAuthClient: read(query, "afterOAuthClient"),
      afterOAuthGrant: read(query, "afterOAuthGrant"),
    }),
  ),
  "workspace-oauth-connections": workspace(({ workspaceSlug, query }) =>
    workspaceAppConnectionsPath(workspaceSlug, {
      afterOAuthClient: read(query, "afterOAuthClient"),
      afterOAuthGrant: read(query, "afterOAuthGrant"),
    }),
  ),

  // Workspace → Integrations.
  github: integrations("github"),
  repository: integrations("repositories"),
  linear: integrations("linear"),
  "linear-routing": integrations("linear"),
  sandbox: integrations("sandbox"),
  vercel: integrations("sandbox"),
  "run-concurrency": integrations("run-concurrency"),
  "workspace-secrets": integrations("workspace-secrets"),
  secrets: integrations("workspace-secrets"),
  verify: integrations("verify-setup"),
  "cloud-execution": integrations("verify-setup"),

  // Workspace → Usage & retention (exports and maintenance are owners and admins only).
  usage: workspace(({ workspaceSlug }) => workspaceUsageAndRetentionPath(workspaceSlug, "usage")),
  maintenance: workspace(({ workspaceSlug }) =>
    workspaceUsageAndRetentionPath(workspaceSlug, "maintenance"),
  ),

  // Factory.
  // "Retention and exports" was mostly the per-factory retention form (with its `?factory=`
  // picker), so it goes to that factory's Policies page. Policies, like the old section, is
  // owners and admins only; anyone else lands on Usage instead of a page they cannot open.
  // Workspace-wide exports stayed on Usage, so without any factory it goes there.
  "run-history": factory((context) => {
    const factoryId = scopedFactory(context);
    if (!context.canManage) return workspaceUsageAndRetentionPath(context.workspaceSlug, "usage");
    return factoryId
      ? factoryRunRetentionPath(context.workspaceSlug, factoryId)
      : workspaceUsageAndRetentionPath(context.workspaceSlug, "run-exports");
  }),
  // Stage routing is on Factory → Connectors, which every member can open (read only unless
  // they manage the factory), as the old Linear section was.
  "linear-stage-routing": factory((context) => {
    const factoryId = scopedFactory(context);
    return factoryId
      ? factoryLinearStageRoutingPath(context.workspaceSlug, factoryId)
      : `${workspaceConnectorsPath(context.workspaceSlug)}#${FACTORY_LINEAR_STAGE_ROUTING_ANCHOR}`;
  }),
  // Delivery policy is on Factory → Policies (owners and admins; a factory without a
  // definition links back to its workspace-wide editor in Workspace → Integrations). Others
  // land on the factory's read-only Overview.
  "delivery-policy": factory((context) => {
    const factoryId = scopedFactory(context);
    if (!context.canManage) {
      return workspaceFactoryPath(context.workspaceSlug, { factory: factoryId });
    }
    return factoryId
      ? factoryDeliveryPolicyPath(context.workspaceSlug, factoryId)
      : factorySettingsPath(context.workspaceSlug, "delivery-policy");
  }),
  "connector-resources": factory(({ workspaceSlug, query }) =>
    workspaceConnectorsPath(workspaceSlug, {
      factory: read(query, "factory"),
      connector: read(query, "connector"),
      slackResult: read(query, "slackResult"),
    }),
  ),
  // The pipeline is edited in Runtime & Releases (owners and admins) and summarised, read only,
  // on the factory's Overview for everyone else.
  pipeline: factory((context) =>
    context.canManage
      ? `${workspaceFactoryDefinitionPath(context.workspaceSlug, { factory: scopedFactory(context) })}#definition-field-stages`
      : workspaceFactoryPath(context.workspaceSlug, { factory: scopedFactory(context) }),
  ),
  "factory-configuration": defaultFactoryEditor("default-factory"),
  runtime: defaultFactoryEditor("agent-runtime"),
  "coding-agent": defaultFactoryEditor("execution-budgets"),
} as const satisfies Record<string, SettingsHome>;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

export function isFactoryRowAnchor(anchor: string) {
  return (
    anchor.startsWith(FACTORY_ROW_ANCHOR_PREFIX) &&
    UUID.test(anchor.slice(FACTORY_ROW_ANCHOR_PREFIX.length))
  );
}

function anchorOf(hash: string) {
  try {
    return decodeURIComponent(hash.replace(/^#/u, ""));
  } catch {
    return "";
  }
}

/** The new home of an old Settings `#anchor`, or null when the anchor is not a Settings one. */
export function settingsAnchorHome(
  hash: string,
  context: SettingsHomeContext,
): { scope: SettingsHomeScope; href: string } | null {
  const anchor = anchorOf(hash);
  if (isFactoryRowAnchor(anchor)) {
    return {
      scope: "workspace",
      href: workspaceFactoryRowPath(
        context.workspaceSlug,
        anchor.slice(FACTORY_ROW_ANCHOR_PREFIX.length),
      ),
    };
  }
  if (!Object.hasOwn(SETTINGS_SECTION_HOMES, anchor)) return null;
  const home: SettingsHome = SETTINGS_SECTION_HOMES[anchor as keyof typeof SETTINGS_SECTION_HOMES];
  return { scope: home.scope, href: home.href(context) };
}

/**
 * The legacy `?category=` values whose sections left Settings. These strings are legacy input
 * only: nothing builds a Settings URL with a category any more, but old bookmarks and links
 * still carry one, so they stay here and in the tests.
 */
const MOVED_CATEGORIES = ["integrations", "workspace", "advanced"] as const;
type MovedCategory = (typeof MOVED_CATEGORIES)[number];

function movedCategory(query: QueryReader): MovedCategory | null {
  const category = read(query, "category");
  if (category) {
    return MOVED_CATEGORIES.includes(category as MovedCategory)
      ? (category as MovedCategory)
      : null;
  }
  // Before Settings became personal, a URL without a category opened Integrations; the GitHub
  // install callback relied on that. Only workspace pages read these parameters.
  if (read(query, "github")) return "integrations";
  if (read(query, "manageFactory") || read(query, "afterOAuthClient")) return "workspace";
  return null;
}

/**
 * Where an old Settings URL goes, judged from its query alone (the server never sees the
 * hash), or null when it is a Settings URL. The hash is then forwarded on the client by
 * `settingsForwardHref`.
 */
export function legacySettingsQueryHome(workspaceSlug: string, query: QueryReader): string | null {
  // Factory connectors moved to Factory → Connectors. Only that section read `connector`, and
  // only its Slack install return carried `slackResult` under Integrations.
  if (
    read(query, "connector") ||
    (read(query, "slackResult") && read(query, "category") === "integrations")
  ) {
    return SETTINGS_SECTION_HOMES["connector-resources"].href({
      workspaceSlug,
      canManage: false,
      query,
    });
  }
  switch (movedCategory(query)) {
    case "integrations":
      return workspaceAreaPath(workspaceSlug, "integrations", {
        factory: read(query, "factory"),
        github: read(query, "github"),
      });
    case "advanced":
      // Usage is workspace-wide; a `#run-history` hash still reaches the factory's retention.
      return workspaceAreaPath(workspaceSlug, "usage");
    case "workspace": {
      const manageFactory = read(query, "manageFactory");
      if (manageFactory) return workspaceAreaPath(workspaceSlug, "factories", { manageFactory });
      const afterOAuthClient = read(query, "afterOAuthClient");
      const afterOAuthGrant = read(query, "afterOAuthGrant");
      if (afterOAuthClient || afterOAuthGrant) {
        return workspaceAreaPath(workspaceSlug, "access", { afterOAuthClient, afterOAuthGrant });
      }
      const factoryId = read(query, "factory");
      if (factoryId) return workspaceAreaPath(workspaceSlug, "factories", { factory: factoryId });
      return workspaceAreaPath(workspaceSlug, "general");
    }
    default:
      return null;
  }
}

/** The Settings URL without the legacy `category` parameter, keeping everything else. */
function personalSettingsHref(workspaceSlug: string, search: string, hash: string) {
  const query = new URLSearchParams(search);
  query.delete("category");
  const serialized = query.toString();
  return `${workspaceSettingsPath(workspaceSlug)}${serialized ? `?${serialized}` : ""}${hash}`;
}

/**
 * Where the Settings page should send the browser now that the hash is known, or null to stay.
 * `legacyHref` is the server's `legacySettingsQueryHome` result for this URL.
 */
export function settingsForwardHref({
  context,
  hash,
  legacyHref,
  search,
}: {
  context: SettingsHomeContext;
  hash: string;
  legacyHref: string | null;
  /** The current query string, with or without its leading `?`. */
  search: string;
}): string | null {
  const home = hash ? settingsAnchorHome(hash, context) : null;
  if (home?.scope === "personal") {
    // Personal sections stay; an old `?category=…#profile` link only loses its category.
    return legacyHref ? personalSettingsHref(context.workspaceSlug, search, hash) : null;
  }
  if (home) return home.href;
  if (!legacyHref) return null;
  return hash && !legacyHref.includes("#") ? `${legacyHref}${hash}` : legacyHref;
}
