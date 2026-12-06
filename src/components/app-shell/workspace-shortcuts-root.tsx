"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { WorkspaceShortcutsProvider } from "@/components/app-shell/workspace-shortcuts-context";

export function WorkspaceShortcutsRoot({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return <WorkspaceShortcutsProvider pathname={pathname}>{children}</WorkspaceShortcutsProvider>;
}
