import type { Metadata } from "next";
import Link from "next/link";

import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { normalizeNextPath } from "@/lib/auth";
import { switchAccountLabel } from "@/lib/auth-copy";
import { loginPath } from "@/lib/routes";
import { readRecoverySessionState } from "@/lib/supabase/recovery-session";
import { sanitizeAuthSessionNext } from "@/lib/workspace-return-path";

export const metadata: Metadata = {
  title: "Wallie link help",
  referrer: "same-origin",
  robots: { index: false, follow: false },
};

export default async function RecoveryPage({
  searchParams,
}: {
  searchParams: Promise<{
    next?: string | string[];
    signOut?: string | string[];
    switchAccount?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const failedSignOut = params.signOut === "failed";
  const failedSwitch = failedSignOut && params.switchAccount === "1";
  const returnToAccount = failedSignOut && !failedSwitch;
  const next = sanitizeAuthSessionNext(
    normalizeNextPath(failedSwitch && typeof params.next === "string" ? params.next : null),
  );
  const showSwitch =
    failedSwitch || (!failedSignOut && (await readRecoverySessionState()) !== "signed_out");
  return (
    <main id="main-content" tabIndex={-1}>
      <PageContainer className="max-w-xl">
        <PageHeader
          className="mb-4 sm:mb-5"
          title={failedSignOut ? "Wallie couldn’t sign you out" : "Can’t open a Wallie link?"}
        />
        <div className="ui-sheet space-y-4 p-4 sm:p-5">
          {failedSignOut ? (
            <p className="type-body text-foreground" role="alert">
              {returnToAccount
                ? "If you’re still signed in, go back to Wallie and open Account to try again."
                : next !== "/"
                  ? "You may still be signed in. Try again to continue to the original link."
                  : "You may still be signed in. Try signing out again, then reopen the original link."}
            </p>
          ) : (
            <p className="type-body text-foreground">
              {showSwitch
                ? "If you’re signed in with the wrong email, switch accounts. For an invitation, use the address that received it."
                : "Sign in to open the link. For an invitation, use the address that received it."}
            </p>
          )}
          {returnToAccount ? (
            <Link href="/" className="ui-button min-h-11">
              Back to Wallie
            </Link>
          ) : showSwitch ? (
            <form action="/auth/signout" method="post">
              {next !== "/" ? <input type="hidden" name="next" value={next} /> : null}
              <input type="hidden" name="switchAccount" value="1" />
              <button type="submit" className="ui-button min-h-11">
                {failedSignOut ? "Try again" : switchAccountLabel}
              </button>
            </form>
          ) : (
            <Link href={loginPath()} className="ui-button min-h-11">
              Sign in to Wallie
            </Link>
          )}
          {!failedSignOut ? (
            <p className="type-secondary text-muted">
              Ask the person who shared the link to check it or invite you. Don’t forward invitation
              links.
            </p>
          ) : null}
        </div>
      </PageContainer>
    </main>
  );
}
