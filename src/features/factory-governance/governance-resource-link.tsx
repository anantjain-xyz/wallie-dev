import Link from "next/link";
import type { ReactNode } from "react";

import { ButtonLink } from "@/components/ui/button";
import type { FactoryAuditSource } from "@/lib/factories/audit-contracts";
import { workspaceGovernancePath } from "@/lib/routes";

const sourceQueryKeys = {
  principal: "principal",
  grant: "grant",
  actor: "actor",
  binding: "binding",
  "mcp-binding": "mcpBinding",
  event: "event",
} as const satisfies Record<FactoryAuditSource["kind"], string>;

export function governanceSourceQuery(source: FactoryAuditSource | undefined) {
  return source ? { [sourceQueryKeys[source.kind]]: source.id } : {};
}

export function GovernanceResourceLink({
  archived,
  children,
  factoryId,
  source,
  variant = "inline",
  workspaceSlug,
}: {
  archived?: boolean;
  children: ReactNode;
  factoryId: string;
  source: FactoryAuditSource;
  variant?: "inline" | "title";
  workspaceSlug: string;
}) {
  if (archived && source.kind !== "grant" && source.kind !== "event") return <>{children}</>;
  return (
    <Link
      className={
        variant === "title"
          ? "font-semibold text-foreground hover:text-accent [overflow-wrap:anywhere]"
          : "font-medium text-foreground underline decoration-border underline-offset-4 hover:text-accent hover:decoration-current [overflow-wrap:anywhere]"
      }
      href={workspaceGovernancePath(workspaceSlug, {
        factory: factoryId,
        ...governanceSourceQuery(source),
      })}
    >
      {children}
    </Link>
  );
}

const auditTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export function GovernanceTime({ value }: { value: string }) {
  return <time dateTime={value}>{auditTime.format(new Date(value))} UTC</time>;
}

const auditDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

/** A date without the time, for list rows. */
export function GovernanceDate({ value }: { value: string }) {
  return <time dateTime={value}>{auditDate.format(new Date(value))}</time>;
}

export function GovernanceResourcePages({
  href,
  next,
  previous,
}: {
  href: string;
  next?: string | null;
  previous: boolean;
}) {
  if (!previous && !next) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {previous && (
        <ButtonLink className="ui-button" href={href}>
          First page
        </ButtonLink>
      )}
      {next && (
        <ButtonLink className="ui-button" href={next}>
          Next page
        </ButtonLink>
      )}
    </div>
  );
}
