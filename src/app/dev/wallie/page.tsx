import { WalliePreview } from "./preview-client";

/** Non-production fixture for reviewing Wallie's moods. The dev layout 404s in production. */
export default function WalliePreviewPage() {
  return <WalliePreview />;
}
