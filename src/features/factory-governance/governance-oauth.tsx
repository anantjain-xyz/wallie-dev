import type { ReactNode } from "react";

import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import type { GovernanceOAuthData } from "@/features/factory-governance/governance-oauth-data";
import { GovernanceTime } from "@/features/factory-governance/governance-resource-link";
import {
  RegisterWorkspaceOAuthClient,
  RevokeWorkspaceOAuthAccess,
} from "@/features/settings/islands/workspace-oauth-island";
import { Section } from "@/features/settings/settings-ui";
import { factoryCommandLabels } from "@/lib/factory-machine-tokens/contracts";

type ResourceProps = {
  data: GovernanceOAuthData;
  navigation?: ReactNode;
  paged: boolean;
  workspaceId: string;
};

export function RegisteredOAuthClients({ data, navigation, paged, workspaceId }: ResourceProps) {
  return (
    <Section anchorId="oauth-clients" title="OAuth clients">
      <div className="space-y-4">
        <p className="type-secondary text-muted">
          Register an app before members can connect it. A client can cover several factories.
        </p>
        <RegisterWorkspaceOAuthClient options={data.grantOptions} workspaceId={workspaceId} />
        {data.registered.length ? (
          <div className="ui-sheet divide-y divide-border">
            {data.registered.map((client) => (
              <article className="min-w-0 space-y-2 p-3 sm:p-4" key={client.id}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-foreground [overflow-wrap:anywhere]">
                    {client.name}
                  </h3>
                  {client.revoked_at ? (
                    <span className="type-label text-muted">Revoked</span>
                  ) : (
                    <RevokeWorkspaceOAuthAccess
                      command={{ action: "revoke-client", clientId: client.id }}
                      factories={client.factories}
                      name={client.name}
                      workspaceId={workspaceId}
                    />
                  )}
                </div>
                <MetadataList>
                  <MetadataItem label="Factories" value={client.factories.join(", ")} />
                  <MetadataItem
                    label="Scopes"
                    value={client.allowed_scopes
                      .map((scope) => factoryCommandLabels[scope])
                      .join(", ")}
                  />
                  <MetadataItem
                    className="col-span-full"
                    label="Redirect URIs"
                    value={
                      <ul className="[overflow-wrap:anywhere]">
                        {client.redirect_uris.map((uri) => (
                          <li className="font-mono" key={uri}>
                            {uri}
                          </li>
                        ))}
                      </ul>
                    }
                  />
                </MetadataList>
                <details className="type-secondary text-muted">
                  <summary className="min-h-11 w-fit cursor-pointer py-2 hover:text-foreground sm:min-h-8">
                    Technical details
                  </summary>
                  <MetadataList>
                    <MetadataItem
                      label="Client ID"
                      monospace
                      value={
                        <span className="[overflow-wrap:anywhere]" translate="no">
                          {client.id}
                        </span>
                      }
                    />
                    <MetadataItem
                      label="Registered"
                      value={<GovernanceTime value={client.created_at} />}
                    />
                  </MetadataList>
                </details>
              </article>
            ))}
          </div>
        ) : (
          <p className="type-secondary text-muted">
            {paged ? "No OAuth clients on this page." : "No OAuth clients registered yet."}
          </p>
        )}
        {navigation}
      </div>
    </Section>
  );
}

export function ConnectedOAuthClients({
  data,
  memberOptions,
  navigation,
  paged,
  workspaceId,
}: ResourceProps & {
  memberOptions: Array<{ id: string; label: string }>;
}) {
  return (
    <Section
      anchorId="workspace-oauth-connections"
      tagline="Apps that workspace members have authorized to act on their behalf."
      title="App connections"
    >
      {data.connected.length ? (
        <div className="ui-sheet divide-y divide-border">
          {data.connected.map((grant) => {
            const name = grant.client?.name ?? "OAuth client";
            const authorizer = memberOptions.find(
              ({ id }) => id === grant.consenting_member_id,
            )?.label;
            const revoked = grant.revoked_at || grant.client?.revoked_at;
            const expired = Date.parse(grant.expires_at) <= Date.parse(data.asOf);
            return (
              <article className="min-w-0 space-y-2 p-3 sm:p-4" key={grant.id}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-foreground [overflow-wrap:anywhere]">{name}</h3>
                  {revoked || expired ? (
                    <span className="type-label text-muted">
                      {revoked ? "Disconnected" : "Expired"}
                    </span>
                  ) : (
                    <RevokeWorkspaceOAuthAccess
                      authorizer={authorizer}
                      command={{ action: "revoke-grant", grantId: grant.id }}
                      factories={grant.factories.map(({ name }) => name)}
                      name={name}
                      workspaceId={workspaceId}
                    />
                  )}
                </div>
                <MetadataList>
                  <MetadataItem label="Authorized by" value={authorizer ?? "Unavailable"} />
                  <MetadataItem
                    label="Factory permissions"
                    value={
                      grant.factories.length ? (
                        <ul className="space-y-1">
                          {grant.factories.map((factory) => (
                            <li key={factory.id} className="[overflow-wrap:anywhere]">
                              {factory.name} ·{" "}
                              {factory.scopes
                                .map((scope) => factoryCommandLabels[scope])
                                .join(", ")}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        "No current factory access"
                      )
                    }
                  />
                  <MetadataItem
                    label="Connected"
                    value={<GovernanceTime value={grant.created_at} />}
                  />
                  <MetadataItem
                    label="Expires"
                    value={<GovernanceTime value={grant.expires_at} />}
                  />
                </MetadataList>
                <details className="type-secondary text-muted">
                  <summary className="min-h-11 w-fit cursor-pointer py-2 hover:text-foreground sm:min-h-8">
                    Technical details
                  </summary>
                  <MetadataList>
                    <MetadataItem
                      label="Connection ID"
                      monospace
                      value={
                        <span className="[overflow-wrap:anywhere]" translate="no">
                          {grant.id}
                        </span>
                      }
                    />
                  </MetadataList>
                </details>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="type-secondary text-muted">
          {paged ? "No app connections on this page." : "No app connections recorded yet."}
        </p>
      )}
      {navigation}
    </Section>
  );
}
