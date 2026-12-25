import type { ComponentProps } from "react";

/* Next's client modules for a page rendered without its router; the address bar is the state. */

const router = {
  back() {},
  prefetch() {},
  push: (path: string) => window.history.pushState(null, "", path),
  refresh() {},
  replace: (path: string) => window.history.replaceState(null, "", path),
};

/** `next/navigation` */
export const navigationModule = {
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (path: string) => {
    throw new Error(`redirect to ${path}`);
  },
  useParams: () => ({ workspaceSlug: /^\/w\/([^/]+)/u.exec(window.location.pathname)?.[1] }),
  usePathname: () => window.location.pathname,
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(window.location.search),
};

type LinkProps = ComponentProps<"a"> & Record<"prefetch" | "replace" | "scroll", unknown>;

/** `next/link` */
export const linkModule = {
  default: ({ prefetch, replace, scroll, ...anchor }: LinkProps) => {
    void [prefetch, replace, scroll];
    return <a {...anchor} />;
  },
  useLinkStatus: () => ({ pending: false }),
};
