import type { SVGProps } from "react";

import { cn } from "@/lib/utils";

export type IconProps = SVGProps<SVGSVGElement>;

/** The decorative 16px `<svg>` every icon draws in; props override its defaults. */
export function Icon({ className, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={cn("h-4 w-4 shrink-0", className)}
      fill="none"
      {...props}
    />
  );
}
