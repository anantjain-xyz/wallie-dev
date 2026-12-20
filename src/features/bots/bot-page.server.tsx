import "server-only";

import { notFound, redirect } from "next/navigation";

import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { workspaceBotPath } from "@/lib/routes";

import { BotChat } from "./bot-chat";
import { isBotId, parseBotSummaryRows } from "./bot-management-contracts";
import { readBotThread } from "./bot-thread.server";

/**
 * One of the viewer's bots on the Wallie tab. Without `botId` it is the
 * default bot, provisioned on the first visit through `ensure_my_bot`; with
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

  const [page, list] = await Promise.all([
    readBotThread({
      supabase,
      botId: targetId,
      window: { direction: "latest" },
      workspaceId: workspace.id,
    }),
    supabase.rpc("list_my_bots", { p_workspace_id: workspace.id }),
  ]);
  if (!page) notFound();
  if (botId !== undefined && page.bot.isDefault) redirect(workspaceBotPath(workspace.slug));
  // The switcher is a convenience: without the list the thread still opens.
  const bots = list.error ? null : parseBotSummaryRows(list.data);

  return (
    <div className="mx-auto flex h-[calc(var(--wallie-visual-viewport-height)-var(--shell-scroll-padding,0px)-env(safe-area-inset-bottom))] w-full max-w-3xl flex-col px-4 sm:px-8">
      <BotChat
        key={targetId}
        canManageWorkspace={isWorkspaceOperator(currentMember)}
        initialBots={bots}
        initialNow={new Date().toISOString()}
        initialPage={page}
        workspaceId={workspace.id}
        workspaceSlug={workspace.slug}
      />
    </div>
  );
}
