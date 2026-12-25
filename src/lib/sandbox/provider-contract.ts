import type { SandboxCapabilityName } from "@/lib/sandbox-capabilities/contracts";

import {
  SANDBOX_PROVIDER_IDS,
  type AgentProvider,
  type SandboxConnection,
  type SandboxProvider,
  type SandboxProviderDriver,
} from "./types";

export type ExplicitCapability<T> =
  | { state: "supported"; value: T }
  | { reason: string; state: "unsupported" };

export type SandboxProviderOperation =
  | "acquire"
  | "listRunning"
  | "hasRecoverableSource"
  | "stopById"
  | "validate";

type ProviderDriverLoader = () => Promise<SandboxProviderDriver>;

export interface ProviderContract {
  capabilityProbes: {
    required: readonly SandboxCapabilityName[];
    requiredByAgent: Record<AgentProvider, readonly SandboxCapabilityName[]>;
  };
  credentials: {
    secretFields: readonly string[];
  };
  deadlines: Record<SandboxProviderOperation, number>;
  driver: {
    load: ProviderDriverLoader;
  };
  enablementPolicy: {
    defaultEnabled: boolean;
    environmentVariable: "WALLIE_ENABLED_SANDBOX_PROVIDERS";
    kind: "environment-allowlist";
  };
  label: string;
  reaper: ExplicitCapability<{
    kind: "revision-aware-provider-list";
    owner: "reapOrphanSandboxes";
  }>;
}

const REQUIRED_CAPABILITY_PROBES = [
  "git",
  "node",
  "packageManager",
  "agentCli",
  "playwrightPackage",
  "chromium",
  "screenshotSmoke",
] as const satisfies readonly SandboxCapabilityName[];

const REQUIRED_AGENT_CAPABILITY_PROBES = {
  "claude-code": [],
  codex: ["codexExternalSandbox"],
  cursor: [],
  opencode: [],
  pi: [],
} as const satisfies Record<AgentProvider, readonly SandboxCapabilityName[]>;

const DEFAULT_DEADLINES = {
  acquire: 30 * 60_000,
  listRunning: 30_000,
  hasRecoverableSource: 30_000,
  stopById: 30_000,
  validate: 15_000,
} as const satisfies Record<SandboxProviderOperation, number>;

const DAYTONA_DEADLINES = {
  ...DEFAULT_DEADLINES,
  // Daytona provisioning is capped at 30 minutes in the driver. Reserve the
  // remaining window for driver loading, ownership publication, and setup.
  acquire: 45 * 60_000,
  // Daytona's delete call has its own 60-second timeout. Keep the provider
  // contract outside that window so the SDK can finish or fail first.
  stopById: 65_000,
} as const satisfies Record<SandboxProviderOperation, number>;

const ENABLEMENT_POLICY = {
  defaultEnabled: true,
  environmentVariable: "WALLIE_ENABLED_SANDBOX_PROVIDERS",
  kind: "environment-allowlist",
} as const;

export const SANDBOX_PROVIDER_CONTRACTS = {
  daytona: {
    capabilityProbes: {
      required: REQUIRED_CAPABILITY_PROBES,
      requiredByAgent: REQUIRED_AGENT_CAPABILITY_PROBES,
    },
    credentials: {
      secretFields: ["apiKey"],
    },
    deadlines: DAYTONA_DEADLINES,
    driver: {
      load: async () => (await import("./daytona")).daytonaSandboxDriver,
    },
    enablementPolicy: ENABLEMENT_POLICY,
    label: "Daytona",
    reaper: {
      state: "supported",
      value: {
        kind: "revision-aware-provider-list",
        owner: "reapOrphanSandboxes",
      },
    },
  },
  e2b: {
    capabilityProbes: {
      required: REQUIRED_CAPABILITY_PROBES,
      requiredByAgent: REQUIRED_AGENT_CAPABILITY_PROBES,
    },
    credentials: {
      secretFields: ["apiKey"],
    },
    deadlines: DEFAULT_DEADLINES,
    driver: {
      load: async () => (await import("./e2b")).e2bSandboxDriver,
    },
    enablementPolicy: ENABLEMENT_POLICY,
    label: "E2B",
    reaper: {
      state: "supported",
      value: {
        kind: "revision-aware-provider-list",
        owner: "reapOrphanSandboxes",
      },
    },
  },
  vercel: {
    capabilityProbes: {
      required: REQUIRED_CAPABILITY_PROBES,
      requiredByAgent: REQUIRED_AGENT_CAPABILITY_PROBES,
    },
    credentials: {
      secretFields: ["token"],
    },
    deadlines: DEFAULT_DEADLINES,
    driver: {
      load: async () => (await import("./vercel")).vercelSandboxDriver,
    },
    enablementPolicy: ENABLEMENT_POLICY,
    label: "Vercel Sandbox",
    reaper: {
      state: "supported",
      value: {
        kind: "revision-aware-provider-list",
        owner: "reapOrphanSandboxes",
      },
    },
  },
} satisfies Record<SandboxProvider, ProviderContract>;

export function getSandboxProviderContract(provider: SandboxProvider): ProviderContract {
  return SANDBOX_PROVIDER_CONTRACTS[provider];
}

export function listSandboxProviders(): SandboxProvider[] {
  return [...SANDBOX_PROVIDER_IDS];
}

export function providerLabel(provider: SandboxProvider): string {
  return getSandboxProviderContract(provider).label;
}

type ConnectionFor<Provider extends SandboxProvider> = Extract<
  SandboxConnection,
  { provider: Provider }
>;

// This type assertion is the single generic boundary between the exhaustive
// registry and a connection-narrowed driver selected by its discriminant.
export async function loadSandboxProviderDriver<Provider extends SandboxProvider>(
  provider: Provider,
): Promise<SandboxProviderDriver<ConnectionFor<Provider>>> {
  return (await getSandboxProviderContract(provider).driver.load()) as SandboxProviderDriver<
    ConnectionFor<Provider>
  >;
}
