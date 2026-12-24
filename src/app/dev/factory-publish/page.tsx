import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";

import { PublishFixture } from "./publish-fixture";

/** The Publish step of Runtime & Releases in each readiness state. */
export default function FactoryPublishPreview() {
  if (isProductionDeploy()) notFound();
  return (
    <main className="mx-auto max-w-[880px] space-y-8 px-4 py-8 sm:px-8" id="main-content">
      <h1 className="text-lg font-semibold text-foreground">Publish a saved draft</h1>
      <PublishFixture />
    </main>
  );
}
