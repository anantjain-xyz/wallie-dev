import type { ReactNode } from "react";

export function SplashShell({ children }: { children: ReactNode }) {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex min-h-[100svh] w-full items-start justify-center bg-sheet pt-7 pb-8 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] text-foreground sm:pt-[clamp(2rem,11vh,5.875rem)] dark:bg-canvas"
    >
      {children}
    </main>
  );
}
