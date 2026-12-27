import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { linearCatalogProvider } from "@/lib/connectors/setup-providers";
import { encryptSecretValue } from "@/lib/secrets/crypto";

import { openConnectorConformanceTransport } from "../../../test/release/connector-conformance-transport";

const linearApiKey = "synthetic-linear-key";

beforeEach(() => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("the release fixture answers the Linear request that connecting a workspace makes", async () => {
  const tenantId = randomUUID();
  const transport = await openConnectorConformanceTransport({
    scope: {
      github: {
        installationId: 1,
        tenantId: 2,
        repositoryId: 3,
        repositoryName: "wallie-fixture/connector",
        actorId: 4,
        labelId: 6,
        sourceKind: "issue",
        installationLocalId: randomUUID(),
        repositoryLocalId: randomUUID(),
        resourceId: randomUUID(),
        actorLinkId: randomUUID(),
      },
      linear: {
        tenantId,
        viewerId: randomUUID(),
        teamId: randomUUID(),
        issueId: randomUUID(),
        stateId: randomUUID(),
        toStateId: randomUUID(),
        creatorId: randomUUID(),
        projectId: null,
        labelId: null,
        installationId: randomUUID(),
        resourceId: randomUUID(),
        actorLinkId: randomUUID(),
      },
    },
    appId: 5,
    appUrl: "http://127.0.0.1:3000/",
    supabaseUrl: "http://127.0.0.1:54321/",
    linearApiKey,
  });
  vi.stubGlobal("fetch", transport.fetch);
  try {
    const authority = await linearCatalogProvider(
      encryptSecretValue(linearApiKey),
      AbortSignal.timeout(5_000),
    ).connectAuthority();
    // Connecting requires the key's user to be a Linear admin.
    expect(authority).toEqual({ id: tenantId, label: "Wallie M13 fixture", admin: true });
    transport.assertHealthy();
  } finally {
    await transport.close();
  }
});
