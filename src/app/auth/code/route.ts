import { NextRequest, NextResponse } from "next/server";

import {
  ensureProfileForUser,
  isWorkspaceInvitationPath,
  normalizeNextPath,
  resolveAuthenticatedHomePath,
} from "@/lib/auth";
import {
  emailCodeAuthCookieName,
  emailCodeAuthCookieOptions,
  normalizeEmailCodeAddress,
} from "@/lib/auth-email-code-cookie";
import { type AuthEntryMode, authEntryPath } from "@/lib/routes";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { sanitizeAuthSessionNext } from "@/lib/workspace-return-path";

const EMAIL_CODE_PATTERN = /^\d{6}$/;

function redirectToEntry(
  request: NextRequest,
  next: string,
  mode: AuthEntryMode,
  params: Record<string, string>,
  email?: string,
) {
  const response = NextResponse.redirect(new URL(authEntryPath(next, mode, params), request.url), {
    status: 303,
  });

  if (email) {
    response.cookies.set(emailCodeAuthCookieName, email, emailCodeAuthCookieOptions);
  }

  return response;
}

function redirectToAuthenticatedPath(request: NextRequest, redirectTarget: string) {
  const response = NextResponse.redirect(new URL(redirectTarget, request.url), {
    status: 303,
  });

  response.cookies.set(emailCodeAuthCookieName, "", {
    ...emailCodeAuthCookieOptions,
    maxAge: 0,
  });

  return response;
}

function getEmailCodeAddress(request: NextRequest, formData: FormData) {
  const cookieEmail = normalizeEmailCodeAddress(
    request.cookies.get(emailCodeAuthCookieName)?.value,
  );

  if (cookieEmail) {
    return cookieEmail;
  }

  return normalizeEmailCodeAddress(String(formData.get("email") ?? ""));
}

export async function POST(request: NextRequest) {
  const formData = await request.formData().catch(() => new FormData());
  const email = getEmailCodeAddress(request, formData);
  const next = sanitizeAuthSessionNext(normalizeNextPath(String(formData.get("next") ?? "")));
  const mode: AuthEntryMode = formData.get("mode") === "signup" ? "signup" : "signin";
  const token = formData.getAll("tokenDigit").join("").replace(/\s+/g, "");

  if (!email || !EMAIL_CODE_PATTERN.test(token)) {
    return redirectToEntry(request, next, mode, { error: "email_code_failed" }, email);
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.verifyOtp({
    email,
    token,
    type: "email",
  });

  if (error) {
    return redirectToEntry(request, next, mode, { error: "email_code_failed" }, email);
  }

  const user = await getSupabaseUserOrNull(supabase);

  if (user && !isWorkspaceInvitationPath(next)) {
    await ensureProfileForUser(supabase, user);
  }

  const redirectTarget = next === "/" ? await resolveAuthenticatedHomePath(supabase) : next;

  return redirectToAuthenticatedPath(request, redirectTarget);
}
