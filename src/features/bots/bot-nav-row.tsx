"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

import { LinkPendingHint } from "@/components/ui/link-pending-hint";
import { ShortcutHint } from "@/components/ui/shortcut-hint";

// Loaded with the list, after the page. The styles are the `ui-bot-*` classes
// in globals.css, shared with the shell's placeholder row in bot-nav.tsx.

export type BotNavLinkProps = Pick<
  ComponentProps<typeof Link>,
  "href" | "onClick" | "onFocus" | "onPointerEnter" | "prefetch"
>;

export type BotNavProps = {
  /**
   * The chord that opens the default bot, shown on the Bots heading and read
   * with the default bot's row once the list loads (the shell's placeholder
   * leaves it out to keep every route's first load the same size). False or
   * omitted while shortcuts are off.
   */
  chord?: readonly string[] | false;
  /** The Wallie tab: the default bot's page. Other bots open under it. */
  href: string;
  /** The Bots heading's icon. */
  icon: ReactNode;
  /** The shell's link behaviour for a row (prefetch, closing the drawer). */
  linkProps: (href: string) => BotNavLinkProps;
};

/** The Bots heading and the rows under it; `action` is New bot. */
export function BotNavFrame({
  action,
  children,
  chord,
  icon,
}: {
  action?: ReactNode;
  children: ReactNode;
  chord?: readonly string[] | false;
  icon: ReactNode;
}) {
  return (
    <div aria-label="Bots" className="ui-bot-nav" role="group">
      <div className="ui-bot-nav-head">
        <span>
          {icon}
          Bots
          {chord && <ShortcutHint keys={chord} />}
        </span>
        {action}
      </div>
      <ul>{children}</ul>
    </div>
  );
}

/**
 * One bot: avatar, name, a one-line preview and, on the right, its unread
 * count or working pulse. Hover and loading never change its size.
 */
export function BotNavRow({
  avatar,
  current,
  end,
  link,
  name,
  preview,
  ...rest
}: Omit<ComponentProps<typeof Link>, "href" | "children"> & {
  avatar?: ReactNode;
  current: boolean;
  end?: ReactNode;
  link: BotNavLinkProps;
  name: ReactNode;
  preview: ReactNode;
}) {
  return (
    <li>
      <Link
        {...link}
        {...rest}
        aria-current={current ? "page" : undefined}
        className="ui-shell-nav-link ui-bot-row"
        data-bot-row=""
      >
        <LinkPendingHint />
        <span className="ui-bot-av">{avatar}</span>
        <span className="ui-bot-tx">
          <span>{name}</span>
          <span>{preview}</span>
        </span>
        {end}
      </Link>
    </li>
  );
}
