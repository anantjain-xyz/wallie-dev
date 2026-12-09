"use client";

import Image from "next/image";
import Link from "next/link";
import type { ComponentProps } from "react";

import { CheckIcon } from "@/components/shared/icons/check-icon";
import { ChevronsUpDownIcon } from "@/components/shared/icons/chevrons-up-down-icon";
import { ControlTooltip } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { workspaceBasePath } from "@/lib/routes";
import { cn } from "@/lib/utils";

export type WorkspaceSwitcherOption = { name: string; slug: string };

function WorkspaceBadge({
  avatarUrl,
  name,
  className,
}: {
  avatarUrl?: string | null;
  className?: string;
  name: string;
}) {
  if (avatarUrl) {
    return (
      <Image
        alt=""
        className={cn(
          "size-5 shrink-0 rounded-content border border-border object-cover",
          className,
        )}
        height={20}
        src={avatarUrl}
        width={20}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-content border border-border bg-control-muted text-xs font-semibold text-foreground",
        className,
      )}
    >
      {name.trim().charAt(0).toUpperCase() || "W"}
    </span>
  );
}

/** A dropdown menu at `sm` and up; below `sm` a bottom sheet of 48px rows. */
export function WorkspaceSwitcher({
  active,
  avatarUrl,
  currentPipelineLink,
  options,
}: {
  active: WorkspaceSwitcherOption;
  avatarUrl: string | null;
  currentPipelineLink: Pick<
    ComponentProps<typeof Link>,
    "href" | "onClick" | "onFocus" | "onPointerEnter"
  >;
  options: readonly WorkspaceSwitcherOption[];
}) {
  const workspaces = [active, ...options.filter(({ slug }) => slug !== active.slug)];
  const nameCounts = new Map<string, number>();
  for (const { name } of workspaces) {
    const key = name.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  return (
    <DropdownMenu>
      <ControlTooltip className="max-w-full" content={`Workspace: ${active.name}`}>
        <DropdownMenuTrigger asChild>
          <button
            aria-label={`Switch workspace: ${active.name}`}
            className="ui-shell-scope-trigger max-w-full font-semibold sm:max-w-52 sm:gap-2"
            type="button"
          >
            <WorkspaceBadge
              avatarUrl={avatarUrl}
              className={avatarUrl ? "hidden sm:block" : "hidden sm:flex"}
              name={active.name}
            />
            <span className="min-w-0 truncate">{active.name}</span>
            <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted" />
          </button>
        </DropdownMenuTrigger>
      </ControlTooltip>
      <DropdownMenuContent
        className="ui-scope-menu min-w-56 max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto"
        label="Switch workspace"
        presentation="sheet"
      >
        {/* Below `sm` the sheet's title row names the list. */}
        <DropdownMenuLabel className="max-sm:hidden px-2.5 pb-1 pt-1.5 text-xs font-medium normal-case tracking-normal text-muted">
          Workspaces
        </DropdownMenuLabel>
        {workspaces.map(({ name, slug }) => {
          const isCurrent = slug === active.slug;
          const ambiguousName = (nameCounts.get(name.trim().toLowerCase()) ?? 0) > 1;
          const detail = [ambiguousName && slug, isCurrent && "Current workspace"]
            .filter(Boolean)
            .join(" · ");
          return (
            <DropdownMenuItem asChild key={slug} textValue={name}>
              <Link
                {...(isCurrent ? currentPipelineLink : { href: workspaceBasePath(slug) })}
                aria-current={isCurrent ? "true" : undefined}
                aria-label={detail ? `${name} ${detail}` : undefined}
                className="whitespace-normal"
                prefetch={false}
              >
                <WorkspaceBadge avatarUrl={isCurrent ? avatarUrl : null} name={name} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className={cn("block", isCurrent ? "font-semibold" : "font-medium")}>
                    {name}
                  </span>
                  {ambiguousName ? <span className="block text-xs text-muted">{slug}</span> : null}
                </span>
                {isCurrent ? (
                  <CheckIcon className="ml-auto size-3.5 shrink-0 text-accent max-sm:size-5" />
                ) : null}
              </Link>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
