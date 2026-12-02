/**
 * A quiet label pill without a status icon ("Factory default", "Latest",
 * "Default fallback"). It names a fact, not a state, so it stays neutral.
 */
export function AgentPill({ children }: { children: string }) {
  return (
    <span className="ui-status inline-flex max-w-full items-center rounded-full border border-border bg-control-muted px-2 py-0.5 text-xs leading-5 text-muted">
      <span className="min-w-0 whitespace-nowrap">{children}</span>
    </span>
  );
}
