import { notFound } from "next/navigation";

import { BotChat } from "@/features/bots/bot-chat";
import { readBotThread } from "@/features/bots/bot-thread.server";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";

/**
 * Wallie: the viewer's own bot. The first visit provisions it through
 * `ensure_my_bot`; everything here reads and writes through RLS as the viewer.
 */
export default async function BotPage({ params }: { params: Promise<{ workspaceSlug: string }> }) {
  const { workspaceSlug } = await params;
  const { currentMember, supabase, workspace } =
    await loadAuthenticatedWorkspaceContext(workspaceSlug);
  if (!currentMember.is_active || currentMember.kind !== "human") notFound();

  const { data: bot, error } = await supabase.rpc("ensure_my_bot", {
    p_workspace_id: workspace.id,
  });
  if (error?.code === "42501") notFound();
  if (error || !bot) throw new Error("Could not open Wallie.");
  const page = await readBotThread({ supabase, botId: bot.id, window: { direction: "latest" } });
  if (!page) notFound();

  return (
    <div className="mx-auto flex h-[calc(var(--wallie-visual-viewport-height)-var(--shell-scroll-padding,0px)-env(safe-area-inset-bottom))] w-full max-w-3xl flex-col px-4 sm:px-8">
      <BotChat
        key={bot.id}
        canManageWorkspace={isWorkspaceOperator(currentMember)}
        initialNow={new Date().toISOString()}
        initialPage={page}
        workspaceSlug={workspace.slug}
      />
    </div>
  );
}
