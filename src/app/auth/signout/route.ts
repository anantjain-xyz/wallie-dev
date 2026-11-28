import { NextRequest, NextResponse } from "next/server";

import { normalizeNextPath } from "@/lib/auth";
import { loginPath } from "@/lib/routes";
import {
  sessionSearchCookieName,
  sessionSearchCookieOptions,
} from "@/lib/session-search-continuation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { sanitizeAuthSessionNext } from "@/lib/workspace-return-path";

function signOutFailure(request: NextRequest, switchAccount = false, next = "/") {
  const recovery = new URL("/recovery", request.url);
  recovery.searchParams.set("signOut", "failed");
  if (switchAccount) {
    recovery.searchParams.set("switchAccount", "1");
    if (next !== "/") recovery.searchParams.set("next", next);
  }
  return NextResponse.redirect(recovery, {
    status: 303,
    headers: { "cache-control": "no-store" },
  });
}

export async function POST(request: NextRequest) {
  const formData = await request.formData().catch(() => null);
  if (!formData) return signOutFailure(request);
  const scope = formData.getAll("switchAccount");
  const switchAccount = scope.length === 1 && scope[0] === "1";
  if (scope.length > 0 && !switchAccount) return signOutFailure(request);

  const next = sanitizeAuthSessionNext(normalizeNextPath(String(formData.get("next") ?? "")));
  const result = await createSupabaseServerClient()
    .then((supabase) =>
      switchAccount ? supabase.auth.signOut({ scope: "local" }) : supabase.auth.signOut(),
    )
    .catch(() => null);
  if (!result || result.error) {
    return signOutFailure(request, switchAccount, next);
  }

  const response = NextResponse.redirect(new URL(loginPath(next), request.url), { status: 303 });
  response.cookies.set(sessionSearchCookieName, "", { ...sessionSearchCookieOptions, maxAge: 0 });
  return response;
}
