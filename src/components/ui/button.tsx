"use client";

import Link from "next/link";
import type { ComponentProps } from "react";

import { GlassFill } from "@/components/ui/glass";

/**
 * Buttons made of liquid glass. The look comes from the class the caller passes: `ui-button`,
 * `ui-button-primary` or `ui-button-danger` (globals.css) set the colour, and the glass is drawn in
 * it. Pick the element by what it does: `Button` acts, `ButtonLink` navigates in the app,
 * `ButtonAnchor` leaves it or downloads.
 */
export function Button({ children, ...props }: ComponentProps<"button">) {
  return (
    <button {...props}>
      <GlassFill />
      {children}
    </button>
  );
}

export function ButtonLink({ children, ...props }: ComponentProps<typeof Link>) {
  return (
    <Link {...props}>
      <GlassFill />
      {children}
    </Link>
  );
}

export function ButtonAnchor({ children, ...props }: ComponentProps<"a">) {
  return (
    <a {...props}>
      <GlassFill />
      {children}
    </a>
  );
}
