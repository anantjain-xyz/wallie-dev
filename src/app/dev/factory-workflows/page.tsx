import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";

import { ForemanProfileFixture } from "./foreman-profile-fixture";
import { ReviewRulesFixture } from "./review-rules-fixture";

export default function FactoryWorkflowsFixturePage() {
  if (isProductionDeploy()) notFound();

  return (
    <main className="mx-auto grid w-full max-w-3xl gap-8 px-4 py-8">
      <header className="grid gap-1">
        <h1 className="type-page-title">Factory workflow fixtures</h1>
        <p className="text-sm text-muted">
          Route and review step fields with fixture execution profiles. No sign-in or database.
        </p>
      </header>
      <ForemanProfileFixture
        title="Foreman profile on a supported model"
        selectedProfileId="00000000-0000-4000-8000-000000000001"
      />
      <ForemanProfileFixture
        title="Foreman profile on an unsupported model"
        selectedProfileId="00000000-0000-4000-8000-000000000003"
      />
      <ReviewRulesFixture />
    </main>
  );
}
