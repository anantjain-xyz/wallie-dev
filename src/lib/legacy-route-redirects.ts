import { workspaceAutomationPreviewPath, workspaceFactoryDefinitionPath } from "./routes";

type PermanentRedirect = { source: string; destination: string; permanent: true };

const WORKSPACE = ":workspaceSlug";
const REST = "/:rest*";

/**
 * Factory pages that used to live under `/settings/`. Bookmarks, old e-mails and
 * provider callbacks may still carry the old URLs, so each one, with any nested
 * segment, permanently redirects to the page's current helper. Next.js copies the
 * request's query string onto the destination; fragments never reach the server
 * and survive the redirect in the browser.
 */
export const legacyRouteRedirects: readonly PermanentRedirect[] = [
  {
    source: `/w/${WORKSPACE}/settings/automations${REST}`,
    destination: `${workspaceAutomationPreviewPath(WORKSPACE)}${REST}`,
    permanent: true,
  },
  {
    source: `/w/${WORKSPACE}/settings/factory-definition${REST}`,
    destination: `${workspaceFactoryDefinitionPath(WORKSPACE)}${REST}`,
    permanent: true,
  },
];
