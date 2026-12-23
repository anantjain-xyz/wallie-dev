"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ComponentType } from "react";

import { BotNavHeading, withShortcutDescription } from "./bot-nav-heading";
import type { BotNavProps } from "./bot-nav-row";

/**
 * The member's bots in the sidebar. Only this placeholder ships with the
 * shell (its styles are the `ui-bot-*` classes in globals.css): the list, its
 * avatars and New bot load after the page, so routes without bots do not pay
 * for them. Until then the default bot's row, always known, holds the place
 * with the same size, so nothing moves when the list arrives.
 */
export function BotNav(props: BotNavProps) {
  const [List, setList] = useState<ComponentType<BotNavProps>>();
  const current = usePathname() === props.href;
  useEffect(() => {
    // If the list cannot load, the default bot's row stays: it still opens Wallie.
    import("./bot-nav-list").then(
      (module) => setList(() => module.BotNavList),
      () => {},
    );
  }, []);
  if (List) return <List {...props} />;
  return (
    <div aria-label="Bots" className="ui-bot-nav" role="group">
      <div className="ui-bot-nav-head">
        <BotNavHeading icon={props.icon} shortcutKeys={props.shortcutKeys} />
      </div>
      <ul>
        <li>
          <Link
            {...props.linkProps(props.href)}
            aria-current={current ? "page" : undefined}
            aria-description={withShortcutDescription(undefined, props.shortcutKeys)}
            className="ui-shell-nav-link ui-bot-row"
            data-bot-row=""
          >
            <span className="ui-bot-av" />
            <span className="ui-bot-tx">
              <span>Wallie</span>
              <span className="ui-bot-skeleton" />
            </span>
          </Link>
        </li>
      </ul>
    </div>
  );
}
