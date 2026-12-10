"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { z } from "zod/v4";

import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { SelectField } from "@/components/ui/select";
import { ConnectionEvidence, quietConnectionAction } from "@/features/settings/connection-evidence";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage, settingsSubheadingClass } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  slackConnectorSetupCommandSchema,
  slackConnectorSetupResultSchema,
  slackConnectorSetupSchema,
  slackTeamIdSchema,
} from "@/lib/connectors/slack/contracts";

import { ResourceIdDetails } from "./catalog";
import { connectorCommand, readConnectorResponse } from "./request";

type SlackSetup = z.output<typeof slackConnectorSetupSchema>;
type SlackCommand = z.input<typeof slackConnectorSetupCommandSchema>;
type RevokeCommand = Extract<SlackCommand, { action: "revoke" }>;
type SlackInstallation = SlackSetup["installations"][number];

const statusLabel = {
  connected: "Connected",
  disconnected: "Disconnected",
  credential_unavailable: "Access unavailable",
};

export function slackWorkspaceName(
  installation: Pick<SlackInstallation, "teamId" | "teamName"> | undefined,
) {
  const name = installation?.teamName.trim();
  return name && name !== installation?.teamId ? name : "Workspace name unavailable";
}

export function slackWorkspaceOption(installation: SlackInstallation) {
  return [
    slackWorkspaceName(installation),
    installation.teamDomain,
    statusLabel[installation.status],
  ]
    .filter(Boolean)
    .join(" · ");
}

function readSlackWorkspaceTarget(value: string) {
  const trimmed = value.trim();
  if (slackTeamIdSchema.safeParse(trimmed).success) return trimmed;
  try {
    const url = new URL(trimmed);
    const [, prefix, teamId] = url.pathname.split("/");
    if (
      url.origin === "https://app.slack.com" &&
      !url.username &&
      !url.password &&
      prefix === "client" &&
      slackTeamIdSchema.safeParse(teamId).success
    )
      return teamId;
  } catch {
    return undefined;
  }
  return undefined;
}

function oauthReturnMessage(result: string | null): FlashMessage | null {
  switch (result) {
    case "installed":
      return { kind: "success", text: "Slack workspace connected." };
    case "linked":
      return { kind: "success", text: "Your Slack identity is linked." };
    case "error":
      return { kind: "error", text: "Slack authorization could not be completed. Try again." };
    default:
      return null;
  }
}

export function useSlackConnectorSetup(endpoint: string | null, installationScope = "") {
  const [loaded, setLoaded] = useState<{ key: string; data: SlackSetup | null } | null>(null);
  const [reload, setReload] = useState(0);
  const key = JSON.stringify([endpoint, installationScope, reload]);
  const current = loaded?.key === key ? loaded : null;

  useEffect(() => {
    if (!endpoint) return;
    const abort = new AbortController();
    void fetch(`${endpoint}/slack`, { signal: abort.signal })
      .then((response) => readConnectorResponse(response, slackConnectorSetupSchema))
      .then((data) => {
        if (abort.signal.aborted) return;
        setLoaded({ key, data });
      })
      .catch(() => {
        if (abort.signal.aborted) return;
        setLoaded({ key, data: null });
      });
    return () => abort.abort();
  }, [endpoint, key]);
  return {
    setup: current?.data ?? null,
    loadFailed: current?.data === null,
    refresh: () => setReload((value) => value + 1),
  };
}

export function SlackConnectorAccess({
  canManage = false,
  endpoint,
  installationId,
  result,
  setupState,
}: {
  canManage?: boolean;
  endpoint: string;
  installationId?: string;
  result: string | null;
  setupState?: ReturnType<typeof useSlackConnectorSetup>;
}) {
  const localSetup = useSlackConnectorSetup(setupState ? null : endpoint);
  const { setup, loadFailed, refresh } = setupState ?? localSetup;
  const [selectedId, setSelectedId] = useState("");
  const [workspaceInput, setWorkspaceInput] = useState("");
  const [message, setMessage] = useState<FlashMessage | null>(() => oauthReturnMessage(result));
  const [revocation, setRevocation] = useState<RevokeCommand | null>(null);
  const workspaceInputHelpId = useId();
  const accessHeading = useRef<HTMLHeadingElement>(null);
  const restoreFocus = useRef<HTMLElement>(null);
  const slackEndpoint = `${endpoint}/slack`;

  const action = useApiAction<unknown, [SlackCommand], true>({
    call: (command) =>
      fetch(slackEndpoint, connectorCommand(slackConnectorSetupCommandSchema.parse(command))),
    errorText: (_error, [command]) =>
      command.action === "revoke"
        ? "Couldn’t unlink your Slack account. Try again."
        : "Couldn’t start Slack authorization. Try again.",
    safeError: {
      unconfirmed: "Couldn’t confirm the Slack change. Reload Slack access before trying again.",
    },
    onSuccess: (payload, [command]) => {
      const response = slackConnectorSetupResultSchema.parse(payload);
      if (command.action === "revoke" && "revoked" in response) {
        refresh();
        return true;
      }
      if (command.action !== "revoke" && "authorizationUrl" in response) {
        window.location.assign(response.authorizationUrl);
        return true;
      }
      throw new Error("Slack setup returned an unexpected result. Try again.");
    },
    setFlashMessage: setMessage,
    successText: (_payload, [command]) =>
      command.action === "revoke" ? "Your Slack account was unlinked." : null,
  });

  const installations = setup?.installations ?? [];
  const installation = installationId
    ? installations.find(({ id }) => id === installationId)
    : (installations.find(({ id }) => id === selectedId) ??
      installations.find(({ status }) => status === "connected") ??
      installations[0]);
  const teamId = readSlackWorkspaceTarget(workspaceInput);
  const installTarget = installations.find((item) => item.teamId === teamId);
  const link = installation?.linkedActor;
  const canLink = setup?.configured && installation?.status === "connected";

  function authorizeTeam(teamId: string, expectedGeneration: number) {
    setMessage(null);
    void action.run({ action: "install", teamId, expectedGeneration });
  }

  function startInstallation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (teamId) authorizeTeam(teamId, installTarget?.generation ?? 0);
  }

  async function revokeIdentity() {
    if (!revocation) return;
    if (await action.run(revocation)) {
      restoreFocus.current = accessHeading.current;
      setRevocation(null);
    }
  }

  return (
    <div className="space-y-3">
      <h3 className={settingsSubheadingClass} ref={accessHeading} tabIndex={-1}>
        Slack access
      </h3>
      {loadFailed ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-danger" role="alert">
            Slack setup is unavailable.
          </p>
          <button className="ui-button" onClick={refresh} type="button">
            Reload Slack setup
          </button>
        </div>
      ) : !setup ? (
        <p className="text-sm text-muted" role="status">
          Loading Slack access…
        </p>
      ) : (
        <>
          {!setup.configured ? (
            <p className="text-sm text-muted">
              Slack authorization is unavailable on this deployment.
            </p>
          ) : null}
          {!installationId && installations.length > 1 ? (
            <SelectField
              className="max-w-xs"
              disabled={action.isBusy}
              label="Slack workspace"
              onValueChange={(value) => {
                if (value === installation?.id) return;
                setSelectedId(value);
                setWorkspaceInput("");
                setMessage(null);
              }}
              options={installations.map((item) => ({
                value: item.id,
                label: slackWorkspaceOption(item),
              }))}
              value={installation?.id ?? ""}
              wrap
            />
          ) : null}
          {installation ? (
            <div className="space-y-2 rounded-content border border-border p-3">
              <p className="text-sm text-muted">
                <strong className="text-base font-semibold text-foreground">
                  {slackWorkspaceName(installation)}
                </strong>
                {installation.teamDomain ? ` · ${installation.teamDomain}` : null}
              </p>
              <ResourceIdDetails ids={[installation.teamId]} label="Slack workspace ID" />
              {link ? (
                <>
                  <ConnectionEvidence
                    label={
                      link.displayName ? `Linked as ${link.displayName}` : "Slack account linked"
                    }
                    state="linked"
                  />
                  <ResourceIdDetails ids={[link.userId]} label="Slack account ID" />
                </>
              ) : null}
              {installation.status === "disconnected" ? (
                <p className="text-sm text-muted">Slack workspace disconnected.</p>
              ) : installation.status === "credential_unavailable" ? (
                <p className="text-sm text-muted">Slack workspace access unavailable.</p>
              ) : null}
              {setup.configured && setup.canConfigure ? (
                <button
                  className="ui-button"
                  disabled={action.isBusy}
                  onClick={() => authorizeTeam(installation.teamId, installation.generation)}
                  type="button"
                >
                  Reconnect in Slack
                </button>
              ) : null}
              {(canManage || setup.canConfigure) && installation.grantedScopes.length ? (
                <p className="break-words text-xs text-muted">
                  Granted Slack permissions {installation.grantedScopes.join(", ")}
                </p>
              ) : null}
              {installation.missingScopes.length ? (
                <p className="type-secondary break-words border-l-2 border-warning pl-2 text-warning">
                  Missing Slack permissions {installation.missingScopes.join(", ")}
                </p>
              ) : null}
              {link ? (
                <button
                  className={quietConnectionAction}
                  disabled={action.isBusy}
                  onClick={(event) => {
                    setMessage(null);
                    restoreFocus.current = event.currentTarget;
                    setRevocation({
                      action: "revoke",
                      installationId: installation.id,
                      linkId: link.id,
                    });
                  }}
                  type="button"
                >
                  Unlink my Slack account
                </button>
              ) : canLink ? (
                <button
                  className="ui-button"
                  disabled={action.isBusy}
                  onClick={() => {
                    setMessage(null);
                    void action.run({
                      action: "link",
                      installationId: installation.id,
                      expectedGeneration: installation.generation,
                    });
                  }}
                  type="button"
                >
                  Link my Slack account
                </button>
              ) : null}
            </div>
          ) : !setup.canConfigure ? (
            <p className="text-sm text-muted">Ask a workspace owner or admin to connect Slack.</p>
          ) : null}
          {setup.configured && setup.canConfigure ? (
            <form className="space-y-2" onSubmit={startInstallation}>
              <label className="block max-w-xl space-y-1.5 text-sm font-medium text-foreground">
                <span className="block">Slack workspace URL or ID</span>
                <input
                  aria-describedby={workspaceInputHelpId}
                  autoComplete="off"
                  className="ui-input"
                  disabled={action.isBusy}
                  maxLength={512}
                  onChange={(event) => setWorkspaceInput(event.target.value)}
                  placeholder="https://app.slack.com/client/T0123456789"
                  required
                  spellCheck={false}
                  value={workspaceInput}
                />
              </label>
              <p className="text-xs text-muted" id={workspaceInputHelpId}>
                Paste a Slack web app link with /client/ in the address, or enter the workspace ID
                that follows it.
              </p>
              {teamId ? (
                <p className="text-xs text-muted" role="status">
                  {installTarget
                    ? `Selected workspace: ${slackWorkspaceName(installTarget)}.`
                    : `Slack will confirm the name for workspace ${teamId}.`}
                </p>
              ) : workspaceInput.trim() ? (
                <p className="text-xs text-danger">
                  Use an app.slack.com/client address or a workspace ID starting with T.
                </p>
              ) : null}
              <button
                className="ui-button-primary"
                disabled={!teamId || action.isBusy}
                type="submit"
              >
                {installTarget ? "Reconnect in Slack" : "Connect Slack"}
              </button>
            </form>
          ) : null}
        </>
      )}
      <DestructiveConfirmationDialog
        actionLabel="Unlink account"
        description="Wallie will stop recognizing actions from your Slack account as yours. This won’t disconnect the Slack workspace. You can link your account again later."
        errorMessage={message?.kind === "error" ? message.text : null}
        onConfirm={() => void revokeIdentity()}
        onOpenChange={(open) => {
          if (!open) setRevocation(null);
        }}
        open={revocation !== null}
        pending={action.isBusy}
        pendingLabel="Unlinking…"
        restoreFocusRef={restoreFocus}
        title="Unlink your Slack account?"
      />
      {revocation === null ? <InlineActionMessage message={message} /> : null}
    </div>
  );
}
