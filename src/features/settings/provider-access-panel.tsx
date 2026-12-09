"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";

import type { ClaudeCodeConnectionStatus } from "@/features/settings/claude-code-connection-panel";
import type { CodexConnectionStatus } from "@/features/settings/codex-connection-panel";
import type { CursorConnectionStatus } from "@/features/settings/cursor-connection-panel";
import type { OpenCodeConnectionStatus } from "@/features/settings/opencode-connection-panel";
import type { AgentProvider } from "@/lib/agent-config/contracts";

type ProviderAccessPanelProps = {
  connectFlash?: string | null;
  initialClaudeCodeStatus?: ClaudeCodeConnectionStatus;
  initialCodexStatus?: CodexConnectionStatus;
  initialCursorStatus?: CursorConnectionStatus;
  initialOpenCodeStatus?: OpenCodeConnectionStatus;
  onClaudeCodeStatusChange?: (status: ClaudeCodeConnectionStatus) => void;
  onCodexStatusChange?: (status: CodexConnectionStatus) => void;
  onCursorStatusChange?: (status: CursorConnectionStatus) => void;
  onOpenCodeStatusChange?: (status: OpenCodeConnectionStatus) => void;
  onOpenCodeDraftStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
  onSandboxConnectionSelect?: () => void;
  provider: AgentProvider;
  returnTo?: string;
  sandboxConnectionHref?: string;
  sandboxConnectionLabel?: string;
  sandboxConnectionReady?: boolean;
  sandboxConnectionUnavailable?: boolean;
  selectedModel?: string;
  showHeading?: boolean;
  variant?: "card" | "embedded";
  workspaceId?: string;
};

const CodexConnectionPanel = dynamic(
  () =>
    import("@/features/settings/codex-connection-panel").then(
      (module) => module.CodexConnectionPanel,
    ),
  {
    loading: () => (
      <p className="text-xs text-muted" role="status">
        Loading Codex access…
      </p>
    ),
    ssr: false,
  },
);

const ClaudeCodeConnectionPanel = dynamic(
  () =>
    import("@/features/settings/claude-code-connection-panel").then(
      (module) => module.ClaudeCodeConnectionPanel,
    ),
  {
    loading: () => (
      <p className="text-xs text-muted" role="status">
        Loading Claude Code access…
      </p>
    ),
    ssr: false,
  },
);
const CursorConnectionPanel = dynamic(
  () =>
    import("@/features/settings/cursor-connection-panel").then(
      (module) => module.CursorConnectionPanel,
    ),
  {
    loading: () => (
      <p className="text-xs text-muted" role="status">
        Loading Cursor access…
      </p>
    ),
    ssr: false,
  },
);
const OpenCodeConnectionPanel = dynamic(
  () =>
    import("@/features/settings/opencode-connection-panel").then(
      (module) => module.OpenCodeConnectionPanel,
    ),
  {
    loading: () => (
      <p className="text-xs text-muted" role="status">
        Loading OpenCode access…
      </p>
    ),
    ssr: false,
  },
);

function AccessPanel({
  children,
  scope,
  heading,
  variant,
}: {
  children: ReactNode;
  scope: string;
  heading: boolean;
  variant: NonNullable<ProviderAccessPanelProps["variant"]>;
}) {
  return (
    <div
      className={
        variant === "card"
          ? "min-w-0 space-y-3 rounded-content border border-border bg-sheet p-4"
          : "min-w-0 space-y-3 border-t border-border pt-3"
      }
    >
      {heading ? <h3 className="type-body font-semibold text-foreground">Agent access</h3> : null}
      {children}
      <div className="border-t border-border pt-3">
        <p className="type-secondary max-w-[64ch] text-muted">{scope}</p>
      </div>
    </div>
  );
}

export function ProviderAccessPanel({
  connectFlash,
  initialClaudeCodeStatus,
  initialCodexStatus,
  initialCursorStatus,
  initialOpenCodeStatus,
  onClaudeCodeStatusChange,
  onCodexStatusChange,
  onCursorStatusChange,
  onOpenCodeStatusChange,
  onOpenCodeDraftStateChange,
  onSandboxConnectionSelect,
  provider,
  returnTo,
  sandboxConnectionHref,
  sandboxConnectionLabel,
  sandboxConnectionReady,
  sandboxConnectionUnavailable,
  selectedModel,
  showHeading = true,
  variant = "card",
  workspaceId,
}: ProviderAccessPanelProps) {
  switch (provider) {
    case "codex":
      return (
        <AccessPanel
          heading={showHeading}
          scope="Codex sessions you start with personal access use the credential on your account."
          variant={variant}
        >
          <CodexConnectionPanel
            connectFlash={connectFlash}
            initialStatus={initialCodexStatus}
            onSandboxConnectionSelect={onSandboxConnectionSelect}
            onStatusChange={onCodexStatusChange}
            returnTo={returnTo}
            sandboxConnectionHref={sandboxConnectionHref}
            sandboxConnectionLabel={sandboxConnectionLabel}
            sandboxConnectionReady={sandboxConnectionReady}
            sandboxConnectionUnavailable={sandboxConnectionUnavailable}
            workspaceId={workspaceId}
          />
        </AccessPanel>
      );
    case "claude-code":
      return (
        <AccessPanel
          heading={showHeading}
          scope="Claude Code sessions you start with personal access use the Anthropic API key on your account."
          variant={variant}
        >
          <ClaudeCodeConnectionPanel
            initialStatus={initialClaudeCodeStatus}
            onStatusChange={onClaudeCodeStatusChange}
          />
        </AccessPanel>
      );
    case "cursor":
      return (
        <AccessPanel
          heading={showHeading}
          scope="With personal access, the Cursor sessions you start use your connected plan. That access can expire."
          variant={variant}
        >
          <CursorConnectionPanel
            initialStatus={initialCursorStatus}
            onStatusChange={onCursorStatusChange}
            workspaceId={workspaceId}
          />
        </AccessPanel>
      );
    case "opencode":
    case "pi":
      return (
        <AccessPanel
          heading={showHeading}
          scope={
            provider === "pi"
              ? "Pi sessions you start with personal access use the same provider keys as OpenCode: the Zen key for opencode/ models, otherwise the key for the model’s provider id."
              : "OpenCode sessions you start with personal access use keys from your account."
          }
          variant={variant}
        >
          <OpenCodeConnectionPanel
            initialStatus={initialOpenCodeStatus}
            onDraftStateChange={onOpenCodeDraftStateChange}
            onStatusChange={onOpenCodeStatusChange}
            selectedModel={selectedModel}
          />
        </AccessPanel>
      );
  }
}
