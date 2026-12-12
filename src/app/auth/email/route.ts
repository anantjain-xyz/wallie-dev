import { NextRequest, NextResponse } from "next/server";

import { readAuthCaptchaSiteKey } from "@/env/auth-captcha";
import { buildAppUrl } from "@/lib/app-url";
import { normalizeNextPath } from "@/lib/auth";
import {
  emailCodeAuthCookieName,
  emailCodeAuthCookieOptions,
  emailSignInRetryCookieName,
  normalizeEmailCodeAddress,
} from "@/lib/auth-email-code-cookie";
import { type AuthEntryMode, loginPath, signupPath } from "@/lib/routes";
import {
  createSessionSearchContinuation,
  readSessionSearchContinuation,
  sessionSearchCookieName,
  sessionSearchCookieOptions,
} from "@/lib/session-search-continuation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { sanitizeAuthSessionNext } from "@/lib/workspace-return-path";

function getEntryPath(next: string, mode: AuthEntryMode, params: Record<string, string>) {
  // The sign-up entry posts `mode=signup`; keep it so a retry shows the same entry.
  const basePath = mode === "signup" ? signupPath(next) : loginPath(next);
  const searchParams = new URLSearchParams(params);
  const separator = basePath.includes("?") ? "&" : "?";

  return `${basePath}${separator}${searchParams.toString()}`;
}

function redirectToEntry(
  request: NextRequest,
  next: string,
  mode: AuthEntryMode,
  params: Record<string, string>,
  email?: { kind: "sent" | "retry"; address: string },
) {
  const retryId = email?.kind === "retry" ? crypto.randomUUID() : undefined;
  const location = getEntryPath(next, mode, retryId ? { ...params, retry: retryId } : params);
  const response = NextResponse.redirect(new URL(location, request.url), {
    status: 303,
  });

  if (email?.kind === "sent") {
    response.cookies.set(emailCodeAuthCookieName, email.address, emailCodeAuthCookieOptions);
  }
  response.cookies.set(emailSignInRetryCookieName, retryId ? `${retryId}:${email?.address}` : "", {
    ...emailCodeAuthCookieOptions,
    maxAge: retryId ? emailCodeAuthCookieOptions.maxAge : 0,
  });

  return response;
}

export async function POST(request: NextRequest) {
  const formData = await request.formData();
  const email = normalizeEmailCodeAddress(String(formData.get("email") ?? ""));
  const next = sanitizeAuthSessionNext(normalizeNextPath(String(formData.get("next") ?? "")));
  const mode: AuthEntryMode = formData.get("mode") === "signup" ? "signup" : "signin";

  if (!email) {
    return redirectToEntry(request, next, mode, { error: "email_sign_in_failed" });
  }

  // With CAPTCHA configured, Supabase Auth rejects sends without a token. Stop
  // scripted posts here instead of spending an Auth request on them.
  const captchaToken = readAuthCaptchaSiteKey()
    ? String(formData.get("captchaToken") ?? "").trim()
    : null;
  if (captchaToken === "") {
    return redirectToEntry(
      request,
      next,
      mode,
      { error: "captcha_failed" },
      { kind: "retry", address: email },
    );
  }

  const supabase = await createSupabaseServerClient();
  const confirmUrl = buildAppUrl("/auth/confirm");
  const continuation = createSessionSearchContinuation(
    next,
    readSessionSearchContinuation(next, request.cookies.get(sessionSearchCookieName)?.value),
  );
  const returnPath = continuation?.next ?? next;

  confirmUrl.searchParams.set("next", returnPath);

  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: confirmUrl.toString(),
      ...(captchaToken ? { captchaToken } : {}),
    },
  });

  if (error) {
    return redirectToEntry(
      request,
      next,
      mode,
      { error: error.code === "captcha_failed" ? "captcha_failed" : "email_sign_in_failed" },
      {
        kind: "retry",
        address: email,
      },
    );
  }

  const response = redirectToEntry(
    request,
    returnPath,
    mode,
    { status: "check_email" },
    {
      kind: "sent",
      address: email,
    },
  );
  if (continuation) {
    response.cookies.set(sessionSearchCookieName, continuation.cookie, sessionSearchCookieOptions);
  }
  return response;
}
