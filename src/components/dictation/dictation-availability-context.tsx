"use client";

import { createContext, useContext, type ReactNode } from "react";

export type DictationAvailability = {
  enabled: boolean;
  workspaceId: string;
};

const defaultAvailability: DictationAvailability = {
  enabled: false,
  workspaceId: "",
};

const DictationAvailabilityContext = createContext<DictationAvailability>(defaultAvailability);

type DictationAvailabilityProviderProps = DictationAvailability & {
  children: ReactNode;
};

/**
 * Propagates whether server-side dictation is configured plus the active
 * workspace id, so composer controls avoid an extra client fetch. Defaults to
 * disabled, which keeps isolated renders and tests free of boilerplate.
 */
export function DictationAvailabilityProvider({
  children,
  enabled,
  workspaceId,
}: DictationAvailabilityProviderProps) {
  return (
    <DictationAvailabilityContext.Provider value={{ enabled, workspaceId }}>
      {children}
    </DictationAvailabilityContext.Provider>
  );
}

export function useDictationAvailability() {
  return useContext(DictationAvailabilityContext);
}
