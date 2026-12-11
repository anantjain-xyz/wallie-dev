import type { AgentProvider } from "@/lib/agent-config/contracts";

/** Scope availability for a nonempty approved MCP manifest. */
export function unavailableMcpAdapterReason(provider: AgentProvider): string | undefined {
  switch (provider) {
    case "cursor":
      return "Cursor MCP is unavailable because Wallie cannot isolate team marketplace tools in the Cursor CLI. Choose a supported agent or remove the MCP bindings.";
    case "pi":
      return "Pi MCP is unavailable because Wallie does not yet pin approved operations for the Pi CLI. Choose a supported agent or remove the MCP bindings.";
    default:
      return undefined;
  }
}
