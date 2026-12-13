import Link from "next/link";
import { redirect } from "next/navigation";

import { AccountMenu } from "@/components/app-shell/account-menu";
import { WorkspaceOnboardingForm } from "@/components/onboarding/workspace-onboarding-form";
import { Wallie } from "@/components/shared/wallie";
import { PageHeader } from "@/components/ui/page-shell";
import { parseClientEnv } from "@/env/client";
import {
  ensureProfileForUser,
  loadOwnProfileDisplay,
  resolveAuthenticatedHomePath,
} from "@/lib/auth";
import { loginPath, onboardingWorkspacePath } from "@/lib/routes";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export default async function WorkspaceOnboardingPage() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);

  if (!user) {
    redirect(loginPath(onboardingWorkspacePath()));
  }

  const [, landingPath] = await Promise.all([
    ensureProfileForUser(supabase, user),
    resolveAuthenticatedHomePath(supabase),
  ]);

  if (landingPath !== onboardingWorkspacePath()) {
    redirect(landingPath);
  }

  const { avatarUrl: viewerAvatarUrl } = await loadOwnProfileDisplay(supabase, user.id);

  return (
    <div className="flex min-h-[100svh] flex-col bg-sheet text-foreground">
      <header className="border-b border-border bg-sheet pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 w-full max-w-[640px] items-center justify-between gap-3 pl-[max(1.5rem,env(safe-area-inset-left))] pr-[max(1.5rem,env(safe-area-inset-right))] sm:pl-[max(2rem,env(safe-area-inset-left))] sm:pr-[max(2rem,env(safe-area-inset-right))]">
          <Link
            href="/"
            aria-label="Wallie home"
            className="flex min-h-11 items-center gap-2 rounded-content px-1 text-[22px] font-bold tracking-tight text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <Wallie mood="hello" className="h-9 w-[38px] shrink-0 text-accent" />
            Wallie
          </Link>
          <AccountMenu avatarUrl={viewerAvatarUrl} email={user.email ?? null} />
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-[640px] flex-1 px-6 pt-8 pb-[calc(4rem+env(safe-area-inset-bottom))] sm:px-8 sm:pt-16"
      >
        <PageHeader className="mb-6 sm:mb-8" title="Create workspace" />
        <WorkspaceOnboardingForm
          appHost={new URL(parseClientEnv(process.env).NEXT_PUBLIC_APP_URL).host}
        />
      </main>
    </div>
  );
}
