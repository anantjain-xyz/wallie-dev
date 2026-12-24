"use client";

import type { ComponentProps } from "react";

import { GlassLens } from "@/components/ui/glass-lens";

/**
 * An on/off switch: a native checkbox with `role="switch"` over a track and a glass knob, which
 * turns into a clear lens while it crosses. Label it with a `<label htmlFor>`.
 */
export function Switch({
  checked,
  ...props
}: Omit<ComponentProps<"input">, "checked" | "className" | "role" | "type"> & {
  checked: boolean;
}) {
  return (
    <span className="ui-switch">
      <GlassLens value={checked ? "on" : "off"} />
      <input {...props} checked={checked} role="switch" type="checkbox" />
      <span className="ui-switch-knob">
        <span data-glass-highlight="" />
      </span>
    </span>
  );
}
