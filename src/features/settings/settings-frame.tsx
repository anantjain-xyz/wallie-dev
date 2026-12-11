"use client";

import { useSearchParams } from "next/navigation";
import { useMemo, type ReactNode } from "react";

import { FactoryManagementNavigation } from "@/features/settings/islands/factory-management-navigation";
import { PersonalSettingsNavigation } from "@/features/settings/personal-settings-navigation";
import {
  resolveSettingsCategory,
  SETTINGS_CATEGORY_LINKS,
  type SettingsCategory,
} from "@/features/settings/settings-categories";
import {
  SettingsCategoryNav,
  settingsCategorySubmenu,
} from "@/features/settings/settings-category-nav";
import { SettingsOutlineProvider } from "@/features/settings/settings-outline";

/**
 * The Settings page frame: title row, category rail with its section outline, and the
 * content column. The route renders it from a layout, outside the loading boundary, so
 * the rail keeps its shape while a category's sections load.
 */
export function SettingsFrame({
  canManage,
  category: categoryOverride,
  children,
  role,
  workspaceId,
  workspaceSlug,
}: {
  canManage: boolean;
  /** Defaults to the category in the URL, resolved the same way as the page. */
  category?: SettingsCategory;
  children: ReactNode;
  role: string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const searchParams = useSearchParams();
  const category =
    categoryOverride ??
    resolveSettingsCategory({
      category: searchParams?.getAll("category"),
      codex_connect: searchParams?.get("codex_connect") ?? undefined,
    });
  const title = SETTINGS_CATEGORY_LINKS.find(({ id }) => id === category)?.label;
  const outline = useMemo(
    () => settingsCategorySubmenu(category, canManage),
    [category, canManage],
  );
  return (
    <div className="min-h-full bg-sheet dark:bg-canvas">
      <div className="mx-auto max-w-[1080px] px-4 pt-4 pb-20 sm:px-8 sm:pt-7">
        {/* Below `lg` the category picker shares the title row (grid column 2);
            from `lg` the header spans both columns above the side rail. */}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start lg:grid-cols-[176px_minmax(0,1fr)] lg:gap-x-8">
          <header className="col-start-1 row-start-1 mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 self-stretch border-b border-border pb-2 max-lg:content-center max-lg:items-center sm:mb-6 sm:pb-3 lg:col-span-2">
            <p aria-hidden="true" className="type-page-title lg:hidden">
              Settings
            </p>
            <h1 className="type-page-title max-lg:sr-only">{title}</h1>
            {category !== "personal" ? (
              <p className="type-secondary text-muted max-sm:hidden">Workspace {role}</p>
            ) : null}
          </header>
          <PersonalSettingsNavigation key={workspaceId}>
            <FactoryManagementNavigation>
              <SettingsOutlineProvider category={category} items={outline}>
                <SettingsCategoryNav
                  activeCategory={category}
                  canManage={canManage}
                  workspaceSlug={workspaceSlug}
                />
                <div
                  className="col-span-2 row-start-2 min-w-0 lg:col-span-1 lg:col-start-2"
                  id="settings-sections"
                >
                  {children}
                </div>
              </SettingsOutlineProvider>
            </FactoryManagementNavigation>
          </PersonalSettingsNavigation>
        </div>
      </div>
    </div>
  );
}
