"use client";

import { useState } from "react";

import { connectorSetupErrorCodes } from "@/lib/connectors/setup-contracts";

import { connectorFixtureStates, type ConnectorFixtureState } from "./connector-fixture-states";

/** Answers the factory's connector inventory and delivery history requests with fixture data. */
export function ConnectorInventoryFixture({
  children,
  factoryId,
  state,
  workspaceId,
}: {
  children: React.ReactNode;
  factoryId: string;
  state: ConnectorFixtureState;
  workspaceId: string;
}) {
  useState(() => {
    if (typeof window === "undefined") return null;
    const endpoint = `/api/workspaces/${workspaceId}/factories/${factoryId}/connectors`;
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, window.location.origin).pathname;
      if (path === endpoint) return Promise.resolve(Response.json(connectorFixtureStates[state]));
      if (state === "linear-admin-required" && path === `${endpoint}/catalog`) {
        return Promise.resolve(
          Response.json({
            provider: "linear",
            kind: "team",
            tenant: { id: "55555555-5555-4555-8555-555555555551", label: "Northwind" },
            resources: [{ id: "55555555-5555-4555-8555-555555555552", label: "Platform" }],
            nextCursor: null,
          }),
        );
      }
      if (state === "github-request-off" && path === `${endpoint}/catalog`) {
        const kind = new URL(url, window.location.origin).searchParams.get("kind");
        return Promise.resolve(
          Response.json({
            provider: "github",
            kind,
            tenant: { id: "8421", label: "northwind" },
            resources:
              kind === "label"
                ? [{ id: "90", label: "wallie" }]
                : [{ id: "70001", label: "northwind/storefront" }],
            nextCursor: null,
          }),
        );
      }
      if (state === "linear-intake-off") {
        const policy = { revision: 2, mappingRevision: 1 };
        if (init?.method === "PUT" && /\/linear-(discovery|outbound)\//.test(path)) {
          const { expectedRevision } = JSON.parse(String(init.body)) as {
            expectedRevision: number;
          };
          return Promise.resolve(Response.json({ revision: expectedRevision + 1 }));
        }
        if (path.includes("/linear-discovery/"))
          return Promise.resolve(
            Response.json({
              ...policy,
              enabled: false,
              stateIds: ["55555555-5555-4555-8555-555555555554"],
              labelId: null,
              serviceActorId: null,
            }),
          );
        if (path.includes("/linear-outbound/"))
          return Promise.resolve(
            Response.json({ ...policy, commentsEnabled: true, statusMapping: null }),
          );
        if (path === `${endpoint}/catalog`) {
          const kind = new URL(url, window.location.origin).searchParams.get("kind");
          return Promise.resolve(
            Response.json({
              provider: "linear",
              kind,
              tenant: { id: "55555555-5555-4555-8555-555555555551", label: "Northwind" },
              resources:
                kind === "state"
                  ? [{ id: "55555555-5555-4555-8555-555555555554", label: "Todo" }]
                  : kind === "label"
                    ? [{ id: "55555555-5555-4555-8555-555555555555", label: "wallie" }]
                    : [{ id: "55555555-5555-4555-8555-555555555552", label: "Platform" }],
              nextCursor: null,
            }),
          );
        }
      }
      if (state === "linear-admin-required" && path === `${endpoint}/setup`) {
        return Promise.resolve(
          Response.json(
            {
              code: "linear_admin_required",
              error: connectorSetupErrorCodes.linear_admin_required,
            },
            { status: 403 },
          ),
        );
      }
      if (path.startsWith(`${endpoint}/`) && path.endsWith("/deliveries")) {
        return Promise.resolve(
          Response.json({ deliveries: [], nextCursor: null, linearDiscovery: null }),
        );
      }
      return realFetch(input, init);
    };
    return null;
  });
  return children;
}
