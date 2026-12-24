"use client";

import { createContext } from "react";

import type { SessionSidebarSubscription } from "./session-sidebar-subscription";

/**
 * A subscription to use instead of the list's own (fixtures and tests). Not
 * imported by the shell: the list creates its subscription after the page.
 */
export const SessionSidebarContext = createContext<SessionSidebarSubscription | null>(null);
