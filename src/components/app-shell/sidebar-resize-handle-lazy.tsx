"use client";

import dynamic from "next/dynamic";

/**
 * Keeps the rail's resize handle, and its width store, out of every workspace
 * route's first-load JavaScript. The handle does nothing before hydration, and
 * the root layout's first-paint script already applies the saved width, so the
 * server renders nothing here.
 */
export const SidebarResizeHandle = dynamic(
  () => import("./sidebar-resize-handle").then((module) => module.SidebarResizeHandle),
  { ssr: false },
);
