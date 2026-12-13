"use client";

import { useState } from "react";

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
