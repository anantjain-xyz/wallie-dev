"use client";

import { useRef } from "react";

import { useThemeToggle } from "@/components/app-shell/theme-toggle";
import { LogoutIcon } from "@/components/shared/icons/logout-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { ProfileAvatar } from "@/features/settings/profile-avatar";
import { signOutEverywhereLabel } from "@/lib/auth-copy";

type AccountMenuProps = {
  avatarUrl?: string | null;
  email: string | null;
  mobileHeader?: boolean;
  /** Phones only: the app header drops its theme button below `sm`, so the menu carries it. */
  phoneThemeItem?: boolean;
};

/** Leave a visible gap below the sticky header. */
export const ACCOUNT_MENU_SIDE_OFFSET = 20;
/** Same gap on mobile now that workspace nav shares the single header row. */
export const ACCOUNT_MENU_MOBILE_SIDE_OFFSET = ACCOUNT_MENU_SIDE_OFFSET;

export function AccountMenu({
  avatarUrl = null,
  email,
  mobileHeader = false,
  phoneThemeItem = false,
}: AccountMenuProps) {
  const signOutFormRef = useRef<HTMLFormElement>(null);
  const triggerLabel = email ? `Account: ${email}` : "Account";

  return (
    <DropdownMenu>
      <Tooltip content={triggerLabel}>
        <DropdownMenuTrigger asChild>
          <button type="button" className="ui-icon-button" aria-label={triggerLabel}>
            <ProfileAvatar className="h-5 w-5 type-annotation" name={email ?? ""} url={avatarUrl} />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        className="min-w-56"
        label="Account"
        sideOffset={mobileHeader ? ACCOUNT_MENU_MOBILE_SIDE_OFFSET : ACCOUNT_MENU_SIDE_OFFSET}
      >
        <DropdownMenuLabel className="normal-case tracking-normal">
          <span className="block type-secondary font-medium text-muted">Signed in as</span>
          <span className="mt-0.5 block max-w-52 whitespace-normal text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
            {email ?? "Email unavailable"}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <form action="/auth/signout" method="post" ref={signOutFormRef}>
          <DropdownMenuItem
            asChild
            onSelect={(event) => {
              event.preventDefault();
              signOutFormRef.current?.requestSubmit();
            }}
          >
            <button className="w-full" type="button">
              <LogoutIcon className="h-3.5 w-3.5" />
              {signOutEverywhereLabel}
            </button>
          </DropdownMenuItem>
        </form>
        {phoneThemeItem ? <PhoneThemeItem /> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/*
 * Rendered after sign-out so the menu's first-item focus never lands on an
 * item that `sm:hidden` removes on wider screens.
 */
function PhoneThemeItem() {
  const { Icon, label, toggle } = useThemeToggle();

  return (
    <>
      <DropdownMenuSeparator className="sm:hidden" />
      <DropdownMenuItem className="sm:hidden" onSelect={toggle}>
        <Icon className="h-3.5 w-3.5" />
        {label}
      </DropdownMenuItem>
    </>
  );
}
