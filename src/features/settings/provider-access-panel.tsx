"use client";

import dynamic from "next/dynamic";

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
  const className =
    variant === "card"
      ? "rounded-[6px] border border-border bg-sheet p-4"
      : "border-t border-border pt-4";
  const heading = showHeading ? (
    <h3 className="text-[14px] font-semibold text-foreground">Agent access</h3>
  ) : null;

  switch (provider) {
    case "codex":
      return (
        <div className={className}>
          <div className="mb-3 min-w-0">
            {heading}
            <p className="mt-1 text-xs leading-5 text-muted">
              Codex sessions you start with personal access use the credential on your account.
            </p>
          </div>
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
        </div>
      );
    case "claude-code":
      return (
        <div className={className}>
          <div className="mb-3 min-w-0">
            {heading}
            <p className="mt-1 text-[13px] leading-5 text-muted">
              Claude Code sessions you start with personal access use the Anthropic API key on your
              account.
            </p>
          </div>
          <ClaudeCodeConnectionPanel
            initialStatus={initialClaudeCodeStatus}
            onStatusChange={onClaudeCodeStatusChange}
          />
        </div>
      );
    case "cursor":
      return (
        <div className={className}>
          <div className="mb-3 min-w-0">
            {heading}
            <p className="mt-1 text-xs leading-5 text-muted">
              With personal access, the Cursor sessions you start use your connected plan. That
              access can expire.
            </p>
          </div>
          <CursorConnectionPanel
            initialStatus={initialCursorStatus}
            onStatusChange={onCursorStatusChange}
            workspaceId={workspaceId}
          />
        </div>
      );
    case "opencode":
      return (
        <div className={className}>
          <div className="mb-3 min-w-0">
            {heading}
            <p className="mt-1 text-xs leading-5 text-muted">
              OpenCode sessions you start with personal access use keys from your account.
            </p>
          </div>
          <OpenCodeConnectionPanel
            initialStatus={initialOpenCodeStatus}
            onDraftStateChange={onOpenCodeDraftStateChange}
            onStatusChange={onOpenCodeStatusChange}
            selectedModel={selectedModel}
          />
        </div>
      );
  }
}
