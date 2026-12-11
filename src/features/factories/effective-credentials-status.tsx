import Link from "next/link";

import { Status, type StatusValue } from "@/components/ui/status";
import type { AgentProvider } from "@/lib/agent-config/contracts";
import {
  agentProviderLabel,
  sandboxProviderLabel,
  type CredentialMode,
} from "@/features/factories/effective-credentials-copy";
import type {
  EffectiveCredentialStatus,
  EffectiveSandboxStatus,
} from "@/lib/factory-definitions/effective-credentials-contracts";

/**
 * Chips and fix-it links for a factory's effective credentials, shared by
 * Factory Overview and the Runtime & Releases execution profile. Member-run
 * status is always the viewer's own; nothing here names another member.
 */

type Chip = { label: string; value: StatusValue; description: string };
type ChipLink = { href: string; label: string };

export function credentialChip(
  mode: CredentialMode,
  status: EffectiveCredentialStatus,
  provider: AgentProvider,
): Chip {
  const name = agentProviderLabel(provider);
  if (status === "profile_unavailable") {
    return {
      label: "Unavailable",
      value: "blocked",
      description: `This release’s ${name} runtime can’t run. Review its model in Runtime & Releases.`,
    };
  }
  if (status === "check_error") {
    return {
      label: "Status unavailable",
      value: "not_started",
      description: "Couldn’t check this credential. Reload to try again.",
    };
  }
  if (mode === "member") {
    switch (status) {
      case "ready":
        return {
          label: "Connected",
          value: "healthy",
          description: `Your ${name} access is connected. Sessions you start use it.`,
        };
      case "credential_reconnect":
        return {
          label: "Reconnect needed",
          value: "needs_attention",
          description: `Your ${name} access has expired. Reconnect it before starting a session.`,
        };
      default:
        return {
          label: "Not connected",
          value: "blocked",
          description: `Connect your ${name} access before starting a session. Each person’s own access is used; there is no fallback.`,
        };
    }
  }
  switch (status) {
    case "ready":
      return {
        label: "Ready",
        value: "healthy",
        description:
          "The service credential binding resolves. Provider authentication happens when a run starts.",
      };
    case "binding_revoked":
      return {
        label: "Missing",
        value: "blocked",
        description:
          "The service credential binding was revoked. Sessions fail until a release uses an active binding.",
      };
    case "grant_unavailable":
      return {
        label: "Missing",
        value: "blocked",
        description:
          "The execution grant for this binding is unavailable. Sessions fail until it is reviewed.",
      };
    default:
      return {
        label: "Missing",
        value: "blocked",
        description:
          "No service credential binding is available. Sessions fail; personal access is never used instead.",
      };
  }
}

export function credentialLink(
  mode: CredentialMode,
  status: EffectiveCredentialStatus,
  provider: AgentProvider,
  hrefs: { providerAccess: (provider: AgentProvider) => string; serviceCredentials?: string },
): ChipLink | null {
  if (status === "profile_unavailable" || status === "check_error") return null;
  const name = agentProviderLabel(provider);
  if (mode === "member") {
    return {
      href: hrefs.providerAccess(provider),
      label:
        status === "ready"
          ? `Manage your ${name} access`
          : status === "credential_reconnect"
            ? `Reconnect ${name}`
            : `Add your ${name} access`,
    };
  }
  if (!hrefs.serviceCredentials) return null;
  return {
    href: hrefs.serviceCredentials,
    label: status === "ready" ? "Service credentials" : "Fix service credentials",
  };
}

export function sandboxChip(status: EffectiveSandboxStatus, provider: string): Chip | null {
  const name = sandboxProviderLabel(provider);
  switch (status) {
    case "ready":
      return {
        label: "Check passed",
        value: "healthy",
        description: `${name} is connected and the sandbox check for this release passed.`,
      };
    case "sandbox_disabled":
      return {
        label: "Disabled",
        value: "blocked",
        description: `${name} is disabled in this deployment.`,
      };
    case "sandbox_not_connected":
      return {
        label: "Not connected",
        value: "blocked",
        description: `Connect ${name} for this workspace before sessions can run.`,
      };
    case "check_failed":
      return {
        label: "Check failed",
        value: "failed",
        description: `The latest sandbox check on ${name} failed. Review it and run it again.`,
      };
    case "check_running":
      return {
        label: "Check running",
        value: "running",
        description: `A sandbox check on ${name} is still running.`,
      };
    case "check_stale":
      return {
        label: "Check out of date",
        value: "needs_attention",
        description: `The sandbox connection or runtime changed since the last check on ${name}. Run the check again.`,
      };
    case "check_missing":
      return {
        label: "Not checked",
        value: "needs_attention",
        description: `Run a sandbox check on ${name} before sessions can run.`,
      };
    default:
      return null;
  }
}

export function sandboxLink(
  status: EffectiveSandboxStatus,
  provider: string,
  hrefs: { sandboxConnection: string; capabilityCheck: string },
): ChipLink | null {
  switch (status) {
    case "sandbox_not_connected":
      return {
        href: hrefs.sandboxConnection,
        label: `Connect ${sandboxProviderLabel(provider)}`,
      };
    case "check_failed":
      return { href: hrefs.capabilityCheck, label: "Review sandbox check" };
    case "check_running":
      return { href: hrefs.capabilityCheck, label: "View sandbox check" };
    case "check_stale":
    case "check_missing":
      return { href: hrefs.capabilityCheck, label: "Run sandbox check" };
    default:
      return null;
  }
}

/** Most urgent first: what blocks every runtime, then what one check needs. */
const SANDBOX_PRIORITY: readonly EffectiveSandboxStatus[] = [
  "sandbox_disabled",
  "sandbox_not_connected",
  "check_failed",
  "check_stale",
  "check_missing",
  "check_running",
  "ready",
  "profile_unavailable",
];

/** One sandbox status for several runtimes: the one that needs attention first. */
export function combinedSandboxStatus(
  statuses: readonly EffectiveSandboxStatus[],
): EffectiveSandboxStatus {
  return SANDBOX_PRIORITY.find((status) => statuses.includes(status)) ?? "profile_unavailable";
}

const CREDENTIAL_PRIORITY: readonly EffectiveCredentialStatus[] = [
  "profile_unavailable",
  "credential_owner_missing",
  "credential_not_connected",
  "binding_missing",
  "binding_revoked",
  "grant_unavailable",
  "credential_reconnect",
  "check_error",
  "ready",
];

/** One status per provider: the one that needs attention first. */
export function credentialsByProvider(
  runtimes: readonly { provider: AgentProvider; credential: EffectiveCredentialStatus }[],
) {
  const byProvider = new Map<AgentProvider, EffectiveCredentialStatus>();
  for (const { provider, credential } of runtimes) {
    const current = byProvider.get(provider);
    if (
      current === undefined ||
      CREDENTIAL_PRIORITY.indexOf(credential) < CREDENTIAL_PRIORITY.indexOf(current)
    ) {
      byProvider.set(provider, credential);
    }
  }
  return [...byProvider].map(([provider, credential]) => ({ provider, credential }));
}

export function StatusWithLink({
  chip,
  link,
  prefix,
}: {
  chip: Chip;
  link?: ChipLink | null;
  /** Names the provider when one row lists several. */
  prefix?: string;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <Status
        compact
        description={chip.description}
        label={prefix ? `${prefix}: ${chip.label}` : chip.label}
        value={chip.value}
      />
      {link ? (
        link.href.startsWith("#") ? (
          <a
            className="whitespace-nowrap text-accent underline underline-offset-2"
            href={link.href}
          >
            {link.label}
          </a>
        ) : (
          <Link
            className="whitespace-nowrap text-accent underline underline-offset-2"
            href={link.href}
            prefetch={false}
          >
            {link.label}
          </Link>
        )
      ) : null}
    </span>
  );
}
