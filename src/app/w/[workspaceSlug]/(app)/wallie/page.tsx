import { BotPageContent } from "@/features/bots/bot-page.server";

/** Wallie: the viewer's default bot. */
export default async function BotPage({ params }: { params: Promise<{ workspaceSlug: string }> }) {
  const { workspaceSlug } = await params;
  return <BotPageContent workspaceSlug={workspaceSlug} />;
}
