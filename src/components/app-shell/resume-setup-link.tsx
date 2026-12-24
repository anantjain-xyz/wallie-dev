"use client";

import { useId } from "react";

import { ArrowRightIcon } from "@/components/shared/icons/arrow-right-icon";
import { ButtonLink } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import type { OnboardingSetupAction } from "@/features/onboarding/resume";

/**
 * The header launch slot while workspace setup is incomplete: a quiet link in
 * New session's place and footprint. The arrow, not Settings' sliders, marks it
 * as a way back into setup. Below `sm` the visible label shortens to "Setup"
 * so the header row never wraps; the full label stays the accessible name
 * (it contains the visible word) and the reason is its description and tooltip.
 */
export function ResumeSetupLink({ action, href }: { action: OnboardingSetupAction; href: string }) {
  const reasonId = useId();
  return (
    <Tooltip content={action.reason}>
      <ButtonLink
        aria-describedby={reasonId}
        aria-label={action.label}
        className="ui-button min-h-11 shrink-0 gap-2 whitespace-nowrap font-semibold md:min-h-9 max-sm:gap-1.5 max-sm:px-3 [@media(pointer:coarse)]:min-h-11"
        href={href}
      >
        <span className="max-sm:hidden">{action.label}</span>
        <span aria-hidden="true" className="sm:hidden">
          Setup
        </span>
        <ArrowRightIcon className="h-3.5 w-3.5" />
        <span hidden id={reasonId}>
          {action.reason}
        </span>
      </ButtonLink>
    </Tooltip>
  );
}
