import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";

import { WalliePreview } from "./preview-client";

/** Non-production fixture for reviewing Wallie's moods. */
export default function WalliePreviewPage() {
  if (isProductionDeploy()) notFound();

  return <WalliePreview />;
}
