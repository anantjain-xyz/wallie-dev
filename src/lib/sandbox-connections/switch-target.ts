import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";
import type { SandboxProvider } from "@/lib/sandbox/types";

/**
 * Whether the workspace could switch to a provider other than this one, which takes a
 * connected connection on an enabled provider. The default needs switching before it is
 * disconnected only when there is one; the server and the UI both decide with this.
 */
export function hasOtherConnectedSandboxProvider(
  settings: Pick<SandboxSettingsResponse, "connections" | "enabledProviders">,
  provider: SandboxProvider,
): boolean {
  return settings.enabledProviders.some(
    (candidate) =>
      candidate !== provider && settings.connections[candidate]?.status === "connected",
  );
}
