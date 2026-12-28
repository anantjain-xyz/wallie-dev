import type { ConnectorInventory } from "@/lib/connectors/diagnostics-contracts";

const installationId = "44444444-4444-4444-8444-444444444441";

const githubInstallation = {
  id: installationId,
  provider: "github",
  generation: 3,
  status: "connected",
  externalTenantId: "8421",
  externalInstallationId: "9001",
} as const;

const githubRepository = {
  id: "44444444-4444-4444-8444-444444444442",
  installationId,
  provider: "github",
  kind: "repository",
  externalId: "70001",
  label: "northwind/storefront",
  mappingRevision: 4,
  connectionStatus: "connected",
} as const;

/** Fixture states for `/dev/connectors?state=…`; each answers the connector requests in the browser. */
export const connectorFixtureStates = {
  /** A GitHub repository whose mapping is disabled, so a workspace admin can release it. */
  "disabled-mapping": {
    canConfigure: true,
    installations: [githubInstallation],
    resources: [{ ...githubRepository, enabled: false, githubRequests: [] }],
  },
  /** A saved GitHub request label whose rule a new factory release turned off. */
  "github-request-off": {
    canConfigure: true,
    installations: [githubInstallation],
    resources: [
      {
        ...githubRepository,
        enabled: true,
        githubRequests: [{ sourceKind: "issue", revision: 2, enabled: false, labelId: 90 }],
      },
    ],
  },
  /**
   * No Linear connector yet. Connecting Linear is refused because another
   * workspace holds the organization and the saved key is not a Linear admin's.
   */
  "linear-admin-required": { canConfigure: true, installations: [], resources: [] },
  /** The Linear key was replaced after the connector was set up, so it must be reconnected. */
  "linear-key-replaced": {
    canConfigure: true,
    installations: [
      {
        id: "55555555-5555-4555-8555-555555555550",
        provider: "linear",
        generation: 1,
        status: "credential_unavailable",
        externalTenantId: "55555555-5555-4555-8555-555555555551",
        externalInstallationId: "55555555-5555-4555-8555-555555555551",
      },
    ],
    resources: [],
  },
  /** Saved Linear issue rules that a new factory release turned off. */
  "linear-intake-off": {
    canConfigure: true,
    installations: [
      {
        id: "55555555-5555-4555-8555-555555555550",
        provider: "linear",
        generation: 1,
        status: "connected",
        externalTenantId: "55555555-5555-4555-8555-555555555551",
        externalInstallationId: "55555555-5555-4555-8555-555555555551",
      },
    ],
    resources: [
      {
        id: "55555555-5555-4555-8555-555555555553",
        installationId: "55555555-5555-4555-8555-555555555550",
        provider: "linear",
        kind: "team",
        externalId: "55555555-5555-4555-8555-555555555552",
        label: "Platform",
        mappingRevision: 1,
        enabled: true,
        connectionStatus: "connected",
        githubRequests: [],
      },
    ],
  },
} satisfies Record<string, ConnectorInventory>;

export type ConnectorFixtureState = keyof typeof connectorFixtureStates;

export function isConnectorFixtureState(state: string | undefined): state is ConnectorFixtureState {
  return state !== undefined && Object.hasOwn(connectorFixtureStates, state);
}
