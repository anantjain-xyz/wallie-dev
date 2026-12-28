import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";

import { SandboxChecksFixture } from "./sandbox-checks-fixture";

/**
 * Where a definition's sandbox checks are shown: the Sandbox connections list and the factory
 * page. `?state=unchecked` leaves the first factory without any check.
 */
export default async function SandboxChecksPreview({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (isProductionDeploy()) notFound();
  const unchecked = (await searchParams).state === "unchecked";
  return (
    <main className="mx-auto max-w-[880px] space-y-8 px-4 py-8 sm:px-8" id="main-content">
      <h1 className="text-lg font-semibold text-foreground">Sandbox checks of a definition</h1>
      <SandboxChecksFixture key={String(unchecked)} unchecked={unchecked} />
    </main>
  );
}
