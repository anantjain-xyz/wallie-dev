"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import { z } from "zod";

import { Button, ButtonLink } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { GlassFill } from "@/components/ui/glass";
import {
  factoryEditorPost,
  fetchFactoryEditor,
  isFactoryWriteRejection,
} from "@/features/factory-definition/editor-requests";
import {
  createWorkflowAuthoringSchema,
  workflowAuthoringSnapshotSchema,
} from "@/lib/factory-workflows/authoring-contracts";
import { workflowTemplates } from "@/lib/factory-workflows/workflow-templates";
import { workspaceWorkflowDetailPath } from "@/lib/routes";

import {
  workflowStartingPoints,
  workflowTemplateBlocker,
  type WorkflowTemplatePrerequisites,
} from "./workflow-directory-state";

const receipt = z.object({ workflow: createWorkflowAuthoringSchema });

export function CreateWorkflowDialog({
  endpoint,
  factoryId,
  factoryName,
  workspaceSlug,
  prerequisites,
  primary = false,
  setupHref,
}: {
  endpoint: string;
  /** Primary only while the factory has a runtime release and no custom workflows. */
  primary?: boolean;
  factoryId: string;
  factoryName: string;
  workspaceSlug: string;
  prerequisites: WorkflowTemplatePrerequisites;
  setupHref?: string;
}) {
  const router = useRouter();
  const helpId = useId();
  const nameId = `${helpId}-name`;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [invalidName, setInvalidName] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [createdHref, setCreatedHref] = useState<string | null>(null);
  const attempt = useRef<z.input<typeof createWorkflowAuthoringSchema> | null>(null);
  const template = workflowTemplates.find(({ id }) => id === templateId);
  const prerequisite = workflowTemplateBlocker(prerequisites, template?.id);

  function openWorkflow(workflowId: string) {
    const href = workspaceWorkflowDetailPath(workspaceSlug, workflowId, { factory: factoryId });
    setCreatedHref(href);
    setName("");
    setTemplateId("");
    setUnconfirmed(false);
    attempt.current = null;
    router.push(href);
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || unconfirmed) return;
    const displayName = name.trim();
    if (!displayName) {
      setInvalidName(true);
      event.currentTarget.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
      return;
    }
    const command =
      attempt.current?.displayName === displayName && attempt.current.template?.id === template?.id
        ? attempt.current
        : {
            displayName,
            workflowId: crypto.randomUUID(),
            ...(template ? { template: { id: template.id, version: template.version } } : {}),
          };
    attempt.current = command;
    setPending(true);
    setError("");
    try {
      const { workflow } = await fetchFactoryEditor(endpoint, receipt, factoryEditorPost(command));
      if (workflow.workflowId !== command.workflowId)
        throw new Error("Unexpected workflow receipt.");
      openWorkflow(workflow.workflowId);
    } catch (failure) {
      if (isFactoryWriteRejection(failure)) {
        setError(
          failure.status === 403
            ? "You need permission to manage this factory to create a workflow."
            : "Couldn’t create the workflow. Check the name and factory before trying again.",
        );
      } else {
        setUnconfirmed(true);
        setError("Couldn’t confirm the new workflow. Check its status before trying again.");
      }
    } finally {
      setPending(false);
    }
  }

  async function checkStatus() {
    const command = attempt.current;
    if (!command || pending) return;
    setPending(true);
    try {
      const snapshot = await fetchFactoryEditor(
        `${endpoint}/${command.workflowId}`,
        workflowAuthoringSnapshotSchema,
      );
      if (
        snapshot.workflowId !== command.workflowId ||
        snapshot.displayName !== command.displayName ||
        snapshot.template?.id !== command.template?.id ||
        snapshot.template?.version !== command.template?.version
      )
        throw new Error("Unexpected workflow state.");
      openWorkflow(snapshot.workflowId);
    } catch (failure) {
      if (isFactoryWriteRejection(failure) && failure.status === 404) {
        setUnconfirmed(false);
        setError(
          "The exact workflow isn’t available. If you still have access, you can try creating it again.",
        );
      } else {
        setError("Couldn’t check the workflow. Your changes are still here.");
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        if (next) setCreatedHref(null);
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button className={primary ? "ui-button ui-button-primary" : "ui-button"} type="button">
          New workflow
        </Button>
      </DialogTrigger>
      <DialogContent
        description={
          <>
            Factory: <strong className="wrap-anywhere">{factoryName}</strong>
          </>
        }
        dismissible={!pending}
        title={createdHref ? "Workflow created" : "New workflow"}
      >
        {createdHref ? (
          <div className="space-y-4">
            <p className="type-secondary text-muted" role="status">
              This workflow isn’t published.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <DialogClose className="ui-button">
                <GlassFill />
                Close
              </DialogClose>
              <ButtonLink className="ui-button ui-button-primary" href={createdHref}>
                Open editor
              </ButtonLink>
            </div>
          </div>
        ) : (
          <form onSubmit={create} className="grid gap-4">
            <div className="space-y-1.5">
              <label className="block type-label" htmlFor={nameId}>
                Workflow name
              </label>
              <input
                aria-describedby={invalidName ? `${nameId}-error` : undefined}
                aria-invalid={invalidName || undefined}
                autoComplete="off"
                className="ui-input"
                id={nameId}
                name="name"
                value={name}
                onChange={(event) => {
                  setName(event.currentTarget.value);
                  setInvalidName(false);
                }}
                maxLength={120}
                required
                disabled={pending || unconfirmed}
              />
              {invalidName ? (
                <p className="type-secondary text-danger" id={`${nameId}-error`} role="alert">
                  Enter a workflow name.
                </p>
              ) : null}
            </div>
            <fieldset aria-describedby={helpId} className="min-w-0 space-y-1.5">
              <legend className="type-label mb-1.5">Start from</legend>
              <div className="ui-input divide-y divide-border overflow-clip p-0">
                {workflowStartingPoints(prerequisites).map(({ id, label, summary }) => (
                  <label
                    key={id || "blank"}
                    className="flex min-h-11 cursor-pointer items-start gap-3 px-3 py-2.5 has-[:checked]:bg-accent-soft has-[:disabled]:cursor-not-allowed"
                  >
                    <input
                      checked={templateId === id}
                      className="mt-1 size-4 shrink-0 accent-accent"
                      disabled={pending || unconfirmed}
                      name="template"
                      onChange={() => setTemplateId(id)}
                      type="radio"
                      value={id}
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block text-[13px] font-medium text-foreground">{label}</span>
                      <span className="type-secondary block text-muted">{summary}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div id={helpId} className="type-secondary space-y-1 text-muted" aria-live="polite">
              {prerequisite ? (
                <>
                  <p className="text-warning">{prerequisite}</p>
                  {prerequisites.state !== "no-definition" && (
                    <p>You can create the workflow now and configure the template later.</p>
                  )}
                  <p>
                    {setupHref ? (
                      <Link className="underline underline-offset-4" href={setupHref}>
                        Open Runtime &amp; Releases
                      </Link>
                    ) : prerequisites.state === "no-definition" ? (
                      "Ask a workspace owner or admin to publish a factory definition in Runtime & Releases."
                    ) : (
                      "Ask a workspace owner or admin to update this factory’s definition."
                    )}
                  </p>
                </>
              ) : template?.id === "product-delivery" ? (
                <p>
                  Edit and save immediately. The editor shows what to configure before publishing.
                </p>
              ) : template ? (
                <p>Choose compatible roles and save a draft in the editor before publishing.</p>
              ) : null}
            </div>
            {error ? (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <DialogClose asChild>
                <Button className="ui-button" disabled={pending} type="button">
                  Close
                </Button>
              </DialogClose>
              {unconfirmed ? (
                <Button
                  type="button"
                  className="ui-button ui-button-primary"
                  disabled={pending}
                  onClick={() => void checkStatus()}
                >
                  {pending ? "Checking status…" : "Check workflow status"}
                </Button>
              ) : (
                <Button type="submit" className="ui-button ui-button-primary" disabled={pending}>
                  {pending ? "Creating…" : "Create workflow"}
                </Button>
              )}
            </div>
            <p className="sr-only" role="status">
              {pending ? (unconfirmed ? "Checking status…" : "Creating workflow…") : ""}
            </p>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
