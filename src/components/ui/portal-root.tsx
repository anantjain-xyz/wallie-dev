"use client";

import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

const OverlayContainerContext = createContext<HTMLElement | null>(null);
const AnnouncementContainerContext = createContext<HTMLElement | null>(null);
const ModalOverlayContainerContext = createContext<HTMLElement | null>(null);

export const OVERLAY_ROOT_ID = "wallie-overlay-root";
export const ANNOUNCEMENT_ROOT_ID = "wallie-announcement-root";
/** How long a pointer rests on a trigger before its tooltip opens. */
export const TOOLTIP_DELAY_MS = 400;

export function useOverlayContainer() {
  return useContext(OverlayContainerContext);
}

export function useModalOverlayContainer() {
  return useContext(ModalOverlayContainerContext);
}

export function ModalOverlayContainerProvider({
  children,
  container,
}: {
  children: ReactNode;
  container: HTMLElement | null;
}) {
  return <ModalOverlayContainerContext value={container}>{children}</ModalOverlayContainerContext>;
}

/**
 * Ancestor of the overlay root: Radix modal dialogs apply `aria-hidden` outside
 * the ancestry of their portaled content. Keeping announcements in this outer
 * container prevents that modal isolation from hiding live status updates.
 */
export function useAnnouncementContainer() {
  return useContext(AnnouncementContainerContext);
}

export function PortalRootProvider({ children }: { children: ReactNode }) {
  const [overlayContainer, setOverlayContainer] = useState<HTMLDivElement | null>(null);
  const [announcementContainer, setAnnouncementContainer] = useState<HTMLDivElement | null>(null);
  const setOverlayRoot = useCallback(
    (node: HTMLDivElement | null) => setOverlayContainer(node),
    [],
  );
  const setAnnouncementRoot = useCallback(
    (node: HTMLDivElement | null) => setAnnouncementContainer(node),
    [],
  );

  return (
    <AnnouncementContainerContext value={announcementContainer}>
      <OverlayContainerContext value={overlayContainer}>
        {/* Tooltip uses this portal, so the trigger must always receive its Radix scope. */}
        <TooltipPrimitive.Provider delayDuration={TOOLTIP_DELAY_MS} skipDelayDuration={300}>
          {children}
        </TooltipPrimitive.Provider>
        <div data-wallie-announcement-root="" id={ANNOUNCEMENT_ROOT_ID} ref={setAnnouncementRoot}>
          <div data-wallie-overlay-root="" id={OVERLAY_ROOT_ID} ref={setOverlayRoot} />
        </div>
      </OverlayContainerContext>
    </AnnouncementContainerContext>
  );
}
