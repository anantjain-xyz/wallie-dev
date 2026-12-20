"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type RefObject } from "react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import { workspaceBotPath } from "@/lib/routes";

import { BotCreatePanel, type BotCreateDraft } from "./bot-create-panel";
import { requestComposerFocus } from "./bot-focus-intent";
import { createBotFromClient } from "./bot-management-client";
import { botNameProblem, type BotManagementErrorCode } from "./bot-management-contracts";
import { botInstructionsProblem } from "./bot-settings-contracts";

const EMPTY: BotCreateDraft = { name: "", instructions: "" };

/**
 * New bot: asks for a name and optional instructions, creates the bot with
 * `POST /api/bots`, then opens its conversation. One request id per draft: a
 * retry after a lost answer returns the bot it created instead of a second
 * one; editing the draft starts a new request.
 */
export function BotCreateDialog({
  activeCount,
  onCreated,
  onOpenChange,
  open,
  restoreFocusRef,
  workspaceId,
  workspaceSlug,
}: {
  activeCount: number;
  /** After the bot exists, before navigating to it (refreshes the bot list). */
  onCreated?: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  /** Where focus returns on close: the Bots menu trigger that opened it. */
  restoreFocusRef?: RefObject<HTMLElement | null>;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const router = useRouter();
  const { announce } = useOptionalLiveRegion();
  const [draft, setDraft] = useState(EMPTY);
  const [attempted, setAttempted] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<BotManagementErrorCode | null>(null);
  const requestId = useRef<string | null>(null);

  function change(next: BotCreateDraft) {
    setDraft(next);
    setError(null);
    requestId.current = null;
  }

  async function submit() {
    setAttempted(true);
    if (pending || botNameProblem(draft.name) || botInstructionsProblem(draft.instructions)) return;
    requestId.current ??= crypto.randomUUID();
    setPending(true);
    setError(null);
    const result = await createBotFromClient({
      workspaceId,
      name: draft.name,
      instructions: draft.instructions,
      requestId: requestId.current,
    });
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    announce(`Created ${result.value.name}. Opening its conversation.`);
    onCreated?.();
    setDraft(EMPTY);
    setAttempted(false);
    requestId.current = null;
    requestComposerFocus(result.value.id);
    onOpenChange(false);
    router.push(workspaceBotPath(workspaceSlug, result.value.id));
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent
        className="sm:w-[min(36rem,calc(100vw_-_2rem))]"
        description="A private assistant with its own name, instructions and conversation. Only you can see it."
        dismissible={!pending}
        onCloseAutoFocus={(event) => {
          if (!restoreFocusRef?.current) return;
          event.preventDefault();
          restoreFocusRef.current.focus();
        }}
        title="New bot"
        variant="sheet"
      >
        <BotCreatePanel
          activeCount={activeCount}
          attempted={attempted}
          draft={draft}
          error={error}
          onCancel={() => onOpenChange(false)}
          onChange={change}
          onSubmit={() => void submit()}
          pending={pending}
        />
      </DialogContent>
    </Dialog>
  );
}
