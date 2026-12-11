import type { AgentProvider } from "@/lib/agent-config/contracts";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";
import type { SandboxProvider } from "@/lib/sandbox/types";

/**
 * Where a factory's sandbox check stands for one sandbox connection.
 * `stale` means the latest check ran against another provider or an earlier
 * connection revision, so it no longer lets runs start.
 */
export type FactoryConnectionCheckStatus = "passing" | "stale" | "failed" | "running" | "never_run";

export type FactoryConnectionCheckRuntime = {
  provider: AgentProvider;
  model: string;
  /** The definition's own agent, as opposed to a stage override. */
  isDefinitionAgent: boolean;
  stageNames: string[];
  latestCheck: SandboxCapabilityCheckState | null;
  status: FactoryConnectionCheckStatus;
};

export type FactoryConnectionCheckDefinition = {
  /** `revision` is the live release; `draft` is the unpublished draft on top of it. */
  kind: "revision" | "draft";
  id: string;
  /** The live release's activation number; null for a draft. */
  activationNumber: number | null;
  repository: { id: string; fullName: string | null };
  runtimes: FactoryConnectionCheckRuntime[];
};

export type FactoryConnectionCheckFactory = {
  id: string;
  name: string;
  isDefault: boolean;
  definitions: FactoryConnectionCheckDefinition[];
};

export type SandboxConnectionFactoryChecksResponse = {
  provider: SandboxProvider;
  /** The connected revision checks must match; null when the provider is not connected. */
  connectionRevision: string | null;
  /** False for a legacy workspace whose factories have no saved definition yet. */
  hasFactoryDefinitions: boolean;
  factories: FactoryConnectionCheckFactory[];
};

export function factoryConnectionCheckStatus(
  check: Pick<
    SandboxCapabilityCheckState,
    "sandboxConnectionRevision" | "sandboxProvider" | "status"
  > | null,
  connection: { provider: SandboxProvider; revision: string | null },
): FactoryConnectionCheckStatus {
  if (!check) return "never_run";
  if (check.status === "running") return "running";
  if (
    !connection.revision ||
    check.sandboxProvider !== connection.provider ||
    check.sandboxConnectionRevision !== connection.revision
  ) {
    return "stale";
  }
  return check.status === "success" ? "passing" : "failed";
}
