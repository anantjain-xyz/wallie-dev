# Client router cache

Switching back to a recently seen tab should paint at once, without showing data that a
mutation has already changed. This note records which pages reuse their payload on
revisit, why the rest do not, and why server-side caching is not used.

## What is cached

Next 16 keeps every dynamic page payload for 0 seconds by default, so each tab switch
waits for a full server render. A page can opt in with the page-only segment config
`export const unstable_dynamicStaleTime = <seconds>`. Within that window, a regular
navigation back to the same URL (search params included) renders from the client cache
with no server request. Shared layouts are unaffected; they are never refetched on
navigation.

| Page                             | Stale time | Why it is safe                                                          |
| -------------------------------- | ---------- | ----------------------------------------------------------------------- |
| Board (`(pipeline)/page.tsx`)    | 60s        | Realtime recovery re-reads the board as soon as it subscribes on mount. |
| Inbox (`inbox/page.tsx`)         | 60s        | Realtime recovery re-verifies the inbox on mount, including access.     |
| Analytics (`analytics/page.tsx`) | 30s        | Reporting aggregates; the page has a manual refresh button.             |

`src/app/client-router-cache.test.ts` holds this allowlist. Adding a page means adding it
there with its reason.

## What invalidates it

- `router.refresh()` anywhere bumps the client cache version, which drops every cached
  page, not only the current one (`invalidateSegmentCacheEntries` and `invalidateBfCache`
  in Next's refresh reducer). Many mutations call it, including session row actions
  on the Sessions list and most benchmark forms.
- A full page load, sign-in, or sign-out.
- The stale time running out.

## Why not a global `staleTimes.dynamic`

About 40 client components mutate through route handlers and update local state without
calling `router.refresh()` (most of Settings, parts of Factory, the optimistic session
review flow). With a global stale time, a revisit to those pages, or to the Sessions
list after approving a session, would show the pre-mutation payload. The pages above
either reconcile on mount or tolerate short staleness, so they opt in individually.

To add a page, it must do one of:

1. Re-read its own data on mount (realtime recovery or an equivalent catch-up fetch), or
2. Show data where 30 to 60 seconds of staleness cannot mislead an action, and every
   mutation that can change it calls `router.refresh()`.

Session detail is intentionally left out: it already uses full prefetches with a
versioned key (`session-detail-link.tsx`), cached under `staleTimes.static`.

## Why no server caching

`"use cache"` and `cacheComponents` are not enabled. Every page reads through the
cookie-bound, RLS-enforced Supabase client, and a shared `"use cache"` scope cannot read
cookies. Caching there would mean passing ids into a service-role client and enforcing
tenancy by hand, which weakens the RLS boundary. `"use cache: private"` needs
`cacheComponents`, which changes the rendering model of every route. Per-request
deduplication of auth and workspace lookups already uses React `cache()`
(`authenticated-context.ts`, `workspace-layout-data.ts`).

`unstable_dynamicStaleTime` is an unstable Next API. Recheck it on each Next upgrade.
