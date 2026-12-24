"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { BlockedNote, EmptyState } from "@/components/ui/page-sections";
import { Status, type StatusValue } from "@/components/ui/status";
import type { GovernanceData } from "@/features/factory-governance/governance-data";
import { requestAccess } from "./access-request";
import { AccessFormSection } from "./access-section";
import { GovernanceSelect } from "./governance-fields";
import { OneTimeSecret } from "./one-time-secret";
import { GovernanceDate } from "@/features/factory-governance/governance-resource-link";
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
/** A grant a token belongs to: `label` and `href` name it on the factory-wide list. */
export type TokenGrant = Omit<Grant, "command_scopes"> &
  Partial<Pick<Grant, "command_scopes">> & { href?: string; label?: string };
type Token = Omit<GovernanceData["tokenList"]["entries"][number], "execution_grant_id"> & {
  execution_grant_id?: string;
};

const machineTokensDescription =
  "Keys for scripts and CI that call this factory’s API or MCP endpoint. A token belongs to one grant and stops when that grant changes.";

function inFuture(date: Date) {
  return date.getTime() > Date.now();
}

function tokenEndpoint(workspaceId: string, factoryId: string, grantId: string) {
  return `/api/workspaces/${workspaceId}/factories/${factoryId}/execution-grants/${grantId}/machine-tokens`;
}

/** A new token's one-time value, tied to the factory whose token it is. */
type IssuedToken = { factoryId: string; value: string };

function CreateMachineToken({
  factoryId,
  grants,
  onCreated,
  secretShown,
  workspaceId,
}: {
  factoryId: string;
  /** Grants that may issue tokens: active, with at least one machine command. */
  grants: (Grant & { label?: string })[];
  onCreated: (token: IssuedToken) => void;
  /** The section is showing a new token's value in place of this form. */
  secretShown: boolean;
  workspaceId: string;
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const [grantId, setGrantId] = useState(grants.length === 1 ? (grants[0]?.id ?? "") : "");
  const name = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const shown = useRef(secretShown);
  const expiryHelp = useId();
  const grant = grants.find(({ id }) => id === grantId);
  const unavailable =
    "Couldn’t confirm token creation. Refresh the grant and check its tokens before trying again.";
  const action = useApiAction<
    { credential?: unknown },
    [FactoryMachineTokenCommand, string, string]
  >({
    // The factory travels with the request, so a token that arrives after a
    // factory switch is still shown only on the factory it belongs to.
    call: (command, id, factory) =>
      requestAccess(tokenEndpoint(workspaceId, factory, id), unavailable, command),
    errorText: unavailable,
    onSuccess: ({ credential }, [, , factory]) => {
      if (typeof credential !== "string" || !credential) throw new Error(unavailable);
      form.current?.reset();
      onCreated({ factoryId: factory, value: credential });
      router.refresh();
    },
    setFlashMessage: setFeedback,
  });

  useEffect(() => {
    if (shown.current && !secretShown) name.current?.focus();
    shown.current = secretShown;
  }, [secretShown]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!grant) {
      setFeedback({ kind: "error", text: "Choose the grant this token belongs to." });
      return;
    }
    const fields = new FormData(event.currentTarget);
    const date = fields.get("expiresAt");
    const expiry = typeof date === "string" && date ? new Date(date) : null;
    if (expiry && (!Number.isFinite(expiry.getTime()) || !inFuture(expiry))) {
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
    void action.run(request.data, grant.id, factoryId);
  }

  return (
    <form className="min-w-0 space-y-4" hidden={secretShown} onSubmit={submit} ref={form}>
      <InlineActionMessage message={secretShown ? null : feedback} />
      <fieldset className="min-w-0 space-y-4" disabled={action.isBusy || secretShown}>
        <legend className="sr-only">New machine token</legend>
        {grants.length > 1 || (grants[0] && grants[0].label) ? (
          <GovernanceSelect
            choices={grants.map(({ id, label, version }) => ({
              id,
              label: `${label ?? "Execution grant"} (v${version})`,
            }))}
            emptyOption={{ disabled: true, label: "Choose a grant", value: "" }}
            label="Execution grant"
            labelClassName="type-label text-foreground"
            name="grant"
            onValueChange={setGrantId}
            required
            search
            value={grantId}
            wrap
          />
        ) : null}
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
          {grant ? (
            grant.command_scopes.map((scope) => (
              <label className="flex items-center gap-2 text-sm text-foreground" key={scope}>
                <input name="scope" type="checkbox" value={scope} />
                {factoryCommandLabels[scope]}
              </label>
            ))
          ) : (
            <p className="type-secondary text-muted">Choose a grant to see its commands.</p>
          )}
        </fieldset>
        <p className="type-secondary text-muted">
          Access ends when this grant expires, changes, or is revoked.
        </p>
        <Button className="ui-button ui-button-primary" type="submit">
          <ActionButtonLabel
            idle="Create machine token"
            pending={action.isBusy}
            pendingLabel="Creating…"
          />
        </Button>
      </fieldset>
    </form>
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
        <Button
          aria-label={`Revoke token ${token.name}`}
          className="ui-button-danger"
          type="button"
        >
          Revoke token
        </Button>
      }
    />
  );
}

const tokenStatuses = {
  Active: "healthy",
  Expired: "canceled",
  "Factory archived": "archived",
  "Grant unavailable": "blocked",
  Revoked: "canceled",
} as const satisfies Record<string, StatusValue>;

function tokenStatus(
  token: Token,
  grant: TokenGrant | undefined,
  factoryActive: boolean,
  asOf: number,
): keyof typeof tokenStatuses {
  if (token.revoked_at) return "Revoked";
  if (!factoryActive) return "Factory archived";
  if (!grant || grant.revoked_at || token.execution_grant_version !== grant.version)
    return "Grant unavailable";
  if (Date.parse(token.expires_at ?? grant.expires_at) <= asOf) return "Expired";
  return "Active";
}

function TokenRow({
  asOf,
  factoryActive,
  factoryId,
  grant,
  showGrant,
  token,
  workspaceId,
}: {
  asOf: number;
  factoryActive: boolean;
  factoryId: string;
  grant: TokenGrant | undefined;
  showGrant: boolean;
  token: Token;
  workspaceId: string;
}) {
  const status = tokenStatus(token, grant, factoryActive, asOf);
  const grantId = token.execution_grant_id ?? grant?.id;
  const grantLabel = grant?.label ?? "Execution grant unavailable";
  return (
    <li className="flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-4 sm:px-5">
      <div className="min-w-0 flex-1 basis-[18rem] space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-foreground wrap-anywhere">{token.name}</span>
          <Status compact label={status} value={tokenStatuses[status]} />
        </div>
        <p className="type-secondary text-muted wrap-anywhere">
          <span>{token.scopes.map((scope) => factoryCommandLabels[scope]).join(", ")}</span>
          {showGrant ? (
            <>
              {" · "}
              {grant?.href ? (
                <Link className="hover:text-accent hover:underline" href={grant.href}>
                  {grantLabel}
                </Link>
              ) : (
                grantLabel
              )}{" "}
              (v{token.execution_grant_version})
            </>
          ) : null}
        </p>
        <p className="type-secondary text-muted wrap-anywhere">
          {token.last_used_at ? (
            <>
              Last used <GovernanceDate value={token.last_used_at} />
              {token.last_used_scope ? ` for ${factoryCommandLabels[token.last_used_scope]}` : ""}
            </>
          ) : (
            "Never used"
          )}
          {" · "}
          {token.revoked_at ? (
            <>
              Revoked <GovernanceDate value={token.revoked_at} />
            </>
          ) : token.expires_at ? (
            <>
              Expires <GovernanceDate value={token.expires_at} />
            </>
          ) : grant?.expires_at ? (
            <>
              Expires with its grant on <GovernanceDate value={grant.expires_at} />
            </>
          ) : (
            "Expires with its grant"
          )}
        </p>
      </div>
      {!token.revoked_at && grantId ? (
        <div className="flex flex-wrap items-center gap-2">
          <RevokeMachineToken
            endpoint={tokenEndpoint(workspaceId, factoryId, grantId)}
            token={token}
          />
        </div>
      ) : null}
    </li>
  );
}

function canIssue(grant: Grant, factoryActive: boolean, asOf: number) {
  return (
    factoryActive &&
    !grant.revoked_at &&
    Date.parse(grant.expires_at) > asOf &&
    grant.command_scopes.length > 0
  );
}

/**
 * The Machine tokens section: the factory-wide list on the main page, or one
 * grant's tokens on the grant view. "New machine token" opens the form (with a
 * grant picker on the main page) at the top of the sheet; a new token's
 * one-time value replaces the form there.
 */
export function MachineTokensSection({
  asOf,
  blocked,
  collapseHistory = false,
  factoryActive,
  factoryId,
  footer,
  grants,
  initiallyOpen = false,
  issuableGrants,
  paged,
  showGrant,
  tokens,
  unavailable = false,
  workspaceId,
}: {
  asOf: number;
  /** One line saying what the section needs, shown when no grant can issue tokens. */
  blocked?: ReactNode;
  /** Put inactive tokens (revoked, expired, or on an unavailable grant) in one collapsed row at the end. */
  collapseHistory?: boolean;
  factoryActive: boolean;
  factoryId: string;
  footer?: ReactNode;
  /** Every grant the listed tokens belong to. */
  grants: TokenGrant[];
  initiallyOpen?: boolean;
  issuableGrants: (Grant & { label?: string })[];
  paged: boolean;
  showGrant: boolean;
  tokens: Token[];
  /** The token list couldn't be read; the form still works. */
  unavailable?: boolean;
  workspaceId: string;
}) {
  const issuable = issuableGrants.filter((grant) => canIssue(grant, factoryActive, asOf));
  // A new token's value lives here, not in the form, so it stays on screen
  // until Done even if a refresh leaves no grant that can issue another one.
  // One value is held per factory: a token that arrives after a factory switch
  // waits on its own factory, and a token created elsewhere doesn't replace it.
  const [issued, setIssued] = useState<ReadonlyMap<string, string>>(new Map());
  const secret = issued.get(factoryId) ?? null;
  const grantOf = (token: Token) =>
    grants.find(({ id }) => id === token.execution_grant_id) ??
    (grants.length === 1 && !token.execution_grant_id ? grants[0] : undefined);
  const rows = tokens.map((token) => ({
    token,
    current: tokenStatus(token, grantOf(token), factoryActive, asOf) === "Active",
  }));
  const current = collapseHistory ? rows.filter((row) => row.current) : rows;
  const history = collapseHistory ? rows.filter((row) => !row.current) : [];
  const row = ({ token }: (typeof rows)[number]) => (
    <TokenRow
      asOf={asOf}
      factoryActive={factoryActive}
      factoryId={factoryId}
      grant={grantOf(token)}
      key={token.id}
      showGrant={showGrant}
      token={token}
      workspaceId={workspaceId}
    />
  );

  return (
    <AccessFormSection
      actionLabel="New machine token"
      description={machineTokensDescription}
      form={
        secret || issuable.length ? (
          <div className="min-w-0 space-y-4">
            {secret ? (
              <OneTimeSecret
                copiedText="Token copied."
                copyFailedText="Select the token text and copy it manually."
                copyLabel="Copy token"
                label="Machine token"
                onDone={() =>
                  setIssued((held) => {
                    const rest = new Map(held);
                    rest.delete(factoryId);
                    return rest;
                  })
                }
                sentence="Copy this machine token now. Wallie won’t show it again after you select Done."
                value={secret}
              />
            ) : null}
            {issuable.length ? (
              <CreateMachineToken
                factoryId={factoryId}
                grants={issuable}
                onCreated={(token) =>
                  setIssued((held) => new Map(held).set(token.factoryId, token.value))
                }
                secretShown={Boolean(secret)}
                workspaceId={workspaceId}
              />
            ) : null}
          </div>
        ) : null
      }
      holdOpen={Boolean(secret)}
      id="machine-tokens"
      initiallyOpen={initiallyOpen && issuable.length > 0}
      primary={!tokens.length && !paged && !unavailable}
      title="Machine tokens"
    >
      {!issuable.length && blocked ? <div className="min-w-0 p-4 sm:p-5">{blocked}</div> : null}
      {unavailable ? (
        <p className="type-secondary p-4 text-muted sm:p-5">
          Couldn’t load machine tokens. Reload this page to try again.
        </p>
      ) : tokens.length ? (
        <ul aria-label="Machine tokens" className="divide-y divide-border">
          {current.map(row)}
          {history.length ? (
            <li>
              <details>
                <summary className="type-secondary w-fit cursor-pointer px-4 py-3 text-muted sm:px-5">
                  {history.length} inactive {history.length === 1 ? "token" : "tokens"}
                  {paged || footer ? " on this page" : ""}
                </summary>
                <ul className="divide-y divide-border border-t border-border">
                  {history.map(row)}
                </ul>
              </details>
            </li>
          ) : null}
        </ul>
      ) : issuable.length || !blocked ? (
        <EmptyState
          density="compact"
          description={
            paged
              ? "You’ve seen every token for this grant."
              : "Issue a token when a machine needs to call Wallie on this grant’s behalf."
          }
          illustration={paged ? "page-end" : "shield-idle"}
          surface="embedded"
          title={paged ? "No more machine tokens." : "No machine tokens yet."}
        />
      ) : null}
      {footer ? <div className="min-w-0 px-4 py-3 sm:px-5">{footer}</div> : null}
    </AccessFormSection>
  );
}

/** One grant's tokens, on the grant view. */
export function GrantMachineTokens({
  asOf,
  factoryActive,
  factoryId,
  footer,
  grant,
  paged,
  tokens,
  workspaceId,
}: {
  asOf: number;
  factoryActive: boolean;
  factoryId: string;
  footer?: ReactNode;
  grant: Grant;
  paged: boolean;
  tokens: Token[];
  workspaceId: string;
}) {
  const activeGrant = factoryActive && !grant.revoked_at && Date.parse(grant.expires_at) > asOf;
  return (
    <MachineTokensSection
      asOf={asOf}
      blocked={
        <p className="type-secondary text-muted">
          {activeGrant
            ? "This grant can’t issue tokens without a machine command scope."
            : "Tokens can’t be created with this grant."}
        </p>
      }
      factoryActive={factoryActive}
      factoryId={factoryId}
      footer={footer}
      grants={[grant]}
      initiallyOpen={!tokens.length && !paged}
      issuableGrants={[grant]}
      paged={paged}
      showGrant={false}
      tokens={tokens}
      workspaceId={workspaceId}
    />
  );
}

/** Blocked line for the factory-wide section: tokens need a grant with a machine command. */
export function MachineTokensBlocked() {
  return (
    <BlockedNote href="#execution-grants" linkLabel="Go to Execution grants">
      Needs an approved grant that allows at least one machine command.
    </BlockedNote>
  );
}
