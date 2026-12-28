import type { ComponentProps } from "react";

import { ShellHeader } from "@/components/app-shell/shell-header";

export function AppShell(props: ComponentProps<typeof ShellHeader>) {
  return (
    <div className="min-h-[100svh] min-w-0 bg-page" data-app-shell="">
      <ShellHeader {...props} />
    </div>
  );
}
