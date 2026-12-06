"use client";

import dynamic from "next/dynamic";

/**
 * Connector resources are only shown in the Integrations category. Loading them
 * through this client boundary keeps the inventory parser (and the schema library
 * behind it) out of the settings page's first-load JavaScript. The server still
 * renders the component, so a full page load shows the same markup.
 */
export const ConnectorResources = dynamic(
  () => import("./resources").then((module) => module.ConnectorResources),
  {
    loading: () => (
      <p className="text-sm text-muted" role="status">
        Loading connector resources…
      </p>
    ),
  },
);
