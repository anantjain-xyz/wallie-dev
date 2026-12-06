import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";

import { AuthEntryPanel, emailSendErrorCodes } from "@/components/auth/auth-entry-panel";
import { SplashShell } from "@/components/auth/splash-shell";
import { readAuthCaptchaSiteKey } from "@/env/auth-captcha";
import {
  ensureProfileForUser,
  isWorkspaceInvitationPath,
  normalizeNextPath,
  resolveAuthenticatedHomePath,
} from "@/lib/auth";
import {
  emailCodeAuthCookieName,
  emailSignInRetryCookieName,
  normalizeEmailCodeAddress,
} from "@/lib/auth-email-code-cookie";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { readFirstValue } from "@/lib/utils";
import { sanitizeAuthSessionNext } from "@/lib/workspace-return-path";

type LoginPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export const metadata: Metadata = {
  title: {
    absolute: "Sign in · Wallie",
  },
};

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const resolvedSearchParams = await searchParams;
  const next = sanitizeAuthSessionNext(
    normalizeNextPath(readFirstValue(resolvedSearchParams.next)),
  );
  const errorCode = readFirstValue(resolvedSearchParams.error);
  const statusCode = readFirstValue(resolvedSearchParams.status);
  const retryId = readFirstValue(resolvedSearchParams.retry);
  const cookieStore = await cookies();
  const requestedEmail = normalizeEmailCodeAddress(cookieStore.get(emailCodeAuthCookieName)?.value);
  const failedSend = cookieStore.get(emailSignInRetryCookieName)?.value;
  const retryPrefix = retryId ? `${retryId}:` : null;
  const retryEmail =
    errorCode &&
    emailSendErrorCodes.has(errorCode) &&
    retryPrefix &&
    failedSend?.startsWith(retryPrefix)
      ? normalizeEmailCodeAddress(failedSend.slice(retryPrefix.length))
      : undefined;
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);

  if (user) {
    if (next === "/") {
      const [, homePath] = await Promise.all([
        ensureProfileForUser(supabase, user),
        resolveAuthenticatedHomePath(supabase),
      ]);
      redirect(homePath);
    }

    if (!isWorkspaceInvitationPath(next)) {
      await ensureProfileForUser(supabase, user);
    }
    redirect(next);
  }

  return (
    <SplashShell>
      <AuthEntryPanel
        canUseEmailCode={Boolean(requestedEmail)}
        captchaSiteKey={readAuthCaptchaSiteKey()}
        errorCode={errorCode}
        next={next}
        retryEmail={retryEmail}
        statusCode={statusCode}
      />
    </SplashShell>
  );
}
