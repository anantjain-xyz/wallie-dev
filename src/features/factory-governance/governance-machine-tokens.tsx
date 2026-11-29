"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import type { GovernanceData } from "@/features/factory-governance/governance-data";
import { requestAccess } from "./access-request";
import { GovernanceTime } from "@/features/factory-governance/governance-resource-link";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  factoryCommandLabels,
  factoryMachineTokenCommandSchema,
  type FactoryMachineTokenCommand,
} from "@/lib/factory-machine-tokens/contracts";

type Grant = Pick<
  GovernanceData["grantList"]["entries"][number],
  "id" | "version" | "command_scopes" | "expires_at" | "revoked_at"
>;
type Token = GovernanceData["tokenList"]["entries"][number];

function CreateMachineToken({
  endpoint,
  grant,
  initiallyOpen,
}: {
  endpoint: string;
  grant: Grant;
  initiallyOpen: boolean;
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const [credential, setCredential] = useState<string | null>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const disclosure = useRef<HTMLDetailsElement>(null);
  const dismissed = useRef(false);
  const expiryHelp = useId();
  const unavailable =
    "Couldn’t confirm token creation. Refresh the grant and check its tokens before trying again.";
  const action = useApiAction<{ credential?: unknown }, [FactoryMachineTokenCommand]>({
    call: (command) => requestAccess(endpoint, unavailable, command),
    errorText: unavailable,
    onSuccess: ({ credential }) => {
      if (typeof credential !== "string" || !credential) throw new Error(unavailable);
      setCredential(credential);
      router.refresh();
    },
    setFlashMessage: setFeedback,
  });

  useEffect(() => {
    if (credential) copyButton.current?.focus();
    else if (dismissed.current) {
      dismissed.current = false;
      if (disclosure.current) disclosure.current.open = true;
      name.current?.focus();
    }
  }, [credential]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const date = fields.get("expiresAt");
    const expiry = typeof date === "string" && date ? new Date(date) : null;
    if (expiry && (!Number.isFinite(expiry.getTime()) || expiry.getTime() <= Date.now())) {
      setFeedback({ kind: "error", text: "Choose a future expiry." });
      return;
    }
    const request = factoryMachineTokenCommandSchema.safeParse({
      action: "create",
      grantVersion: grant.version,
      name: fields.get("name"),
      scopes: fields.getAll("scope"),
      expiresAt: expiry?.toISOString(),
    });
    if (!request.success) {
      setFeedback({ kind: "error", text: "Enter a name and select at least one command scope." });
      return;
    }
    setFeedback(null);
    void action.run(request.data);
  }

  async function copyCredential() {
    if (!credential) return;
    try {
      await navigator.clipboard.writeText(credential);
      setFeedback({ kind: "success", text: "Token copied." });
    } catch {
      setFeedback({ kind: "error", text: "Select the token text and copy it manually." });
    }
  }

  if (credential) {
    return (
      <div className="ui-sheet min-w-0 space-y-3 p-4 sm:p-5">
        <p className="type-secondary text-foreground" role="status">
          Copy this machine token now. Wallie won’t show it again after you close it.
        </p>
        <code className="block rounded-md border border-border bg-background p-3 text-sm [overflow-wrap:anywhere] select-all">
          {credential}
        </code>
        <InlineActionMessage message={feedback} />
        <div className="flex flex-wrap gap-2">
          <button
            className="ui-button ui-button-primary"
            onClick={() => void copyCredential()}
            ref={copyButton}
            type="button"
          >
            Copy token
          </button>
          <button
            className="ui-button"
            onClick={() => {
              dismissed.current = true;
              setCredential(null);
              setFeedback(null);
            }}
            type="button"
          >
            Close token
          </button>
        </div>
      </div>
    );
  }

  return (
    <details open={initiallyOpen || undefined} ref={disclosure}>
      <summary className="type-secondary w-fit cursor-pointer rounded-sm py-2.5 focus-visible:outline-2 focus-visible:outline-accent">
        New machine token
      </summary>
      <form className="ui-sheet mt-2 min-w-0 space-y-4 p-4 sm:p-5" onSubmit={submit}>
        <InlineActionMessage message={feedback} />
        <fieldset className="min-w-0 space-y-4" disabled={action.isBusy}>
          <legend className="sr-only">New machine token</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block min-w-0 space-y-1.5">
              <span className="type-label text-foreground">Token name</span>
              <input
                autoComplete="off"
                className="ui-input"
                maxLength={120}
                name="name"
                ref={name}
                required
              />
            </label>
            <div className="min-w-0 space-y-1.5">
              <label className="type-label block text-foreground" htmlFor={`${expiryHelp}-field`}>
                Expires at (optional)
              </label>
              <input
                aria-describedby={expiryHelp}
                className="ui-input"
                id={`${expiryHelp}-field`}
                name="expiresAt"
                type="datetime-local"
              />
              <p className="type-secondary text-muted" id={expiryHelp}>
                Uses your local time. Leave blank to expire with the grant.
              </p>
            </div>
          </div>
          <fieldset className="min-w-0 space-y-2">
            <legend className="type-label text-foreground">Command scopes</legend>
            {grant.command_scopes.map((scope) => (
              <label className="flex items-center gap-2 text-sm text-foreground" key={scope}>
                <input name="scope" type="checkbox" value={scope} />
                {factoryCommandLabels[scope]}
              </label>
            ))}
          </fieldset>
          <p className="type-secondary text-muted">
            Access ends when this grant expires, changes, or is revoked.
          </p>
          <button className="ui-button ui-button-primary" type="submit">
            <ActionButtonLabel
              idle="Create machine token"
              pending={action.isBusy}
              pendingLabel="Creating…"
            />
          </button>
        </fieldset>
      </form>
    </details>
  );
}

function RevokeMachineToken({ endpoint, token }: { endpoint: string; token: Token }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const unavailable = "Couldn’t confirm token revocation. Refresh the grant before trying again.";
  const action = useApiAction<{ revoked?: unknown }, [FactoryMachineTokenCommand]>({
    call: (command) => requestAccess(endpoint, unavailable, command),
    errorText: unavailable,
    onSuccess: ({ revoked }) => {
      if (revoked !== true) throw new Error(unavailable);
      setOpen(false);
      router.refresh();
    },
    setFlashMessage: setFeedback,
  });

  return (
    <DestructiveConfirmationDialog
      actionLabel="Revoke token"
      cancelLabel="Keep token"
      description="New requests using this token will be denied. This can’t be undone."
      errorMessage={feedback?.text}
      onConfirm={() => void action.run({ action: "revoke", tokenId: token.id })}
      onOpenChange={(value) => {
        setOpen(value);
        setFeedback(null);
      }}
      open={open}
      pending={action.isBusy}
      pendingLabel="Revoking…"
      title={<span className="[overflow-wrap:anywhere]">Revoke {token.name}?</span>}
      trigger={
        <button
          aria-label={`Revoke token ${token.name}`}
          className="ui-button-danger"
          type="button"
        >
          Revoke token
        </button>
      }
    />
  );
}

function tokenStatus(token: Token, grant: Grant, factoryActive: boolean, asOf: number) {
  if (token.revoked_at) return "Revoked";
  if (!factoryActive) return "Factory archived";
  if (grant.revoked_at || token.execution_grant_version !== grant.version)
    return "Grant unavailable";
  if (Date.parse(token.expires_at ?? grant.expires_at) <= asOf) return "Expired";
  return "Active";
}

export function GrantMachineTokens({
  asOf,
  factoryActive,
  factoryId,
  grant,
  paged,
  tokens,
  workspaceId,
}: {
  asOf: number;
  factoryActive: boolean;
  factoryId: string;
  grant: Grant;
  paged: boolean;
  tokens: Token[];
  workspaceId: string;
}) {
  const endpoint = `/api/workspaces/${workspaceId}/factories/${factoryId}/execution-grants/${grant.id}/machine-tokens`;
  const activeGrant = factoryActive && !grant.revoked_at && Date.parse(grant.expires_at) > asOf;
  const canIssue = activeGrant && grant.command_scopes.length > 0;

  return (
    <div className="space-y-4">
      {tokens.length ? (
        <div className="ui-sheet divide-y divide-border">
          {tokens.map((token) => (
            <article className="min-w-0 space-y-3 p-4 sm:p-5" key={token.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="min-w-0 font-semibold text-foreground [overflow-wrap:anywhere]">
                  {token.name}
                </h3>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="type-label text-muted">
                    {tokenStatus(token, grant, factoryActive, asOf)}
                  </span>
                  {!token.revoked_at && <RevokeMachineToken endpoint={endpoint} token={token} />}
                </div>
              </div>
              <MetadataList>
                <MetadataItem
                  label="Scopes"
                  value={token.scopes.map((scope) => factoryCommandLabels[scope]).join(", ")}
                />
                <MetadataItem label="Created" value={<GovernanceTime value={token.created_at} />} />
                <MetadataItem
                  label="Expires"
                  value={
                    token.expires_at ? <GovernanceTime value={token.expires_at} /> : "With grant"
                  }
                />
                <MetadataItem
                  label="Last used"
                  value={
                    token.last_used_at ? <GovernanceTime value={token.last_used_at} /> : "Never"
                  }
                />
                {token.last_used_scope && (
                  <MetadataItem
                    label="Last command"
                    value={factoryCommandLabels[token.last_used_scope]}
                  />
                )}
              </MetadataList>
              <details>
                <summary className="type-secondary w-fit cursor-pointer rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-accent">
                  Technical details
                </summary>
                <MetadataList>
                  <MetadataItem label="Token ID" monospace value={token.id} />
                </MetadataList>
              </details>
            </article>
          ))}
        </div>
      ) : (
        <p className="type-secondary text-muted">
          {paged ? "No more machine tokens." : "No machine tokens yet."}
        </p>
      )}
      {canIssue ? (
        <CreateMachineToken
          endpoint={endpoint}
          grant={grant}
          initiallyOpen={!tokens.length && !paged}
        />
      ) : (
        <p className="type-secondary text-muted">
          {activeGrant
            ? "This grant can’t issue tokens without a machine command scope."
            : "Tokens can’t be created with this grant."}
        </p>
      )}
    </div>
  );
}
