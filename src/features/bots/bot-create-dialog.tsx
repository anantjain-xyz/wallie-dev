"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type RefObject } from "react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import { botJobProblem } from "@/lib/bots/appearance";

import {
  BOT_CREATE_INITIAL_DRAFT,
  BotCreatePanel,
  botCreateErrorField,
  type BotCreateDraft,
} from "./bot-create-panel";
import { requestComposerFocus } from "./bot-focus-intent";
import { createBotFromClient } from "./bot-management-client";
import {
  botNameProblem,
  workspaceBotDetailPath,
  type BotManagementErrorCode,
} from "./bot-management-contracts";
import { botInstructionsProblem } from "./bot-settings-contracts";

/**
 * New bot: a live preview of the bot beside its name, job, look, colour and optional
 * instructions, starting from a template. Creates the bot with `POST /api/bots`, then opens its
 * conversation. One request id per draft: a retry after a lost answer returns the bot it
 * created instead of a second one; any edit to the draft starts a new request.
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
  /** Where focus returns on close: the control that opened it. */
  restoreFocusRef?: RefObject<HTMLElement | null>;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const router = useRouter();
  const { announce } = useOptionalLiveRegion();
  const [draft, setDraft] = useState<BotCreateDraft>(BOT_CREATE_INITIAL_DRAFT);
  const [attempted, setAttempted] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<BotManagementErrorCode | null>(null);
  const requestId = useRef<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  function change(next: BotCreateDraft) {
    setDraft(next);
    setError(null);
    requestId.current = null;
  }

  async function submit() {
    setAttempted(true);
    if (
      pending ||
      botNameProblem(draft.name) ||
      botJobProblem(draft.job) ||
      botInstructionsProblem(draft.instructions)
    ) {
      if (botNameProblem(draft.name)) nameRef.current?.focus();
      return;
    }
    requestId.current ??= crypto.randomUUID();
    setPending(true);
    setError(null);
    const result = await createBotFromClient({
      workspaceId,
      name: draft.name,
      job: draft.job,
      look: draft.look,
      color: draft.color,
      instructions: draft.instructions,
      requestId: requestId.current,
    });
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      // The refusal shows next to its field; take the member there.
      if (botCreateErrorField(result.error) === "name") {
        requestAnimationFrame(() => nameRef.current?.focus());
      }
      return;
    }
    announce(`Created ${result.value.name}. Opening its conversation.`);
    onCreated?.();
    setDraft(BOT_CREATE_INITIAL_DRAFT);
    setAttempted(false);
    requestId.current = null;
    requestComposerFocus(result.value.id);
    onOpenChange(false);
    router.push(workspaceBotDetailPath(workspaceSlug, result.value.id));
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent
        bodyClassName="sm:m-0 sm:rounded-[inherit] sm:p-0 sm:after:hidden"
        className="sm:w-[min(56rem,calc(100vw_-_2rem))] sm:overflow-hidden sm:p-0"
        dismissible={!pending}
        onCloseAutoFocus={(event) => {
          if (!restoreFocusRef?.current) return;
          event.preventDefault();
          restoreFocusRef.current.focus();
        }}
        onOpenAutoFocus={(event) => {
          if (!nameRef.current) return;
          event.preventDefault();
          nameRef.current.focus();
          nameRef.current.select();
        }}
        title={<span className="sm:sr-only">New bot</span>}
        variant="sheet"
      >
        <BotCreatePanel
          activeCount={activeCount}
          attempted={attempted}
          draft={draft}
          error={error}
          nameRef={nameRef}
          onCancel={() => onOpenChange(false)}
          onChange={change}
          onSubmit={() => void submit()}
          pending={pending}
        />
      </DialogContent>
    </Dialog>
  );
}
