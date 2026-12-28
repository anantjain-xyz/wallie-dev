import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";

import { NewSessionFixture } from "./new-session-fixture";

/** The New session dialog. `?plan=renamed` shows a pipeline whose plan stage has another slug. */
export default async function NewSessionPreview({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string | string[] }>;
}) {
  if (isProductionDeploy()) notFound();
  const { plan } = await searchParams;
  return (
    <main id="main-content">
      <h1 className="sr-only">New session</h1>
      <NewSessionFixture renamedPlan={plan === "renamed"} />
    </main>
  );
}
