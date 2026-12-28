import type { ComponentProps } from "react";
import { vi } from "vitest";

/** Where a click on a link went, unless its `onNavigate` prevented it. */
export const navigate = vi.fn();

/** `next/link` without a router; `prefetch` shows as `data-prefetch`. */
export const linkModule = {
  useLinkStatus: () => ({ pending: false }),
  default: ({
    href,
    onNavigate,
    prefetch,
    ...props
  }: ComponentProps<"a"> & {
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
    prefetch?: boolean;
  }) => (
    <a
      data-prefetch={String(prefetch)}
      href={href}
      {...props}
      onClick={(event) => {
        let prevented = false;
        onNavigate?.({ preventDefault: () => (prevented = true) });
        if (!prevented) navigate(href);
        event.preventDefault();
      }}
    />
  ),
};
