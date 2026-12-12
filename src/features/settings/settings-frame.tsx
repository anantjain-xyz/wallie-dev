"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { PersonalSettingsNavigation } from "@/features/settings/personal-settings-navigation";
import { SettingsNav, SETTINGS_SECTIONS } from "@/features/settings/settings-nav";
import { SettingsOutlineProvider } from "@/features/settings/settings-outline";
import { workspaceAreaPath } from "@/lib/routes";

/**
 * The Settings page frame: title row, section outline rail, and the content column. The
 * route renders it from a layout, outside the loading boundary, so the rail keeps its shape
 * while the sections load. Settings holds only the viewer's own settings; workspace
 * configuration is in the Workspace area and each factory's under Factory.
 */
export function SettingsFrame({
  canManage,
  children,
  defaultFactoryId,
  isOwner,
  workspaceId,
  workspaceSlug,
}: {
  canManage: boolean;
  children: ReactNode;
  /** Where old per-factory Settings links go when they name no factory. */
  defaultFactoryId?: string;
  /** Workspace owner: old Danger zone links go to deletion instead of Leave workspace. */
  isOwner?: boolean;
  workspaceId: string;
  workspaceSlug: string;
}) {
  return (
    <div className="min-h-full bg-sheet dark:bg-canvas">
      <div className="mx-auto max-w-[1080px] px-4 pt-4 pb-20 sm:px-8 sm:pt-7">
        <div className="grid grid-cols-[minmax(0,1fr)] items-start lg:grid-cols-[176px_minmax(0,1fr)] lg:gap-x-8">
          <header className="col-start-1 row-start-1 mb-3 self-stretch border-b border-border pb-2 sm:mb-6 sm:pb-3 lg:col-span-2">
            <h1 className="type-page-title">Settings</h1>
            <p className="mt-1 max-w-[72ch] type-secondary text-muted">
              Your profile, agent credentials and connected apps. Workspace configuration is under{" "}
              <Link
                className="text-accent underline underline-offset-2"
                href={workspaceAreaPath(workspaceSlug)}
                prefetch={false}
              >
                Workspace
              </Link>
              , and each factory’s under Factory.
            </p>
          </header>
          <PersonalSettingsNavigation key={workspaceId}>
            <SettingsOutlineProvider items={SETTINGS_SECTIONS}>
              <SettingsNav
                canManage={canManage}
                defaultFactoryId={defaultFactoryId}
                isOwner={isOwner}
                workspaceSlug={workspaceSlug}
              />
              <div
                className="row-start-3 min-w-0 lg:col-start-2 lg:row-start-2"
                id="settings-sections"
              >
                {children}
              </div>
            </SettingsOutlineProvider>
          </PersonalSettingsNavigation>
        </div>
      </div>
    </div>
  );
}
