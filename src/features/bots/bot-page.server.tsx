import "server-only";

import { notFound, redirect } from "next/navigation";

import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { workspaceBotPath } from "@/lib/routes";

import { BotChat } from "./bot-chat";
import { isBotId } from "./bot-management-contracts";
import { BOT_PAGE_FRAME } from "./bot-page-frame";
import { readBotThread } from "./bot-thread.server";

/**
 * One of the viewer's bots on the Wallie tab. Without `botId` it is the
 * default bot, read through `ensure_my_bot` (which creates it if missing); with
 * one it is another bot the viewer owns in this workspace, and anything else
 * (a malformed id, someone else's bot, the viewer's bot in another workspace,
 * a bot that never existed) is a 404. The default bot's
 * id redirects to `/wallie`, its one address. Every read goes through RLS as
 * the viewer.
 */
export async function BotPageContent({
  botId,
  workspaceSlug,
}: {
  botId?: string;
  workspaceSlug: string;
}) {
  if (botId !== undefined && !isBotId(botId)) notFound();
  const { currentMember, supabase, workspace } =
    await loadAuthenticatedWorkspaceContext(workspaceSlug);
  if (!currentMember.is_active || currentMember.kind !== "human") notFound();

  let targetId = botId;
  if (targetId === undefined) {
    const { data: bot, error } = await supabase.rpc("ensure_my_bot", {
      p_workspace_id: workspace.id,
    });
    if (error?.code === "42501") notFound();
    if (error || !bot) throw new Error("Could not open Wallie.");
    targetId = bot.id;
  }

  const page = await readBotThread({
    supabase,
    botId: targetId,
    window: { direction: "latest" },
    workspaceId: workspace.id,
  });
  if (!page) notFound();
  if (botId !== undefined && page.bot.isDefault) redirect(workspaceBotPath(workspace.slug));

  return (
    <div className={BOT_PAGE_FRAME}>
      <BotChat
        key={targetId}
        canManageWorkspace={isWorkspaceOperator(currentMember)}
        initialNow={new Date().toISOString()}
        initialPage={page}
        workspaceId={workspace.id}
        workspaceSlug={workspace.slug}
      />
    </div>
  );
}
