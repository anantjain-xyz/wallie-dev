"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { z } from "zod";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { GlassFill } from "@/components/ui/glass";
import {
  factoryEditorPost,
  fetchFactoryEditor,
  isFactoryWriteRejection,
} from "@/features/factory-definition/editor-requests";

const deleteReceipt = z.object({
  ok: z.literal(true),
  action: z.literal("delete"),
  receipt: z.object({ workflowId: z.string().uuid(), discarded: z.boolean() }),
});

export function DeleteWorkflowDraftButton({
  className = "ui-button",
  displayName,
  doneHref,
  endpoint,
}: {
  /** The trigger's classes; a directory row passes a quiet style. */
  className?: string;
  displayName: string;
  doneHref?: string;
  endpoint: string;
}) {
  const router = useRouter();
  const requestId = useRef<string | null>(null);
  const pendingRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    if (pendingRef.current) return;
    requestId.current ??= crypto.randomUUID();
    pendingRef.current = true;
    setPending(true);
    setError("");
    try {
      await fetchFactoryEditor(
        endpoint,
        deleteReceipt,
        factoryEditorPost({ action: "delete", requestId: requestId.current }),
      );
    } catch (failure) {
      if (
        isFactoryWriteRejection(failure) &&
        failure.status === 404 &&
        failure.message === "Workflow is unavailable."
      ) {
        // This message comes from the discard RPC after the workflow is already
        // gone. Factory and workspace access failures also use 404 and stay here.
      } else {
        setError(
          isFactoryWriteRejection(failure)
            ? failure.status === 403
              ? "You need permission to manage this factory to delete this workflow."
              : failure.status === 409
                ? failure.message
                : "Couldn’t delete this workflow. Try again."
            : "Couldn’t confirm the delete. Try again before creating another workflow.",
        );
        pendingRef.current = false;
        setPending(false);
        return;
      }
    }
    if (doneHref) router.push(doneHref);
    else router.refresh();
    pendingRef.current = false;
    setPending(false);
    setOpen(false);
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (pendingRef.current) return;
        if (next) setError("");
        setOpen(next);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button aria-label={`Delete draft: ${displayName}`} className={className} type="button">
          Delete draft
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent
        description={
          <>
            <strong className="wrap-anywhere">{displayName}</strong> will leave this factory. It has
            not been published, so it cannot start sessions.
          </>
        }
        dismissible={!pending}
        title="Delete this draft?"
      >
        {error ? (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel className="ui-button" disabled={pending}>
            <GlassFill />
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            className="ui-button-primary"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              void remove();
            }}
          >
            <GlassFill />
            {pending ? "Deleting…" : "Delete draft"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
