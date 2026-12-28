import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";
import { BOT_LIMITS } from "@/features/bots/bot-management-contracts";

import { FixtureCreateDialog } from "../fixture-details";

/**
 * The real New bot dialog, open, against fixture routes. `?cap=1` opens it
 * with the member at the active-bot cap.
 */
export default async function BotCreateFixturePage({
  searchParams,
}: {
  searchParams: Promise<{ cap?: string }>;
}) {
  if (isProductionDeploy()) notFound();

  const params = await searchParams;
  return <FixtureCreateDialog activeCount={params.cap === "1" ? BOT_LIMITS.activePerMember : 3} />;
}
