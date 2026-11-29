"use client";
import Link from "next/link";
import { useParams, usePathname, useSearchParams } from "next/navigation";
import { PageFailure } from "@/components/ui/page-failure";
import { workspaceFailureDestination } from "@/features/workspaces/workspace-failure-destination";
export default function WorkspaceNotFoundPage() {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const { href, label } = workspaceFailureDestination(
    workspaceSlug,
    usePathname(),
    useSearchParams().get("returnTo"),
  );
  return (
    <PageFailure
      notFound
      returnHref={href}
      returnLabel={label}
      actions={
        <Link className="ui-link-action" href="/recovery">
          Get help with this link
        </Link>
      }
    />
  );
}
