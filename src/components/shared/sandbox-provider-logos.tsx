import type { SVGProps } from "react";

import type { SandboxProvider } from "@/lib/sandbox/types";
import { cn } from "@/lib/utils";

// Each vendor's own mark, drawn in currentColor so it follows the text colour.
// The marks are decorative: always render the provider's name next to them.
export function SandboxProviderLogo({
  className,
  provider,
}: {
  className?: string;
  provider: SandboxProvider;
}) {
  switch (provider) {
    case "e2b":
      return <E2BLogoIcon className={className} />;
    case "daytona":
      return <DaytonaLogoIcon className={className} />;
    case "vercel":
      return <VercelLogoIcon className={className} />;
  }
}

type IconProps = SVGProps<SVGSVGElement>;

function E2BLogoIcon({ className, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={cn("h-4 w-4 shrink-0", className)}
      fill="currentColor"
      viewBox="0 0 20 20"
      {...props}
    >
      {/* Official E2B square mark (E2BSquareBadge in e2b-dev/dashboard src/ui/brand.tsx,
          also its favicon), with the E cut out of the square. */}
      <path
        fillRule="evenodd"
        d="M0 0h20v20H0ZM16.6843 4V7.16433H6.71704C6.41211 7.16444 6.16433 7.41209 6.16433 7.71704V7.955C6.16433 8.25995 6.41211 8.5076 6.71704 8.50771H16.6843V11.672H6.71704C6.41211 11.6722 6.16433 11.9198 6.16433 12.2248V12.4627C6.16442 12.7676 6.41216 13.0145 6.71704 13.0146H16.6843V16.1797H5.11568C3.9473 16.1795 3.00001 15.2317 3 14.0632V6.11568C3.00019 4.94737 3.9474 4.00029 5.11568 4H16.6843Z"
      />
    </svg>
  );
}

function DaytonaLogoIcon({ className, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={cn("h-4 w-4 shrink-0", className)}
      fill="currentColor"
      viewBox="0 0 27 28"
      {...props}
    >
      {/* Official Daytona mark (daytonaio/daytona v0.190.0,
          apps/dashboard/src/assets/Logo.tsx). */}
      <path d="M11.213 18.712H1.575v3.282h9.638v-3.282ZM25.53 7.223H14.516v3.283H25.53V7.223ZM16.911.111 8.733 8.235l2.337 2.321 8.177-8.124-2.336-2.32Z" />
      <path d="m2.503 10.202 6.28 6.239-2.336 2.321-6.28-6.239 2.336-2.32Zm7.922 17.407 6.62-6.576-2.337-2.321-6.62 6.576 2.337 2.321Zm13.969-7.432-7.4-7.35 2.337-2.321 7.4 7.35-2.337 2.32ZM8.733 12.694V4.762H5.43v7.932h3.304Z" />
      <path d="M20.3 26.097V16.25h-3.305v9.847h3.304Z" />
    </svg>
  );
}

function VercelLogoIcon({ className, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={cn("h-4 w-4 shrink-0", className)}
      fill="currentColor"
      viewBox="0 0 24 24"
      {...props}
    >
      {/* Official Vercel triangle (vercel.com/geist/brands, via Simple Icons). */}
      <path d="m12 1.608 12 20.784H0Z" />
    </svg>
  );
}
