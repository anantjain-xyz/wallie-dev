"use client";

import type { ReactNode } from "react";

import { LiveRegionProvider } from "@/components/ui/live-region";
import { PortalRootProvider } from "@/components/ui/portal-root";
import { RouteProgressProvider } from "@/components/ui/route-progress";
import { ToastProvider } from "@/components/ui/toast";
import { ViewportCoordinator } from "@/components/ui/viewport-coordinator";

export function OverlayProvider({ children }: { children: ReactNode }) {
  return (
    <PortalRootProvider>
      <ViewportCoordinator />
      <LiveRegionProvider>
        <ToastProvider>
          <RouteProgressProvider>{children}</RouteProgressProvider>
        </ToastProvider>
      </LiveRegionProvider>
    </PortalRootProvider>
  );
}
