"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { useToast } from "@/components/ui/toast";
import {
  factoryEditorPost,
  fetchFactoryEditor,
  isFactoryWriteRejection,
} from "@/features/factory-definition/editor-requests";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  createFactoryAgentSchema,
  saveFactoryAgentPromptSchema,
} from "@/lib/factory-agents/contracts";

import { useDirectoryDraftStatus } from "./agent-directory-draft";
import { agentPromptPath } from "./agent-navigation";

const revisionSchema = z.object({
  id: z.string().uuid(),
  agent_id: z.string().uuid(),
  revision_number: z.number().int().positive(),
});
const responseSchema = z.object({ revision: revisionSchema });
const latestSchema = z.object({
  revisions: z.array(revisionSchema.extend({ prompt_md: z.string() })),
});
const agentsSchema = z.object({
  agents: z.array(z.object({ id: z.string().uuid(), slug: z.string(), name: z.string() })),
});
type PromptForm =
  | { kind: "create" }
  | { kind: "revise"; agentId: string; prompt: string; revision: number };
type PromptCommand =
  | z.output<typeof createFactoryAgentSchema>
  | z.output<typeof saveFactoryAgentPromptSchema>;

function suggestAgentIdentifier(name: string) {
  if (!name.trim()) return "";
  return (
    name
      .normalize("NFKD")
      .replace(/\p{Mark}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-/, "")
      .slice(0, 60)
      .replace(/-$/, "") || "agent"
  );
}

export function AgentPromptForm({
  workspaceId,
  workspaceSlug,
  factoryId,
  form,
  listQuery,
}: {
  workspaceId: string;
  workspaceSlug: string;
  factoryId: string;
  form: PromptForm;
  listQuery?: { q?: string; after?: string };
}) {
  const router = useRouter();
  const { pushToast } = useToast();
  const identifierId = useId();
  const baseHelpId = useId();
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [name, setName] = useState("");
  const [editedIdentifier, setEditedIdentifier] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ prompt: string; basedOn: number } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState<PromptCommand | null>(null);
  const [checked, setChecked] = useState(false);
  const [canGenerateSuffix, setCanGenerateSuffix] = useState(true);
  const [loadedLatest, setLoadedLatest] = useState<{ prompt: string; revision: number } | null>(
    null,
  );
  const agents = `/api/workspaces/${workspaceId}/factories/${factoryId}/agents`;
  const create = form.kind === "create";
  const endpoint = create ? agents : `${agents}/${form.agentId}/prompt-revisions`;
  const latest = create
    ? null
    : loadedLatest && loadedLatest.revision > form.revision
      ? loadedLatest
      : form;
  const basedOn = draft?.basedOn ?? latest?.revision ?? 0;
  const prompt = draft?.prompt ?? latest?.prompt ?? "";
  const slug = editedIdentifier ?? suggestAgentIdentifier(name);
  const needsReview = Boolean(latest && latest.revision > basedOn);
  const dirty = Boolean(draft || name || editedIdentifier !== null);

  useEffect(() => {
    if (!dirty) return;
    function warnOnUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "Unsaved agent draft";
    }
    function guardLink(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        !(event.target instanceof Element)
      )
        return;
      const link = event.target.closest("a[href]");
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.hasAttribute("data-guarded-factory-link") ||
        link.hasAttribute("download") ||
        (link.target && link.target !== "_self")
      )
        return;
      const destination = new URL(link.href);
      if (destination.origin !== window.location.origin) return;
      if (
        destination.pathname === window.location.pathname &&
        (destination.searchParams.get("factory") ?? factoryId) === factoryId &&
        (!create || destination.searchParams.get("new") === "1")
      )
        return;
      if (
        window.confirm(
          create ? "Leave without creating this agent?" : "Leave without saving this prompt?",
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener("beforeunload", warnOnUnload);
    document.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", warnOnUnload);
      document.removeEventListener("click", guardLink, true);
    };
  }, [create, dirty, factoryId]);

  const review = useApiAction<unknown>({
    async call() {
      try {
        return Response.json(await fetchFactoryEditor(`${endpoint}?limit=1`, latestSchema));
      } catch {
        throw new Error("Couldn’t load the latest revision. Your edits are still here. Try again.");
      }
    },
    errorText: "Could not load the latest revision. Your draft is still here; try again.",
    setFlashMessage: setMessage,
    onSuccess(payload) {
      const result = latestSchema.safeParse(payload);
      const latestRow = result.data?.revisions[0];
      if (
        form.kind !== "revise" ||
        latestRow?.agent_id !== form.agentId ||
        latestRow.revision_number <= basedOn
      )
        throw new Error("No newer revision is available. Your edits are still here.");
      setLoadedLatest({ prompt: latestRow.prompt_md, revision: latestRow.revision_number });
      setMessage(null);
    },
  });

  function showRevision(revision: z.output<typeof revisionSchema>, title: string) {
    setUnconfirmed(null);
    setDraft(null);
    setName("");
    setEditedIdentifier(null);
    pushToast({ title, tone: "success" });
    router.push(
      agentPromptPath(workspaceSlug, revision.agent_id, {
        factory: factoryId,
        ...listQuery,
        revision: revision.id,
      }),
    );
  }

  const action = useApiAction<z.output<typeof responseSchema>, [PromptCommand]>({
    async call(input) {
      let command = input;
      const post = () => fetchFactoryEditor(endpoint, responseSchema, factoryEditorPost(command));
      try {
        const result = await post().catch((failure: unknown) => {
          if (
            !("slug" in command) ||
            editedIdentifier !== null ||
            !canGenerateSuffix ||
            !isFactoryWriteRejection(failure) ||
            failure.code !== "identifier_in_use"
          )
            throw failure;
          command = {
            ...command,
            slug: `${command.slug.slice(0, 51).replace(/-$/, "")}-${crypto.randomUUID().slice(0, 8)}`,
          };
          return post();
        });
        const revision = result.revision;
        if (
          "expectedRevisionNumber" in command
            ? form.kind !== "revise" ||
              form.agentId !== revision.agent_id ||
              revision.revision_number !== command.expectedRevisionNumber + 1
            : revision.revision_number !== 1
        )
          throw new Error("Unexpected prompt receipt.");
        return Response.json(result);
      } catch (failure) {
        if (!isFactoryWriteRejection(failure)) {
          setUnconfirmed(command);
          setChecked(false);
          if ("slug" in command) {
            setCanGenerateSuffix(false);
            if ("slug" in input && input.slug !== command.slug) setEditedIdentifier(command.slug);
          }
          throw new Error(
            "Couldn’t confirm the saved prompt revision. Check the agent before retrying.",
          );
        }
        if (failure.code === "stale_revision" && "expectedRevisionNumber" in command) {
          setDraft({ prompt: command.promptMd, basedOn: command.expectedRevisionNumber });
          setConflict(true);
          throw new Error(
            "A newer prompt revision was saved. Your edits are still here. Load the latest revision to compare.",
          );
        }
        if (failure.code === "identifier_in_use")
          throw new Error(
            "This identifier is already in use in this factory. Choose a different identifier.",
          );
        if (failure.status === 403)
          throw new Error("You need permission to manage this factory to save an agent prompt.");
        throw new Error(
          create
            ? "Couldn’t create the agent. Check its name, identifier, and prompt."
            : "Couldn’t save the prompt. Check the agent before trying again.",
        );
      }
    },
    errorText: create ? "Could not create the agent." : "Could not save the prompt revision.",
    setFlashMessage: setMessage,
    onSuccess({ revision }) {
      showRevision(
        revision,
        create
          ? `Agent created. Prompt revision ${revision.revision_number} saved.`
          : `Prompt revision ${revision.revision_number} saved. The published prompt hasn’t changed.`,
      );
    },
  });

  const check = useApiAction<{ revision: z.output<typeof revisionSchema> | null }, [PromptCommand]>(
    {
      async call(command) {
        try {
          let targetId = form.kind === "revise" ? form.agentId : null;
          if ("slug" in command) {
            const query = new URLSearchParams({ slug: command.slug, limit: "1" });
            const { agents: candidates } = await fetchFactoryEditor(
              `${agents}?${query}`,
              agentsSchema,
            );
            targetId =
              candidates.find(({ slug, name }) => slug === command.slug && name === command.name)
                ?.id ?? null;
          }
          if (!targetId) return Response.json({ revision: null });
          const revisionNumber =
            "expectedRevisionNumber" in command ? command.expectedRevisionNumber + 1 : 1;
          const { revisions } = await fetchFactoryEditor(
            `${agents}/${targetId}/prompt-revisions?beforeRevisionNumber=${revisionNumber + 1}&limit=1`,
            latestSchema,
          );
          return Response.json({
            revision:
              revisions.find(
                (row) =>
                  row.agent_id === targetId &&
                  row.revision_number === revisionNumber &&
                  row.prompt_md === command.promptMd,
              ) ?? null,
          });
        } catch {
          throw new Error("Couldn’t check the saved prompt. Your edits are still here. Try again.");
        }
      },
      errorText: "Couldn’t check the saved prompt.",
      setFlashMessage: setMessage,
      onSuccess({ revision }) {
        if (revision)
          showRevision(
            revision,
            `Prompt revision ${revision.revision_number} matches what you submitted.`,
          );
        else {
          setChecked(true);
          setMessage({
            kind: "info",
            text: "No matching prompt revision is visible yet. Your edits are still here.",
          });
        }
      },
    },
  );
  const busy = action.isBusy || review.isBusy || check.isBusy;
  useDirectoryDraftStatus(dirty, busy);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (conflict || needsReview || unconfirmed) return;
    const result =
      form.kind === "create"
        ? createFactoryAgentSchema.safeParse({ name, slug, promptMd: prompt })
        : saveFactoryAgentPromptSchema.safeParse({
            expectedRevisionNumber: basedOn,
            promptMd: prompt,
          });
    if (!result.success) {
      const problem = result.error.issues[0];
      const text =
        problem.path[0] === "name"
          ? "Provide an agent name."
          : problem.path[0] === "slug"
            ? "Use a lowercase identifier with letters, numbers, and hyphens."
            : problem.message;
      setMessage({ kind: "error", text });
      return;
    }
    setMessage(null);
    void action.run(result.data);
  }

  return (
    <form className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5" onSubmit={submit}>
      <InlineActionMessage message={message} />
      {unconfirmed ? (
        <div className="flex flex-wrap gap-2">
          <button
            className="ui-button"
            type="button"
            disabled={busy}
            onClick={() => void check.run(unconfirmed)}
          >
            <ActionButtonLabel
              idle="Check saved prompt"
              pending={check.isBusy}
              pendingLabel="Checking prompt…"
            />
          </button>
          {checked ? (
            <button
              className="ui-button"
              type="button"
              disabled={busy}
              onClick={() => setUnconfirmed(null)}
            >
              Back to edits
            </button>
          ) : null}
        </div>
      ) : null}
      <fieldset aria-busy={busy} className="min-w-0 space-y-4" disabled={busy || !!unconfirmed}>
        <legend className="sr-only">{create ? "Agent details" : "Prompt details"}</legend>
        {!create && (
          <p className="type-secondary text-muted" id={baseHelpId}>
            <span className="font-semibold text-foreground">Based on revision {basedOn}.</span>{" "}
            Saving won’t put this prompt into use. A workspace owner or admin can select it in
            Pipeline and publish the factory definition.
          </p>
        )}
        {(conflict || needsReview) && (
          <div className="space-y-3 border-b border-border pb-4">
            {needsReview && latest ? (
              <>
                <p className="font-semibold text-foreground">
                  Latest saved prompt · Revision {latest.revision}
                </p>
                {latest.prompt ? (
                  <pre
                    className="max-h-56 overflow-auto whitespace-pre-wrap text-sm [overflow-wrap:anywhere]"
                    tabIndex={0}
                  >
                    {latest.prompt}
                  </pre>
                ) : (
                  <p className="type-secondary text-muted">Empty prompt.</p>
                )}
                <p className="type-secondary text-muted">
                  Compare it with your draft below. Your text won’t change when you update the base.
                </p>
                <button
                  className="ui-button"
                  onClick={() => {
                    setDraft({ prompt, basedOn: latest.revision });
                    setConflict(false);
                    setMessage({
                      kind: "success",
                      text: "Your edits are still here. Review and save them as a new prompt revision.",
                    });
                  }}
                  type="button"
                >
                  Keep my edits and use revision {latest.revision} as the base
                </button>
              </>
            ) : (
              <button className="ui-button" onClick={() => void review.run()} type="button">
                <ActionButtonLabel
                  idle="Load latest revision"
                  pending={review.isBusy}
                  pendingLabel="Loading latest revision…"
                />
              </button>
            )}
          </div>
        )}
        {create && (
          <label className="block min-w-0 space-y-1.5">
            <span className="type-label text-foreground">Agent name</span>
            <input
              autoComplete="off"
              className="ui-input"
              name="name"
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
              required
              value={name}
            />
          </label>
        )}
        <label className="block min-w-0 space-y-1.5">
          <span className="type-label text-foreground">Implementation prompt</span>
          <textarea
            aria-describedby={create ? undefined : baseHelpId}
            className="ui-textarea font-sans leading-relaxed"
            name="prompt"
            onChange={(event) => {
              const text = event.target.value;
              setDraft(
                text === (latest?.prompt ?? "") && !conflict && !needsReview
                  ? null
                  : { prompt: text, basedOn },
              );
            }}
            rows={6}
            value={prompt}
          />
        </label>
        {create && (
          <details className="space-y-2">
            <summary className="type-label cursor-pointer">Advanced</summary>
            <div className="min-w-0 max-w-sm space-y-1.5">
              <label className="block type-label text-foreground" htmlFor={identifierId}>
                Identifier
              </label>
              <input
                aria-describedby={`${identifierId}-help`}
                autoComplete="off"
                className="ui-input"
                id={identifierId}
                name="slug"
                maxLength={60}
                onChange={(event) => setEditedIdentifier(event.target.value || null)}
                onInvalid={(event) =>
                  event.currentTarget.closest("details")?.setAttribute("open", "")
                }
                pattern="[a-z0-9]+(-[a-z0-9]+)*"
                required
                spellCheck={false}
                value={slug}
              />
              <p className="type-annotation text-muted" id={`${identifierId}-help`}>
                Generated from the agent’s name. You can change it before creating the agent.
              </p>
            </div>
          </details>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
          {create ? (
            <p className="type-secondary max-w-[54ch] text-muted">
              Creates an agent and saves its first prompt. It won’t change which prompt runs.
            </p>
          ) : null}
          <button
            className="ui-button ui-button-primary"
            disabled={conflict || needsReview}
            type="submit"
          >
            <ActionButtonLabel
              idle={create ? "Create agent" : "Save prompt revision"}
              pending={action.isBusy}
              pendingLabel={create ? "Creating…" : "Saving…"}
            />
          </button>
        </div>
      </fieldset>
    </form>
  );
}
