"use client";

import { createContext, type ReactNode, useContext } from "react";

import { useSessionActivityPresentation } from "./session-activity-presentation";

import { SessionWalliePanel } from "@/features/wallie/session-wallie-panel";
import type { WallieSessionData } from "@/features/wallie/types";

/** The review surface owns the archive state and always provides it. */
const SessionActivityArchivedAtContext = createContext<string | null>(null);

export function SessionActivityArchivedAtProvider({
  archivedAt,
  children,
}: {
  archivedAt: string | null;
  children: ReactNode;
}) {
  return (
    <SessionActivityArchivedAtContext.Provider value={archivedAt}>
      {children}
    </SessionActivityArchivedAtContext.Provider>
  );
}

export function SessionActivityPanel({
  initialData,
  initialNow,
  sessionId,
  workspaceId,
  workspaceSlug,
}: {
  initialData: WallieSessionData;
  initialNow?: string;
  sessionId: string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const archivedAt = useContext(SessionActivityArchivedAtContext);
  const presentation = useSessionActivityPresentation();

  return (
    <SessionWalliePanel
      presentation={presentation}
      reviewIdentityUnavailable={presentation?.reviewIdentityUnavailable}
      initialData={initialData}
      initialNow={initialNow}
      session={{
        archivedAt,
        id: sessionId,
        workspaceId,
      }}
      workspaceSlug={workspaceSlug}
    />
  );
}
