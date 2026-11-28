import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { PageFailure } from "@/components/ui/page-failure";
import { switchAccountLabel } from "@/lib/auth-copy";
import { loginPath } from "@/lib/routes";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { WORKSPACE_RETURN_HEADER, workspaceReturnPath } from "@/lib/workspace-return-path";

export const metadata: Metadata = {
  title: { absolute: "Page not found | Wallie" },
};

export default async function NotFoundPage() {
  const next = workspaceReturnPath((await headers()).get(WORKSPACE_RETURN_HEADER));
  const signedIn = next && Boolean(await getSupabaseUserOrNull(await createSupabaseServerClient()));
  return (
    <main id="main-content" tabIndex={-1}>
      {next ? (
        <PageFailure
          notFound
          returnHref="/recovery"
          returnIsBack={false}
          returnLabel="Get help with this link"
          actions={
            signedIn ? (
              <form action="/auth/signout" method="post">
                <input type="hidden" name="next" value={next} />
                <input type="hidden" name="switchAccount" value="1" />
                <button type="submit" className="ui-button min-h-11">
                  {switchAccountLabel}
                </button>
              </form>
            ) : (
              <Link className="ui-button min-h-11" href={loginPath(next)} prefetch={false}>
                Sign in to Wallie
              </Link>
            )
          }
        />
      ) : (
        <PageFailure
          notFound
          title="Page not found"
          description="Check the address, or go to Wallie home."
          returnLabel="Wallie home"
        />
      )}
    </main>
  );
}
