import { BotPageContent } from "@/features/bots/bot-page.server";

/** Another of the viewer's bots; anyone else's bot, or a bad id, is a 404. */
export default async function OtherBotPage({
  params,
}: {
  params: Promise<{ workspaceSlug: string; botId: string }>;
}) {
  const { workspaceSlug, botId } = await params;
  return <BotPageContent botId={botId} workspaceSlug={workspaceSlug} />;
}
