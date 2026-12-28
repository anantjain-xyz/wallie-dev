"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { SelectField } from "@/components/ui/select";
import {
  factoryEditorPost,
  fetchFactoryEditor,
  isFactoryWriteRejection,
} from "@/features/factory-definition/editor-requests";
import { dateFormatter } from "@/features/settings/settings-ui";
import {
  factorySecretBindingMutationResponseSchema,
  factorySecretBindingResponseSchema,
  type FactorySecretBindingCommand,
  type FactorySecretBindingMetadata,
  type FactorySecretBindingResponse,
  type FactorySecretBindingScope,
} from "@/lib/factory-secret-bindings/contracts";
import { workspaceIntegrationsPath } from "@/lib/routes";

const statusLabels = {
  ready: "Ready",
  missing: "Saved secret unavailable",
  revoked: "Revoked",
  grant_unavailable: "Grant unavailable",
} satisfies Record<FactorySecretBindingMetadata["status"], string>;

export function ServiceCredentialsPanel({
  endpoint,
  scope,
  workspaceSlug,
  canUseBinding,
  onChanged,
  onUseBinding,
}: {
  endpoint: string;
  scope: FactorySecretBindingScope;
  workspaceSlug: string;
  canUseBinding: boolean;
  onChanged?: () => void;
  onUseBinding: (id: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<FactorySecretBindingResponse | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [secretId, setSecretId] = useState("");
  const [pending, setPending] = useState<FactorySecretBindingCommand["action"] | null>(null);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<FactorySecretBindingCommand | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const { agentId, bindingId, grantId, grantVersion, provider } = scope;
  const query = new URLSearchParams({
    agentId,
    grantId,
    grantVersion: String(grantVersion),
    provider,
  });
  if (bindingId) query.set("bindingId", bindingId);
  if (scope.provider === "opencode") query.set("openCodeProviderId", scope.openCodeProviderId);
  const url = `${endpoint}?${query}`;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void fetchFactoryEditor(url, factorySecretBindingResponseSchema, { signal })
      .then((result) => {
        if (signal.aborted) return;
        setSnapshot(result);
        setLoadError(false);
        setNeedsRefresh(false);
      })
      .catch(() => {
        if (!signal.aborted) setLoadError(true);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [refresh, url]);

  function reload() {
    setLoading(true);
    setLoadError(false);
    setRefresh((previous) => previous + 1);
  }

  async function refreshStatus() {
    if (!unconfirmed) {
      setError(null);
      reload();
      return;
    }
    const attempted = unconfirmed;
    const check = new URL(url, window.location.origin);
    if (attempted.action === "revoke") check.searchParams.set("bindingId", attempted.bindingId);
    setLoading(true);
    setError(null);
    try {
      const state = await fetchFactoryEditor(
        check.pathname + check.search,
        factorySecretBindingResponseSchema,
      );
      if (attempted.action === "revoke") {
        if (
          state.binding?.id === attempted.bindingId &&
          state.binding.status === "revoked" &&
          state.binding.version === attempted.expectedVersion + 1
        ) {
          setNotice("This binding is revoked. The saved workspace secret stays.");
        } else {
          setError(
            "Couldn’t confirm the revocation. Check the current binding before trying again.",
          );
        }
      } else {
        const secret = state.eligibleSecrets.find(({ id }) => id === attempted.workspaceSecretId);
        if (
          state.grantMatches &&
          secret &&
          [state.binding, state.availableBinding].some(
            (binding) => binding?.status === "ready" && binding.secretKey === secret.key,
          )
        ) {
          setNotice(
            "This agent and grant have a binding for the selected secret. The definition is unchanged.",
          );
        } else {
          setError(
            "Couldn’t confirm the attachment. Check the current binding before trying again.",
          );
        }
      }
      setUnconfirmed(null);
      onChanged?.();
      reload();
    } catch {
      setError("Couldn’t check the credential binding. Refresh status to try again.");
      setLoading(false);
    }
  }

  async function mutate(command: FactorySecretBindingCommand) {
    if (loading || pending || unconfirmed || needsRefresh) return;
    setPending(command.action);
    setError(null);
    setNotice(null);
    try {
      await fetchFactoryEditor(
        endpoint,
        factorySecretBindingMutationResponseSchema,
        factoryEditorPost(command),
      );
      setRevokeOpen(false);
      setSecretId("");
      setNotice(
        command.action === "attach"
          ? "Secret attached to this agent and grant. The definition is unchanged."
          : "Binding revoked. The saved workspace secret stays.",
      );
      onChanged?.();
      reload();
    } catch (cause) {
      setRevokeOpen(false);
      if (isFactoryWriteRejection(cause)) {
        if (cause.status === 409) setNeedsRefresh(true);
        setError(
          cause.status === 409
            ? "The binding or grant changed. Refresh status before trying again."
            : cause.status === 403
              ? "You don’t have permission to change this credential binding."
              : "Couldn’t change the credential binding. Refresh status before trying again.",
        );
      } else {
        setUnconfirmed(command);
        setError("Couldn’t confirm the binding change. Refresh status before trying again.");
      }
    } finally {
      setPending(null);
    }
  }

  function attachSecret(workspaceSecretId: string) {
    const input = { action: "attach" as const, grantId, grantVersion, agentId, workspaceSecretId };
    void mutate(
      scope.provider === "opencode"
        ? { ...input, provider: scope.provider, openCodeProviderId: scope.openCodeProviderId }
        : { ...input, provider: scope.provider },
    );
  }

  const { binding, availableBinding, eligibleSecrets, grantMatches } = snapshot ?? {};
  const active = availableBinding ?? (binding?.status !== "revoked" ? binding : null);
  const usable = active?.status === "ready" && active.id !== bindingId ? active : null;
  const validSecret = eligibleSecrets?.some((secret) => secret.id === secretId) ? secretId : "";
  const busy = loading || pending !== null;
  const locked = busy || !!unconfirmed || needsRefresh;
  const settingsHref = workspaceIntegrationsPath(workspaceSlug, "workspace-secrets");
  const revokeLabel = availableBinding ? "Revoke available binding" : "Revoke binding";

  return (
    <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="type-secondary text-foreground" role="status">
          {loading
            ? "Checking service credential…"
            : loadError
              ? "Could not load service credentials."
              : binding
                ? !bindingId && binding.status === "ready"
                  ? "Ready to use"
                  : statusLabels[binding.status]
                : !grantMatches
                  ? "Grant unavailable"
                  : bindingId
                    ? "Binding unavailable"
                    : "No service credential attached"}
        </p>
        <Button
          className="ui-button"
          disabled={busy}
          onClick={() => void refreshStatus()}
          ref={refreshButton}
          type="button"
        >
          Refresh status
        </Button>
      </div>
      {scope.provider === "opencode" ? (
        <p className="text-xs text-muted">
          OpenCode provider <code className="break-all">{scope.openCodeProviderId}</code>
        </p>
      ) : null}
      {!loadError && binding?.materialRevision ? (
        <p className="text-xs text-muted">
          {binding.secretKey ? (
            <>
              <code className="break-all">{binding.secretKey}</code>
              {" · "}
            </>
          ) : null}
          Material revision {binding.materialRevision}
          {binding.rotatedAt ? (
            <>
              {" · Updated "}
              <time dateTime={binding.rotatedAt}>
                {dateFormatter.format(new Date(binding.rotatedAt))}
              </time>
            </>
          ) : null}
        </p>
      ) : null}
      {!busy && !loadError && availableBinding?.status === "ready" ? (
        <p className="text-sm text-muted">A replacement binding is ready to use.</p>
      ) : null}
      {notice ? (
        <p className="text-sm text-success" role="status">
          {notice}
        </p>
      ) : null}
      {error && !revokeOpen ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      {!loadError && grantMatches && !active ? (
        eligibleSecrets?.length ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (validSecret) attachSecret(validSecret);
            }}
          >
            <SelectField
              className="flex-1"
              disabled={locked}
              emptyOption={{ label: "Choose a saved secret", value: "" }}
              label="Saved workspace secret"
              onValueChange={setSecretId}
              options={eligibleSecrets.map((secret) => ({ label: secret.key, value: secret.id }))}
              value={validSecret}
              wrap
            />
            <Button className="ui-button" disabled={locked || !validSecret} type="submit">
              <ActionButtonLabel
                idle="Attach saved secret"
                pending={pending === "attach"}
                pendingLabel="Attaching…"
              />
            </Button>
          </form>
        ) : (
          <p className="text-sm text-muted">Save a workspace secret to attach it to this grant.</p>
        )
      ) : null}
      {loadError ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {usable && canUseBinding ? (
            <Button
              className="ui-button"
              disabled={locked}
              onClick={() => onUseBinding(usable.id)}
              type="button"
            >
              Add binding to draft
            </Button>
          ) : null}
          {active ? (
            <DestructiveConfirmationDialog
              actionLabel={revokeLabel}
              cancelLabel="Keep binding"
              description="Future runs using this binding can’t access the secret. The saved workspace secret stays."
              errorMessage={error}
              onConfirm={() =>
                void mutate({
                  action: "revoke",
                  bindingId: active.id,
                  expectedVersion: active.version,
                })
              }
              onOpenChange={(open) => {
                setError(null);
                setRevokeOpen(open);
              }}
              open={revokeOpen}
              pending={pending === "revoke"}
              pendingLabel="Revoking…"
              restoreFocusRef={refreshButton}
              title="Revoke this credential binding?"
              trigger={
                <Button className="ui-button-danger" disabled={locked} type="button">
                  {revokeLabel}
                </Button>
              }
            />
          ) : null}
          <Link className="text-sm text-accent underline underline-offset-2" href={settingsHref}>
            {active?.status === "ready" ? "Rotate in workspace secrets" : "Open workspace secrets"}
          </Link>
        </div>
      )}
    </div>
  );
}
