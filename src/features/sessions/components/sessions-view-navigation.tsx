"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { writeSessionsViewPreference } from "@/components/app-shell/sessions-view-preference";
import {
  useOptionalWorkspaceShortcuts,
  useRegisterShortcuts,
} from "@/components/app-shell/workspace-shortcuts-context";
import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";
import { PAGE_HEADER_TITLE_CLASS } from "@/components/ui/page-shell";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { Tooltip } from "@/components/ui/tooltip";
import { PIPELINE_STATUS_FILTERS } from "@/features/pipeline/types";
import type { SessionDisplayStatus } from "@/features/sessions/display-status";
import { workspaceBasePath, workspaceSessionsPath } from "@/lib/routes";
import { isUnmodifiedPrimaryClick, startInteraction } from "@/lib/telemetry/interaction-rum";
import { cn } from "@/lib/utils";

type SessionsViewProps = {
  factory: string;
  status?: SessionDisplayStatus;
  view: "board" | "list";
  workspaceSlug: string;
};

export function SessionsViewNavigation({
  factory,
  status,
  view,
  workspaceSlug,
}: SessionsViewProps) {
  const router = useRouter();
  const shortcutsEnabled = useOptionalWorkspaceShortcuts()?.enabled ?? true;
  const sharedStatus = PIPELINE_STATUS_FILTERS.find((value) => value === status);
  const boardParams = new URLSearchParams({ factory });
  if (sharedStatus) boardParams.set("status", sharedStatus);
  const views = [
    { key: "board", name: "Board", href: `${workspaceBasePath(workspaceSlug)}?${boardParams}` },
    {
      key: "list",
      name: "List",
      href: workspaceSessionsPath(workspaceSlug, {
        factory,
        scope: "active",
        status: sharedStatus,
      }),
    },
  ] as const;
  const currentIndex = views.findIndex((entry) => entry.key === view);
  const previous = currentIndex > 0 ? views[currentIndex - 1] : undefined;
  const next =
    currentIndex >= 0 && currentIndex < views.length - 1 ? views[currentIndex + 1] : undefined;
  const itemClass =
    "ui-shell-nav-link min-h-11 px-3 sm:min-h-9 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none";

  const navigateToView = (target: (typeof views)[number]) => {
    if (target.key === "list") {
      startInteraction("pipeline_to_sessions", "/w/[workspaceSlug]", "/w/[workspaceSlug]/sessions");
    }
    router.push(target.href);
  };

  const viewShortcuts: RegisteredShortcut[] = [
    {
      ariaKeyShortcuts: "[",
      enabled: Boolean(previous),
      id: "previous-sessions-view",
      keys: ["["],
      label: "Previous view",
      onTrigger: previous ? () => navigateToView(previous) : undefined,
      section: "page",
      sequence: ["["],
    },
    {
      ariaKeyShortcuts: "]",
      enabled: Boolean(next),
      id: "next-sessions-view",
      keys: ["]"],
      label: "Next view",
      onTrigger: next ? () => navigateToView(next) : undefined,
      section: "page",
      sequence: ["]"],
    },
  ];
  useRegisterShortcuts("sessions-view-navigation", viewShortcuts);

  return (
    <nav aria-label="Sessions views" className="flex items-center gap-1">
      {views.map(({ key, name, href }) => {
        if (key === view) {
          return (
            <span
              aria-current="page"
              className={cn(itemClass, "ui-shell-nav-link-active font-semibold")}
              key={key}
            >
              {name}
            </span>
          );
        }

        const relative = views.findIndex((entry) => entry.key === key) < currentIndex ? "[" : "]";
        const link = (
          <Link
            aria-keyshortcuts={shortcutsEnabled ? relative : undefined}
            className={itemClass}
            href={href}
            key={key}
            onClick={(event) => {
              if (isUnmodifiedPrimaryClick(event)) writeSessionsViewPreference(key);
            }}
            onNavigate={
              key === "list"
                ? () =>
                    startInteraction(
                      "pipeline_to_sessions",
                      "/w/[workspaceSlug]",
                      "/w/[workspaceSlug]/sessions",
                    )
                : undefined
            }
          >
            {name}
          </Link>
        );

        return (
          <Tooltip
            content={
              <span className="flex items-center gap-2">
                {name}
                <ShortcutHint alwaysVisible keys={[relative]} tone="on-tooltip" />
              </span>
            }
            disabled={!shortcutsEnabled}
            key={key}
          >
            {link}
          </Tooltip>
        );
      })}
    </nav>
  );
}

export function SessionsViewTitle(props: SessionsViewProps) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <h1 className={PAGE_HEADER_TITLE_CLASS}>Sessions</h1>
      <SessionsViewNavigation {...props} />
    </div>
  );
}
