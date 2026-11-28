import type {
  SandboxCapabilityCheckState,
  SandboxCapabilityName,
  SandboxCapabilityResult,
} from "@/lib/sandbox-capabilities/contracts";

export const capabilityNames = {
  git: "Git",
  node: "Node.js",
  packageManager: "Package manager",
  agentCli: "Agent CLI",
  codexExternalSandbox: "Codex external sandbox",
  playwrightPackage: "Playwright",
  chromium: "Chromium",
  screenshotSmoke: "Screenshot test",
} satisfies Record<SandboxCapabilityName, string>;

export function sandboxCheckCredentialExpired(check: SandboxCapabilityCheckState | null) {
  return (
    check?.status === "error" &&
    ((check.agentProvider === "codex" &&
      check.errorText ===
        "The saved Codex credential has expired. Update the Codex credential in Settings.") ||
      (check.agentProvider === "cursor" &&
        check.errorText === "The Cursor connection expired. Reconnect Cursor in Settings."))
  );
}

export function sandboxCapabilityDetail(result: SandboxCapabilityResult | undefined) {
  if (!result?.detail) return "No detail recorded.";
  if (result.ok) return "This check passed.";
  if (result.detail === "Skipped because Playwright package is unavailable.") return result.detail;
  if (result.detail === "node: command not found")
    return "Node.js isn’t available in this sandbox.";
  return "This check didn’t pass. Review the sandbox configuration before running it again.";
}
