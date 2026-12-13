import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";
import { FactoryConnectorsView } from "@/features/factory-connectors/connectors-page-view";

import { isConnectorFixtureState } from "./connector-fixture-states";
import { ConnectorInventoryFixture } from "./connector-inventory-fixture";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const factories = [
  { id: "22222222-2222-4222-8222-222222222222", name: "Product factory" },
  { id: "33333333-3333-4333-8333-333333333333", name: "Support factory" },
] as const;

/**
 * The real Factory → Connectors view with fixture factories, for visual review
 * without a database. Connector API requests are left to the browser (or a test) to answer,
 * unless `?state=` names a fixture state (for example `disabled-mapping`).
 */
export default async function ConnectorsPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{ factory?: string; role?: string; state?: string }>;
}) {
  if (isProductionDeploy()) notFound();

  const { factory: requested, role, state } = await searchParams;
  const factory = factories.find(({ id }) => id === requested) ?? factories[0];
  const view = (
    <FactoryConnectorsView
      factory={{ ...factory, canManage: role !== "member" }}
      workspaceId={workspaceId}
      workspaceSlug="northwind"
    />
  );
  return (
    <main id="main-content">
      {isConnectorFixtureState(state) ? (
        <ConnectorInventoryFixture factoryId={factory.id} state={state} workspaceId={workspaceId}>
          {view}
        </ConnectorInventoryFixture>
      ) : (
        view
      )}
    </main>
  );
}
