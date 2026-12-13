import type { ConnectorInventory } from "@/lib/connectors/diagnostics-contracts";

const installationId = "44444444-4444-4444-8444-444444444441";
const resourceId = "44444444-4444-4444-8444-444444444442";

/** Fixture states for `/dev/connectors?state=…`; each answers the connector requests in the browser. */
export const connectorFixtureStates = {
  /** A GitHub repository whose mapping is disabled, so a workspace admin can release it. */
  "disabled-mapping": {
    canConfigure: true,
    installations: [
      {
        id: installationId,
        provider: "github",
        generation: 3,
        status: "connected",
        externalTenantId: "8421",
        externalInstallationId: "9001",
      },
    ],
    resources: [
      {
        id: resourceId,
        installationId,
        provider: "github",
        kind: "repository",
        externalId: "70001",
        label: "northwind/storefront",
        mappingRevision: 4,
        enabled: false,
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
