"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { requestAccess } from "./access-request";
import {
  GovernanceSelect,
  matchesGovernanceSearch,
  type GovernanceChoice as Choice,
} from "./governance-fields";
import { GrantScopeSummary, PolicyLimits, type GovernancePolicy } from "./governance-grant-summary";
import { RequestDeadlineError } from "@/features/settings/access-request-deadline";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  createServicePrincipalSchema,
  factoryExecutionGrantCommandSchema,
} from "@/lib/factory-execution-grants/contracts";
import { factoryCommandLabels } from "@/lib/factory-machine-tokens/contracts";
import {
  factorySettingsPath,
  workspaceGovernancePath,
  workspaceIntegrationsPath,
  workspaceMembersPath,
} from "@/lib/routes";

type Scope = { factoryId: string; workspaceId: string; workspaceSlug: string };
type Command = z.output<typeof factoryExecutionGrantCommandSchema>;
const commandChoices = Object.entries(factoryCommandLabels).map(([id, label]) => ({ id, label }));
const idReceipt = z.object({ id: z.string().uuid() });
const principalUnavailable =
  "Couldn’t confirm the service principal was created. Reload Access before trying again.";
const approvalUnavailable = "Couldn’t confirm grant approval. Reload Access before trying again.";
const revocationUnavailable =
  "Couldn’t confirm grant revocation. Reload and review the grant before trying again.";

function route(scope: Scope, resource: "service-principals" | "execution-grants") {
  return `/api/workspaces/${scope.workspaceId}/factories/${scope.factoryId}/${resource}`;
}

function ChoiceField({
  choices,
  label,
  name,
  onChange,
  value,
}: {
  choices: Choice[];
  label: string;
  name: string;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <GovernanceSelect
      choices={choices}
      emptyOption={{ disabled: true, label: `Choose ${label.toLowerCase()}`, value: "" }}
      label={label}
      labelClassName="type-label text-foreground"
      name={name}
      onValueChange={onChange}
      required
      value={value}
      wrap
    />
  );
}

function ScopeChoices({
  choices,
  label,
  name,
  excluded,
  selected,
  onChange,
}: {
  choices: Choice[];
  label: string;
  name: string;
  excluded?: string;
  selected: string[];
  onChange: (value: string[]) => void;
}) {
  const [filter, setFilter] = useState("");
  const matched = choices.filter(({ label }) => matchesGovernanceSearch(label, filter));
  return (
    <fieldset className="min-w-0 rounded-content border border-border px-3 py-2">
      <legend className="type-label px-1 text-foreground">
        {label} · {selected.length ? `${selected.length} selected` : "None"}
      </legend>
      {choices.length > 8 && (
        <label className="mt-1 block space-y-1">
          <span className="type-secondary text-muted">Filter {label.toLowerCase()}</span>
          <input
            className="ui-input"
            onChange={(event) => setFilter(event.currentTarget.value)}
            type="search"
            value={filter}
          />
        </label>
      )}
      <div className="mt-1 max-h-60 space-y-2 overflow-auto py-1">
        {choices.length ? (
          choices.map(({ id, label }) => (
            <label
              className={`${matchesGovernanceSearch(label, filter) ? "flex" : "hidden"} min-w-0 items-start gap-2 text-sm text-foreground`}
              key={id}
            >
              <input
                checked={selected.includes(id)}
                className="mt-0.5"
                disabled={excluded === id}
                name={name}
                onChange={(event) =>
                  onChange(
                    event.currentTarget.checked
                      ? [...selected, id]
                      : selected.filter((value) => value !== id),
                  )
                }
                type="checkbox"
                value={id}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
            </label>
          ))
        ) : (
          <p className="type-secondary text-muted">No options available.</p>
        )}
        {choices.length > 0 && matched.length === 0 && (
          <p className="type-secondary text-muted" role="status">
            No matching options.
          </p>
        )}
      </div>
    </fieldset>
  );
}

export function CreateServicePrincipal({
  scope,
  factoryName,
  primary = false,
}: {
  scope: Scope;
  factoryName: string;
  /** Primary only while the factory has no service principal. */
  primary?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [navigating, navigate] = useTransition();
  const [name, setName] = useState("");
  const [identifier, setIdentifier] = useState<string>();
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const hint = useId();
  const slugId = useId();
  const suggestedIdentifier = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  const action = useApiAction<unknown, [z.output<typeof createServicePrincipalSchema>]>({
    call: async (input) => {
      const response = await requestAccess(
        route(scope, "service-principals"),
        principalUnavailable,
        input,
      );
      if (response.status === 409) {
        const body = z
          .object({ code: z.string() })
          .safeParse(await response.json().catch(() => null));
        switch (body.data?.code) {
          case "identifier_taken":
            throw new Error("This identifier is already in use. Choose a different one.");
          case "factory_archived":
            throw new Error(
              "This factory is archived. Restore it before creating a service principal.",
            );
          default:
            throw new Error("Couldn’t create the service principal. Reload and try again.");
        }
      }
      return response;
    },
    errorText: principalUnavailable,
    onSuccess: (payload) => {
      const receipt = z.object({ principal: idReceipt }).safeParse(payload);
      if (!receipt.success) throw new Error(principalUnavailable);
      setOpen(false);
      setName("");
      setIdentifier(undefined);
      navigate(() =>
        router.push(
          workspaceGovernancePath(scope.workspaceSlug, {
            factory: scope.factoryId,
            principal: receipt.data.principal.id,
          }),
        ),
      );
    },
    setFlashMessage: setFeedback,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const command = createServicePrincipalSchema.safeParse({
      name: fields.get("name"),
      slug: fields.get("slug"),
    });
    if (!command.success) {
      setFeedback({ kind: "error", text: "Provide a name and a lowercase hyphenated identifier." });
      return;
    }
    setFeedback(null);
    void action.run(command.data);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !action.isBusy && !navigating && setOpen(next)}>
      <DialogTrigger asChild>
        <Button
          className={primary ? "ui-button ui-button-primary" : "ui-button"}
          disabled={navigating}
          type="button"
        >
          New service principal
        </Button>
      </DialogTrigger>
      <DialogContent
        description={
          <>
            Creates an identity in <strong className="wrap-anywhere">{factoryName}</strong> without
            granting access or issuing credentials.
          </>
        }
        dismissible={!action.isBusy}
        title="New service principal"
      >
        <form className="min-w-0 space-y-4" onSubmit={submit}>
          <InlineActionMessage message={feedback} />
          <fieldset
            aria-busy={action.isBusy}
            className="min-w-0 space-y-4"
            disabled={action.isBusy}
          >
            <legend className="sr-only">Service principal details</legend>
            <div className="grid gap-4">
              <label className="block min-w-0 space-y-1.5">
                <span className="type-label text-foreground">Name</span>
                <input
                  autoComplete="off"
                  className="ui-input"
                  maxLength={120}
                  name="name"
                  onChange={(event) => setName(event.currentTarget.value)}
                  required
                  value={name}
                />
              </label>
              <div className="min-w-0 space-y-1.5">
                <label className="block type-label text-foreground" htmlFor={slugId}>
                  Identifier
                </label>
                <input
                  aria-describedby={hint}
                  autoComplete="off"
                  className="ui-input"
                  id={slugId}
                  maxLength={60}
                  name="slug"
                  onChange={(event) => setIdentifier(event.currentTarget.value)}
                  pattern="[a-z0-9]+(-[a-z0-9]+)*"
                  required
                  spellCheck={false}
                  value={identifier ?? suggestedIdentifier}
                />
                <span className="block type-secondary text-muted" id={hint}>
                  Use lowercase letters, numbers, and hyphens, like{" "}
                  <code translate="no">release-runner</code>. Integrations use this identifier.
                </span>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <DialogClose asChild>
                <Button className="ui-button" type="button">
                  Close
                </Button>
              </DialogClose>
              <Button className="ui-button ui-button-primary" type="submit">
                <ActionButtonLabel
                  idle="Create service principal"
                  pending={action.isBusy}
                  pendingLabel="Creating…"
                />
              </Button>
            </div>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GrantFormGroup({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section className="min-w-0 space-y-3">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}

export function ApproveGrant({
  scope,
  principals,
  repositories,
  policies,
  members,
  tools,
  isOperator,
  selectedPrincipal,
}: {
  scope: Scope;
  principals: Choice[];
  repositories: Choice[];
  policies: GovernancePolicy[];
  members: Choice[];
  tools: Choice[];
  isOperator: boolean;
  selectedPrincipal?: string;
}) {
  const router = useRouter();
  const { pushToast } = useToast();
  const [principal, setPrincipal] = useState(selectedPrincipal ?? "");
  const [writable, setWritable] = useState("");
  const [policy, setPolicy] = useState("");
  const [payer, setPayer] = useState("");
  const [readOnly, setReadOnly] = useState<string[]>([]);
  const [operations, setOperations] = useState<string[]>([]);
  const [commands, setCommands] = useState<string[]>([]);
  const [expiresAt, setExpiresAt] = useState("");
  const [expiryPreview, setExpiryPreview] = useState("");
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const [navigating, navigate] = useTransition();
  // Approving creates a new grant each time, so an attempt that may have succeeded is not repeated.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const expiryHint = useId();
  const action = useApiAction<unknown, [Command]>({
    call: (input) => requestAccess(route(scope, "execution-grants"), approvalUnavailable, input),
    errorText: approvalUnavailable,
    onSuccess: (payload) => {
      const receipt = z.object({ grant: idReceipt }).safeParse(payload);
      if (!receipt.success) throw new Error(approvalUnavailable);
      pushToast({
        title: "Grant approved",
        description: "The current release is unchanged.",
        tone: "success",
      });
      navigate(() =>
        router.push(
          workspaceGovernancePath(scope.workspaceSlug, {
            factory: scope.factoryId,
            grant: receipt.data.grant.id,
          }),
        ),
      );
    },
    onError: (message, error) => {
      if (message === approvalUnavailable || error instanceof RequestDeadlineError) {
        setUnconfirmed(true);
      }
    },
    setFlashMessage: setFeedback,
  });
  const canSubmit =
    principals.length > 0 && repositories.length > 0 && policies.length > 0 && members.length > 0;
  const selectedPolicy = policies.find(({ id }) => id === policy);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (navigating || unconfirmed) return;
    const fields = new FormData(event.currentTarget);
    const expiry = new Date(String(fields.get("expiresAt") ?? ""));
    if (!Number.isFinite(expiry.getTime()) || expiry.getTime() <= Date.now()) {
      setFeedback({ kind: "error", text: "Choose a future expiry." });
      return;
    }
    if (!selectedPolicy?.requirements) {
      setFeedback({
        kind: "error",
        text: "Choose a policy whose limits are available.",
      });
      return;
    }
    const command = factoryExecutionGrantCommandSchema.safeParse({
      action: "approve",
      servicePrincipalId: fields.get("principal"),
      writableRepositoryId: fields.get("writable"),
      readContextRepositoryIds: fields.getAll("readonly"),
      toolIds: fields.getAll("tools"),
      commandScopes: fields.getAll("commands"),
      executionPolicyRevisionId: fields.get("policy"),
      budgetPayerMemberId: fields.get("payer"),
      expiresAt: expiry.toISOString(),
    });
    if (!command.success) {
      setFeedback({
        kind: "error",
        text: "Check the grant scope. Choose up to 50 read-only repositories and 32 tool operations.",
      });
      return;
    }
    setFeedback(null);
    void action.run(command.data);
  }

  if (!canSubmit) {
    return (
      <ul className="list-disc space-y-1 pl-5 type-secondary text-muted">
        {!principals.length && (
          <li>
            <a className="underline" href="#service-principals">
              Create a service principal
            </a>{" "}
            for this factory.
          </li>
        )}
        {!repositories.length && (
          <li>
            {isOperator ? (
              <Link
                className="underline"
                href={workspaceIntegrationsPath(scope.workspaceSlug, "repositories")}
              >
                Set up a writable repository
              </Link>
            ) : (
              "Ask a workspace owner or admin to set up a writable repository"
            )}{" "}
            for this factory.
          </li>
        )}
        {!policies.length && (
          <li>
            {isOperator ? (
              <Link
                className="underline"
                href={factorySettingsPath(scope.workspaceSlug, "agent-runtime")}
              >
                Set an execution policy
              </Link>
            ) : (
              "Ask a workspace owner or admin to set an execution policy"
            )}{" "}
            in Workspace → Integrations → Agent runtime.
          </li>
        )}
        {!members.length && (
          <li>
            {isOperator ? (
              <Link className="underline" href={workspaceMembersPath(scope.workspaceSlug)}>
                Add or reactivate a workspace member
              </Link>
            ) : (
              "Ask a workspace owner or admin to add or reactivate a workspace member"
            )}{" "}
            to be the budget payer.
          </li>
        )}
      </ul>
    );
  }

  const choiceName = (choices: Choice[], id: string) =>
    choices.find((choice) => choice.id === id)?.label ?? "Not selected";

  return (
    <form className="min-w-0 space-y-5" onSubmit={submit}>
      <InlineActionMessage message={feedback} />
      <fieldset className="min-w-0 space-y-5" disabled={action.isBusy || navigating}>
        <legend className="sr-only">Execution grant scope</legend>
        <GrantFormGroup title="Who and where">
          <div className="grid gap-4 sm:grid-cols-2">
            <ChoiceField
              choices={principals}
              label="Service principal"
              name="principal"
              onChange={setPrincipal}
              value={principal}
            />
            <ChoiceField
              choices={repositories}
              label="Writable repository"
              name="writable"
              onChange={(id) => {
                setWritable(id);
                setReadOnly((current) => current.filter((entry) => entry !== id));
              }}
              value={writable}
            />
          </div>
          <ScopeChoices
            choices={repositories}
            excluded={writable}
            label="Read-only repositories"
            name="readonly"
            onChange={setReadOnly}
            selected={readOnly}
          />
        </GrantFormGroup>
        <GrantFormGroup title="What it may use">
          <div className="grid gap-4 sm:grid-cols-2">
            <ScopeChoices
              choices={tools}
              label="Allowed tool operations"
              name="tools"
              onChange={setOperations}
              selected={operations}
            />
            <ScopeChoices
              choices={commandChoices}
              label="Machine command scopes"
              name="commands"
              onChange={setCommands}
              selected={commands}
            />
          </div>
        </GrantFormGroup>
        <GrantFormGroup title="Limits and expiry">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <ChoiceField
                choices={policies}
                label="Execution policy"
                name="policy"
                onChange={setPolicy}
                value={policy}
              />
              <PolicyLimits policy={selectedPolicy} />
            </div>
            <div>
              <ChoiceField
                choices={members}
                label="Budget payer"
                name="payer"
                onChange={setPayer}
                value={payer}
              />
              <p className="type-secondary mt-1 text-muted">
                The active workspace member accountable for execution budget usage under this grant.
              </p>
            </div>
            <div className="min-w-0 space-y-1.5">
              <label className="block type-label text-foreground" htmlFor={`${expiryHint}-field`}>
                Expires at
              </label>
              <input
                aria-describedby={expiryHint}
                className="ui-input"
                id={`${expiryHint}-field`}
                name="expiresAt"
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setExpiresAt(value);
                  const date = new Date(value);
                  setExpiryPreview(
                    Number.isFinite(date.getTime())
                      ? new Intl.DateTimeFormat(undefined, {
                          dateStyle: "medium",
                          timeStyle: "long",
                        }).format(date)
                      : "",
                  );
                }}
                required
                type="datetime-local"
                value={expiresAt}
              />
              <p className="type-secondary text-muted" id={expiryHint}>
                Uses your local time zone.
              </p>
            </div>
          </div>
        </GrantFormGroup>
        <div className="space-y-2 border-t border-border pt-4">
          <h3 className="type-label text-foreground">Review grant permissions</h3>
          <GrantScopeSummary
            commands={commands.map((id) => choiceName(commandChoices, id))}
            expires={expiryPreview || "Not selected"}
            payer={choiceName(members, payer)}
            policy={selectedPolicy}
            policyPlaceholder="Choose an execution policy"
            principal={choiceName(principals, principal)}
            readOnly={readOnly.map((id) => choiceName(repositories, id))}
            tools={operations.map((id) => choiceName(tools, id))}
            writable={choiceName(repositories, writable)}
          />
          {!commands.length && (
            <p className="type-secondary text-muted">
              Machine tokens and OAuth clients need at least one machine command scope.
            </p>
          )}
          <p className="type-secondary text-muted">
            This grants the selected permissions. It doesn’t change the current release.
          </p>
        </div>
        <Button className="ui-button ui-button-primary" disabled={unconfirmed} type="submit">
          <ActionButtonLabel
            idle="Approve grant"
            pending={action.isBusy || navigating}
            pendingLabel="Approving…"
          />
        </Button>
      </fieldset>
    </form>
  );
}

export function RevokeGrant({
  scope,
  grantId,
  version,
  target,
  pinned,
  dependencies,
  dependencyLookup,
  eventDependenciesUnavailable,
}: {
  scope: Scope;
  grantId: string;
  version: number;
  target: string;
  pinned: boolean;
  dependencies: string[];
  dependencyLookup: "checked" | "failed" | "not-checked";
  eventDependenciesUnavailable?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const [stale, setStale] = useState(false);
  const action = useApiAction<unknown, [Command]>({
    call: async (input) => {
      const response = await requestAccess(
        route(scope, "execution-grants"),
        revocationUnavailable,
        input,
      );
      if (response.status === 409) setStale(true);
      return response;
    },
    errorText: revocationUnavailable,
    onSuccess: (payload) => {
      const receipt = z
        .object({
          grant: idReceipt.extend({ version: z.number(), revoked_at: z.string() }),
        })
        .safeParse(payload);
      if (
        !receipt.success ||
        receipt.data.grant.id !== grantId ||
        receipt.data.grant.version !== version + 1
      ) {
        setStale(true);
        throw new Error(revocationUnavailable);
      }
      setOpen(false);
      setReason("");
      router.refresh();
    },
    setFlashMessage: setFeedback,
  });

  function confirm() {
    if (stale) return;
    const command = factoryExecutionGrantCommandSchema.safeParse({
      action: "revoke",
      grantId,
      expectedVersion: version,
      reason,
    });
    if (!command.success) {
      setFeedback({ kind: "error", text: "Keep the reason on one line and within 400 bytes." });
      return;
    }
    setFeedback(null);
    void action.run(command.data);
  }

  return (
    <DestructiveConfirmationDialog
      actionDisabled={stale}
      actionLabel="Revoke grant"
      cancelLabel="Keep grant"
      description={
        <>
          This removes the access granted to{" "}
          <strong className="[overflow-wrap:anywhere]">{target}</strong> under this version.
          Dependent machine tokens, OAuth access, and event subscriptions can stop working. This
          can’t be undone.
        </>
      }
      errorMessage={feedback?.text}
      onConfirm={confirm}
      onOpenChange={(value) => {
        setOpen(value);
        setFeedback(null);
      }}
      open={open}
      pending={action.isBusy}
      pendingLabel="Revoking…"
      title={`Revoke execution grant v${version}?`}
      trigger={
        <Button
          aria-label={`Revoke grant v${version} for ${target}`}
          className="ui-button-danger"
          type="button"
        >
          Revoke grant
        </Button>
      }
    >
      <div className="mt-3 space-y-2 type-secondary text-muted [overflow-wrap:anywhere]">
        {pinned && (
          <p className="font-medium text-foreground">
            The current release uses this version. Publish a release with an active grant to start
            new sessions.
          </p>
        )}
        <p>Publishing a replacement won’t unblock queued attempts pinned to this version.</p>
        {dependencyLookup === "not-checked" ? (
          <p>Dependency details weren’t checked for this grant.</p>
        ) : (
          <>
            <p>This list may miss some dependencies, including bindings on other pages.</p>
            {dependencyLookup === "failed" && (
              <p>Couldn’t load some machine token or OAuth dependency information.</p>
            )}
          </>
        )}
        {eventDependenciesUnavailable && (
          <p>Couldn’t check some event subscription dependencies.</p>
        )}
        {dependencies.length > 0 ? (
          <div>
            <p className="font-medium text-foreground">Known dependencies</p>
            <ul aria-label="Known dependencies" className="list-disc pl-5">
              {dependencies.map((dependency) => (
                <li key={dependency}>{dependency}</li>
              ))}
            </ul>
          </div>
        ) : dependencyLookup === "checked" && !eventDependenciesUnavailable ? (
          <p>No dependencies found in this partial check.</p>
        ) : null}
      </div>
      <label className="mt-4 block min-w-0 space-y-1.5">
        <span className="type-label text-foreground">Reason (optional)</span>
        <input
          className="ui-input"
          disabled={action.isBusy}
          maxLength={400}
          onChange={(event) => setReason(event.currentTarget.value)}
          value={reason}
        />
      </label>
      {stale && (
        <Button className="ui-button mt-3" onClick={() => window.location.reload()} type="button">
          Reload and review
        </Button>
      )}
    </DestructiveConfirmationDialog>
  );
}
