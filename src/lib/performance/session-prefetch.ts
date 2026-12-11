export const SESSION_PAGE_DATA_SERVER_TIMING = "wallie_session_page_data";

type SessionPageDataResource = {
  decodedBodySize: number;
  name: string;
  responseEnd: number;
  responseStatus?: number;
  serverTiming?: readonly { name: string }[];
  startTime: number;
  transferSize: number;
};

export function sessionPageDataResponseEnd(
  resource: SessionPageDataResource,
  href: string,
  intentStartedAt: number,
  origin: string,
) {
  if (
    resource.startTime < intentStartedAt ||
    resource.responseEnd <= 0 ||
    resource.responseStatus !== 200 ||
    (resource.decodedBodySize <= 0 && resource.transferSize <= 0) ||
    !resource.serverTiming?.some((entry) => entry.name === SESSION_PAGE_DATA_SERVER_TIMING)
  ) {
    return null;
  }

  try {
    const url = new URL(resource.name);
    const destination = new URL(href, origin);
    return url.origin === origin &&
      destination.origin === origin &&
      url.pathname === destination.pathname &&
      url.searchParams.has("_rsc")
      ? resource.responseEnd
      : null;
  } catch {
    return null;
  }
}

/**
 * Names one intent prefetch of a session page. The router caches a full
 * prefetch for minutes, so each prefetch gets its own URL: a session that
 * changed since the last hover is fetched again instead of opening stale.
 * The session page removes the parameter as soon as it mounts.
 */
export const SESSION_PREFETCH_PARAM = "prefetched";

/** A prefetch older than this is replaced on the next hover, focus or click. */
export const SESSION_PREFETCH_FRESH_MS = 15_000;

export function sessionPrefetchHref(href: string, key: string) {
  const hashIndex = href.indexOf("#");
  const path = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : href.slice(hashIndex);
  return `${path}${path.includes("?") ? "&" : "?"}${SESSION_PREFETCH_PARAM}=${encodeURIComponent(key)}${hash}`;
}

/** The address without the prefetch name, or null when it carries none. */
export function withoutSessionPrefetchParam(href: string, origin: string) {
  const url = new URL(href, origin);
  if (!url.searchParams.has(SESSION_PREFETCH_PARAM)) return null;
  url.searchParams.delete(SESSION_PREFETCH_PARAM);
  return `${url.pathname}${url.search}${url.hash}`;
}
