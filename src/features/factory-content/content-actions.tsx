"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useId, useState, useTransition, type FormEvent, type Ref } from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { SelectField } from "@/components/ui/select";
import { useOptionalToast } from "@/components/ui/toast";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import { contextSourceCommandSchema } from "@/lib/factory-context/contracts";
import { factoryMemoryCommandSchema } from "@/lib/factory-memory/contracts";
import { workspaceContextPath, workspaceGovernancePath, workspaceMemoryPath } from "@/lib/routes";

import type { ContextRepositoryOption, MemoryIdentity } from "./content-data";

type Scope = { workspaceId: string; workspaceSlug: string; factoryId: string };
type ContextCommand = z.output<typeof contextSourceCommandSchema>;
type MemoryCommand = z.output<typeof factoryMemoryCommandSchema>;
const resultId = z.object({ id: z.string().uuid() });
const pendingMemoryResult = z.object({
  memory: resultId.extend({ pending_revision_id: z.string().uuid() }),
});
type MemoryListQuery = { q?: string; after?: string };

const contextFailure = z.object({
  code: z.string(),
  existingSourceId: z.string().uuid().optional(),
});

const grantExpiry = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

function contextOptionValue(option: ContextRepositoryOption) {
  return `${option.repository_id}:${option.grant_id}:${option.grant_version}`;
}

function useContentCommand(
  scope: Scope,
  resource: "context-sources" | "memories",
  memoryListQuery?: MemoryListQuery,
) {
  const router = useRouter();
  const { pushToast } = useOptionalToast();
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [contextRecovery, setContextRecovery] = useState<z.output<typeof contextFailure> | null>(
    null,
  );
  const [pendingCommand, setPendingCommand] = useState<ContextCommand | MemoryCommand>();
  function unconfirmed(command: ContextCommand | MemoryCommand): never {
    if (command.action === "sync") {
      setContextRecovery({ code: "sync_result_unavailable" });
      throw new Error("Couldn’t confirm the sync result. Refresh before trying again.");
    }
    throw new Error(
      command.action === "register"
        ? "Couldn’t confirm the source was added. Check Context before trying again."
        : "Couldn’t confirm the change. Reload this page before trying again.",
    );
  }
  const action = useApiAction<unknown, [ContextCommand | MemoryCommand]>({
    call: async (command) => {
      setPendingCommand(command);
      const response = await fetch(
        `/api/workspaces/${scope.workspaceId}/factories/${scope.factoryId}/${resource}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(command),
        },
      ).catch(() => unconfirmed(command));
      if (response.status >= 500) unconfirmed(command);
      const payload: unknown = await response
        .clone()
        .json()
        .catch(() => null);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) unconfirmed(command);
      if (resource === "context-sources" && !response.ok) {
        const failure = contextFailure.safeParse(payload);
        if (failure.success) {
          setContextRecovery(failure.data);
          if (
            command.action === "sync" &&
            ["access_revoked", "deleted", "source_unavailable", "factory_archived"].includes(
              failure.data.code,
            )
          ) {
            router.refresh();
          }
        }
      }
      return response;
    },
    errorText: "Could not save the change.",
    setFlashMessage: setMessage,
    onSuccess(payload, [command]) {
      if (command.action === "register") {
        const parsed = z.object({ source: resultId }).safeParse(payload);
        if (!parsed.success) return unconfirmed(command);
        router.push(
          workspaceContextPath(scope.workspaceSlug, {
            factory: scope.factoryId,
            source: parsed.data.source.id,
          }),
        );
      } else if (command.action === "propose" || command.action === "correct") {
        const parsed = pendingMemoryResult.safeParse(payload);
        if (!parsed.success) return unconfirmed(command);
        const { memory } = parsed.data;
        if (command.action === "correct" && memory.id !== command.memoryId)
          return unconfirmed(command);
        router.push(
          workspaceMemoryPath(scope.workspaceSlug, {
            factory: scope.factoryId,
            ...memoryListQuery,
            memory: memory.id,
            revision: memory.pending_revision_id,
          }),
        );
        pushToast({
          title:
            command.action === "propose"
              ? "Memory imported for review"
              : "Revision saved for review",
          tone: "success",
        });
      } else {
        if (command.action === "review" || command.action === "forget") {
          const parsed = z.object({ memory: resultId }).safeParse(payload);
          if (!parsed.success || parsed.data.memory.id !== command.memoryId)
            return unconfirmed(command);
        }
        if (command.action === "review") {
          pushToast({
            title: command.decision === "approve" ? "Revision approved" : "Revision rejected",
            tone: "success",
          });
        } else if (command.action === "forget") {
          pushToast({ title: "Memory forgotten", tone: "success" });
        } else if (command.action === "remove") {
          const parsed = z
            .object({ source: resultId.extend({ status: z.literal("deleted") }) })
            .safeParse(payload);
          if (!parsed.success || parsed.data.source.id !== command.sourceId)
            return unconfirmed(command);
          pushToast({ title: "Source removed", tone: "success" });
        }
        if (command.action === "sync") {
          const parsed = z
            .object({ source: resultId.extend({ status: z.string() }) })
            .safeParse(payload);
          if (!parsed.success || parsed.data.source.id !== command.sourceId)
            return unconfirmed(command);
          switch (parsed.data.source.status) {
            case "synced":
              setMessage({
                kind: "success",
                text: "Source synced.",
              });
              break;
            case "stale":
              setMessage({
                kind: "error",
                text: "Sync could not confirm the file. The last verified revision is retained.",
              });
              break;
            case "upstream_deleted":
              setMessage({
                kind: "error",
                text: "The file is missing upstream. Check the repository path before trying again.",
              });
              break;
            case "access_revoked":
              setMessage({
                kind: "error",
                text: "Couldn’t sync: repository access is unavailable. Review the execution grant in Access.",
              });
              break;
            default:
              setMessage({
                kind: "error",
                text: "Sync did not make a revision available. Check the file and try again.",
              });
          }
        }
        router.refresh();
      }
      setConfirm(false);
    },
  });
  function clearFeedback() {
    setMessage(null);
    if (resource === "context-sources") setContextRecovery(null);
  }
  const run = (command: ContextCommand | MemoryCommand) => {
    clearFeedback();
    return action.run(command);
  };
  const lastCommandWasConfirmation =
    pendingCommand?.action === (resource === "context-sources" ? "remove" : "forget");
  return {
    ...action,
    run,
    clearFeedback,
    message,
    setMessage,
    confirm,
    confirmationError:
      lastCommandWasConfirmation && message?.kind === "error" ? message.text : null,
    setConfirm(open: boolean) {
      if (lastCommandWasConfirmation) setMessage(null);
      setConfirm(open);
    },
    contextRecovery,
    pendingCommand: action.isBusy ? pendingCommand : undefined,
  };
}

export function ContextRegistration({
  scope,
  options,
  onCancel,
}: {
  scope: Scope;
  options: ContextRepositoryOption[];
  /** Shows a Cancel button that closes the form (when the form can be folded away). */
  onCancel?: () => void;
}) {
  const action = useContentCommand(scope, "context-sources");
  const [repository, setRepository] = useState("");
  const repositoryHelpId = useId();
  const accessHref = `${workspaceGovernancePath(scope.workspaceSlug, { factory: scope.factoryId })}#execution-grants`;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const option = options.find(
      (candidate) => contextOptionValue(candidate) === data.get("repository"),
    );
    const parsed = contextSourceCommandSchema.safeParse({
      action: "register",
      repositoryId: option?.repository_id,
      grantId: option?.grant_id,
      grantVersion: option?.grant_version,
      filePath: data.get("path"),
    });
    if (!parsed.success) {
      action.clearFeedback();
      action.setMessage({
        kind: "error",
        text: "Choose an authorized repository and enter a repository-relative Markdown or text path.",
      });
      return;
    }
    void action.run(parsed.data);
  }

  return (
    <form className="min-w-0 space-y-4" onSubmit={submit}>
      <InlineActionMessage message={action.message} />
      {action.contextRecovery?.code === "registration_conflict" &&
        action.contextRecovery.existingSourceId && (
          <Link
            className="ui-button"
            href={workspaceContextPath(scope.workspaceSlug, {
              factory: scope.factoryId,
              source: action.contextRecovery.existingSourceId,
            })}
          >
            Open existing source
          </Link>
        )}
      {(action.contextRecovery?.code === "registration_access_unavailable" ||
        options.some(({ grant }) => !grant)) && (
        <Link className="ui-button" href={accessHref}>
          Review repository grants
        </Link>
      )}
      <fieldset className="min-w-0 space-y-4" aria-busy={action.isBusy} disabled={action.isBusy}>
        <legend className="sr-only">Source details</legend>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="min-w-0 space-y-1.5">
            <SelectField
              aria-describedby={repositoryHelpId}
              emptyOption={{ disabled: true, label: "Choose a repository", value: "" }}
              label="Repository and grant"
              labelClassName="type-label"
              name="repository"
              onValueChange={(value) => {
                if (value === repository) return;
                setRepository(value);
                action.clearFeedback();
              }}
              options={options.map((option) => {
                const { repository_full_name, grant_version, grant } = option;
                const name = grant
                  ? `${grant.principalName} · Grant v${grant_version} · Expires ${grantExpiry.format(new Date(grant.expiresAt))}`
                  : `Grant unavailable · v${grant_version}`;
                return {
                  label: `${repository_full_name} · ${name}${grant?.published ? " · Used by release" : ""}`,
                  value: contextOptionValue(option),
                };
              })}
              required
              value={repository}
              wrap
            />
            <p className="type-annotation text-muted" id={repositoryHelpId}>
              Repositories an execution grant lists as read-only. A pin works only when the release
              runs with the same grant.{" "}
              <Link className="text-accent underline underline-offset-2" href={accessHref}>
                Manage grants in Access
              </Link>
            </p>
          </div>
          <div className="min-w-0 space-y-1.5">
            <label
              className="type-label block text-[13px] font-medium text-foreground"
              htmlFor={`${repositoryHelpId}-path`}
            >
              File path in repository
            </label>
            <input
              aria-describedby={`${repositoryHelpId}-path-help`}
              className="ui-input w-full"
              id={`${repositoryHelpId}-path`}
              name="path"
              onChange={action.clearFeedback}
              placeholder="docs/architecture.md"
              maxLength={512}
              required
            />
            <p className="type-annotation text-muted" id={`${repositoryHelpId}-path-help`}>
              Markdown or plain text on the default branch, up to 128 KiB.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button
            aria-describedby="context-add-effect"
            className="ui-button ui-button-primary"
            type="submit"
          >
            <ActionButtonLabel idle="Add source" pending={action.isBusy} pendingLabel="Adding…" />
          </button>
          {onCancel ? (
            <button className="ui-button" onClick={onCancel} type="button">
              Cancel
            </button>
          ) : null}
          <p className="type-secondary text-muted" id="context-add-effect">
            Opens the source so you can sync its first revision.
          </p>
        </div>
      </fieldset>
    </form>
  );
}

export function ContextSyncAction({
  scope,
  sourceId,
  canSync,
  primary = false,
  placement,
  currentRevisionId,
  pinnedRevisionId,
  selectedIsCurrent = true,
}: {
  scope: Scope;
  sourceId: string;
  canSync: boolean;
  primary?: boolean;
  /** `page` on the source page (step 1), `row` on a list row. */
  placement: "page" | "row";
  currentRevisionId: string | null;
  /** The revision the release pins, when known. */
  pinnedRevisionId?: string;
  /** On the source page: whether step 3 shows the current revision or an older one picked in step 2. */
  selectedIsCurrent?: boolean;
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const action = useContentCommand(scope, "context-sources");
  const recovery = action.contextRecovery?.code;
  const needsRefresh = recovery === "sync_in_progress" || recovery === "sync_result_unavailable";
  // After a sync the page refreshes, so the current revision named here is the one the sync saved.
  const message: FlashMessage | null =
    action.message?.kind === "success" && currentRevisionId !== pinnedRevisionId
      ? {
          kind: "success",
          text:
            placement === "row"
              ? "Source synced. Pin the current revision to use it in new sessions."
              : selectedIsCurrent
                ? "Source synced. Pin the current revision in step 3 to use it in new sessions."
                : "Source synced. Select the current revision in step 2, then pin it in step 3.",
        }
      : action.message;
  return (
    <div
      className={
        placement === "row"
          ? "flex min-w-0 flex-col items-start gap-2 sm:items-end"
          : "flex min-w-0 flex-col items-start gap-2"
      }
    >
      <div className="flex flex-wrap gap-2">
        <button
          className={primary ? "ui-button ui-button-primary" : "ui-button"}
          disabled={!canSync || action.isBusy || needsRefresh || refreshing}
          onClick={() => void action.run({ action: "sync", sourceId })}
          type="button"
        >
          <ActionButtonLabel idle="Sync source" pending={action.isBusy} pendingLabel="Syncing…" />
        </button>
        {(needsRefresh || refreshing) && (
          <button
            className="ui-button"
            disabled={refreshing}
            onClick={() =>
              startRefresh(() => {
                router.refresh();
                action.clearFeedback();
              })
            }
            type="button"
          >
            <ActionButtonLabel
              idle="Refresh source"
              pending={refreshing}
              pendingLabel="Refreshing…"
            />
          </button>
        )}
      </div>
      <InlineActionMessage className="max-w-[65ch]" message={message} />
    </div>
  );
}

export function ContextRemoveAction({
  scope,
  sourceId,
  filePath,
  repository,
  isPinned,
}: {
  scope: Scope;
  sourceId: string;
  filePath: string;
  repository?: string;
  isPinned: boolean;
}) {
  const action = useContentCommand(scope, "context-sources");
  return (
    <DestructiveConfirmationDialog
      actionLabel="Remove source"
      cancelLabel="Keep source"
      description={
        <>
          {repository ? (
            <>
              Repository: <span className="[overflow-wrap:anywhere]">{repository}</span>.{" "}
            </>
          ) : null}
          Wallie removes the saved source text, not the repository file.{" "}
          {isPinned ? "The release’s pin and past run records stay" : "Past run records stay"}, but
          future runs can’t read this source.
        </>
      }
      errorMessage={action.confirmationError}
      onConfirm={() => void action.run({ action: "remove", sourceId })}
      onOpenChange={action.setConfirm}
      open={action.confirm}
      pending={action.isBusy}
      pendingLabel="Removing…"
      title={<span className="[overflow-wrap:anywhere]">Remove {filePath}?</span>}
      trigger={
        <button className="ui-button" disabled={action.isBusy} type="button">
          Remove source
        </button>
      }
    />
  );
}

function expiry(data: FormData) {
  const value = data.get("expiry");
  if (typeof value !== "string" || !value) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) ? date.toISOString() : "invalid";
}

function localExpiryValue(instant: string) {
  const expiry = new Date(instant);
  const local = new Date(expiry.getTime() - expiry.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function ExpiryField({ inputRef }: { inputRef?: Ref<HTMLInputElement> }) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <label className="type-label block" htmlFor={id}>
        Expiry (optional)
      </label>
      <input
        aria-describedby={`${id}-help`}
        ref={inputRef}
        id={id}
        className="ui-input w-full sm:w-auto"
        type="datetime-local"
        name="expiry"
      />
      <p className="type-secondary text-muted" id={`${id}-help`}>
        Uses your local time. Leave blank for no expiry.
      </p>
    </div>
  );
}

export function RetryMemoryProposal() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      className="ui-button"
      disabled={pending}
      onClick={() => startTransition(() => router.refresh())}
      type="button"
    >
      <ActionButtonLabel idle="Try again" pending={pending} pendingLabel="Checking…" />
    </button>
  );
}

export function MemoryProposalForm({
  scope,
  artifactId,
  artifactVersion,
  listQuery,
}: {
  scope: Scope;
  artifactId: string;
  artifactVersion: number;
  listQuery: MemoryListQuery;
}) {
  const action = useContentCommand(scope, "memories", listQuery);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const command = factoryMemoryCommandSchema.safeParse({
      action: "propose",
      artifactId,
      artifactVersion,
      title: data.get("title"),
      expiresAt: expiry(data),
    });
    if (!command.success) {
      action.setMessage({
        kind: "error",
        text: "Enter a title and a valid expiry, or leave expiry blank.",
      });
      return;
    }
    if (
      command.data.action === "propose" &&
      command.data.expiresAt &&
      Date.parse(command.data.expiresAt) <= Date.now()
    ) {
      action.setMessage({ kind: "error", text: "Choose a future expiry, or leave it blank." });
      return;
    }
    void action.run(command.data);
  }
  return (
    <form className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5" onSubmit={submit}>
      <InlineActionMessage message={action.message} />
      <fieldset className="min-w-0 space-y-4" aria-busy={action.isBusy} disabled={action.isBusy}>
        <legend className="sr-only">Memory proposal details</legend>
        <label className="block space-y-1.5">
          <span className="type-label">Memory title</span>
          <input className="ui-input w-full" name="title" required maxLength={120} />
        </label>
        <ExpiryField />
        <p className="type-secondary text-muted" id="memory-import-effect">
          Creates a pending revision. Future runs can’t use it until it’s approved.
        </p>
        <button
          aria-describedby="memory-import-effect"
          className="ui-button ui-button-primary"
          type="submit"
        >
          <ActionButtonLabel
            idle="Import for review"
            pending={action.isBusy}
            pendingLabel="Importing…"
          />
        </button>
      </fieldset>
    </form>
  );
}

export function MemoryRevisionActions({
  scope,
  memory,
  title,
  body,
  expiresAt,
  canReview,
  approvalBlockedReason,
  listQuery,
}: {
  scope: Scope;
  memory: MemoryIdentity;
  title?: string | null;
  body: string | null;
  expiresAt: string | null;
  canReview: boolean;
  approvalBlockedReason?: string;
  listQuery: MemoryListQuery;
}) {
  const action = useContentCommand(scope, "memories", listQuery);
  const pendingDecision =
    action.pendingCommand?.action === "review" ? action.pendingCommand.decision : undefined;
  const expiryInput = useCallback(
    (input: HTMLInputElement | null) => {
      // A datetime-local control uses the browser timezone. Set its initial value after hydration.
      if (input && expiresAt) input.defaultValue = localExpiryValue(expiresAt);
    },
    [expiresAt],
  );
  const expected = {
    memoryId: memory.id,
    expectedCurrentRevisionId: memory.current_revision_id,
    expectedPendingRevisionId: memory.pending_revision_id,
  };
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const expiryValue = data.get("expiry");
    const unchanged =
      expiryValue === null || (expiresAt && expiryValue === localExpiryValue(expiresAt));
    const command = factoryMemoryCommandSchema.safeParse({
      action: "correct",
      ...expected,
      body: data.get("body"),
      expiresAt: unchanged ? (expiresAt ?? undefined) : expiry(data),
    });
    if (!command.success) {
      action.setMessage({
        kind: "error",
        text: "Enter a Markdown note of up to 4,096 bytes. Use a valid expiry or leave it blank.",
      });
      return;
    }
    if (
      command.data.action === "correct" &&
      command.data.expiresAt &&
      Date.parse(command.data.expiresAt) <= Date.now()
    ) {
      action.setMessage({ kind: "error", text: "Choose a future expiry, or leave it blank." });
      return;
    }
    void action.run(command.data);
  }
  return (
    <div className="min-w-0 space-y-4">
      <InlineActionMessage message={action.confirm ? null : action.message} />
      {canReview && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Review revision</h3>
          <p className="type-secondary text-muted" id="memory-review-effect">
            {approvalBlockedReason ?? "Eligible notes may be used in future runs."}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              className="ui-button ui-button-primary min-h-11 sm:min-h-9"
              aria-describedby="memory-review-effect"
              disabled={action.isBusy || Boolean(approvalBlockedReason)}
              onClick={() =>
                void action.run({ action: "review", ...expected, decision: "approve" })
              }
              type="button"
            >
              <ActionButtonLabel
                idle="Approve revision"
                pending={pendingDecision === "approve"}
                pendingLabel="Approving…"
              />
            </button>
            <button
              className="ui-button min-h-11 sm:min-h-9"
              disabled={action.isBusy}
              onClick={() => void action.run({ action: "review", ...expected, decision: "reject" })}
              type="button"
            >
              <ActionButtonLabel
                idle="Reject revision"
                pending={pendingDecision === "reject"}
                pendingLabel="Rejecting…"
              />
            </button>
          </div>
        </div>
      )}
      <details className="border-t border-border pt-2">
        <summary className="type-secondary w-fit cursor-pointer rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-accent">
          Edit note or expiry
        </summary>
        <form className="mt-3" onSubmit={submit}>
          <fieldset
            className="min-w-0 space-y-4"
            aria-busy={action.isBusy}
            disabled={action.isBusy}
          >
            <legend className="sr-only">Edit note or expiry</legend>
            <label className="block space-y-1.5">
              <span className="type-label">Memory note</span>
              <textarea
                className="ui-textarea w-full"
                rows={5}
                name="body"
                defaultValue={body ?? ""}
                maxLength={4096}
                required
              />
            </label>
            <ExpiryField inputRef={expiryInput} />
            <p className="type-secondary text-muted" id="memory-correction-effect">
              {memory.current_revision_id
                ? "Saving withdraws the current approval, even if you only change the expiry. Future runs can use the note only after approval."
                : "The new revision needs approval before future runs can use it."}
            </p>
            <button
              aria-describedby="memory-correction-effect"
              className={canReview ? "ui-button" : "ui-button ui-button-primary"}
              type="submit"
            >
              <ActionButtonLabel
                idle="Save for review"
                pending={action.pendingCommand?.action === "correct"}
                pendingLabel="Saving…"
              />
            </button>
          </fieldset>
        </form>
      </details>
      <div className="flex flex-wrap gap-2">
        <DestructiveConfirmationDialog
          actionLabel="Forget memory"
          cancelLabel="Keep memory"
          description="Wallie deletes the title and saved note text from every revision. Future runs won’t use it. Revision and review records remain."
          errorMessage={action.confirmationError}
          onConfirm={() => void action.run({ action: "forget", ...expected })}
          onOpenChange={action.setConfirm}
          open={action.confirm}
          pending={action.isBusy}
          pendingLabel="Forgetting…"
          title={
            title ? (
              <span className="[overflow-wrap:anywhere]">Forget “{title}”?</span>
            ) : (
              "Forget this memory?"
            )
          }
          trigger={
            <button className="ui-button" disabled={action.isBusy} type="button">
              Forget memory
            </button>
          }
        />
      </div>
    </div>
  );
}
