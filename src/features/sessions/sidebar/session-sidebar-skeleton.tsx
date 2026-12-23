"use client";

// Shipped with the shell: the placeholder the list replaces once it loads.

/** Three rows the size of real ones, so nothing moves when the list arrives. */
export function SessionSidebarSkeleton() {
  return (
    <div aria-busy="true" aria-label="Sessions" className="ui-session-nav" role="group">
      <div className="ui-session-nav-head">
        <span>Recents</span>
      </div>
      <ul>
        {[0, 1, 2].map((row) => (
          <li className="ui-session-row" data-session-skeleton="" key={row}>
            <span className="ui-shell-nav-link ui-session-link">
              <span className="ui-bot-skeleton w-32" />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
