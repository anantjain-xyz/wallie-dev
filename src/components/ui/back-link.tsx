import Link from "next/link";
import type { ComponentProps } from "react";

import { ArrowLeftIcon } from "@/components/shared/icons/arrow-left-icon";
import { GlassFill } from "@/components/ui/glass";
import { cn } from "@/lib/utils";

// On coarse pointers a transparent overlay extends the hit area to the 44px
// target minimum without changing the link's visual size or layout.
const BACK_LINK_TOUCH_TARGET_CLASS =
  "relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:top-1/2 pointer-coarse:after:h-11 pointer-coarse:after:-translate-y-1/2";

export function BackLink({ children, className, ...props }: ComponentProps<typeof Link>) {
  return (
    <Link
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-content text-start",
        BACK_LINK_TOUCH_TARGET_CLASS,
        className,
      )}
      {...props}
    >
      {className?.includes("ui-button") ? <GlassFill /> : null}
      <ArrowLeftIcon />
      <span className="min-w-0">{children}</span>
    </Link>
  );
}
