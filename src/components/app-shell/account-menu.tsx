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

/** A dropdown menu at `sm` and up; below `sm` a bottom sheet: identity, then actions, sign-out last. */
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
        presentation="sheet"
        sideOffset={mobileHeader ? ACCOUNT_MENU_MOBILE_SIDE_OFFSET : ACCOUNT_MENU_SIDE_OFFSET}
      >
        <DropdownMenuLabel className="normal-case tracking-normal">
          <span className="block type-secondary font-medium text-muted">Signed in as</span>
          <span className="mt-0.5 block max-w-52 whitespace-normal max-sm:max-w-none text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
            {email ?? "Email unavailable"}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {phoneThemeItem ? <PhoneThemeItem /> : null}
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
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/*
 * Phones only, ahead of sign-out so sign-out stays last in the sheet. At `sm` and up `sm:hidden`
 * takes it out of the layout, and the menu's focus moves skip an item that cannot take focus, so
 * sign-out is still the first action there.
 */
function PhoneThemeItem() {
  const { Icon, label, toggle } = useThemeToggle();

  return (
    <DropdownMenuItem className="sm:hidden" onSelect={toggle}>
      <Icon className="h-3.5 w-3.5" />
      {label}
    </DropdownMenuItem>
  );
}
