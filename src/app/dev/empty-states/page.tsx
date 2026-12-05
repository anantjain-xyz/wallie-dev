import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";

import { EmptyStatesPreview } from "./preview-client";

/** Non-production fixture for repeatable visual review of empty states. */
export default function EmptyStatesPreviewPage() {
  if (isProductionDeploy()) notFound();

  return <EmptyStatesPreview />;
}
