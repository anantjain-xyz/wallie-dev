"use client";

import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { useState, type ReactElement, type ReactNode } from "react";

import { useOverlayContainer } from "@/components/ui/portal-root";
import { cn } from "@/lib/utils";

type TooltipProps = {
  children: ReactElement;
  content: ReactNode;
  delayDuration?: number;
  disabled?: boolean;
};

export function Tooltip({ children, content, delayDuration, disabled = false }: TooltipProps) {
  const container = useOverlayContainer();
  const [open, setOpen] = useState(false);

  // Server-rendered feature tests and embedders without Wallie's overlay root
  // still receive the fully named control; the visible enhancement mounts once
  // PortalRootProvider publishes its container.
  if (!container) return children;

  return (
    <TooltipPrimitive.Root
      delayDuration={delayDuration}
      onOpenChange={(next) => setOpen(disabled ? false : next)}
      open={disabled ? false : open}
    >
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal container={container}>
        <TooltipPrimitive.Content
          className="ui-tooltip-content"
          collisionPadding={8}
          sideOffset={6}
        >
          {content}
          <TooltipPrimitive.Arrow className="fill-foreground" width={8} height={4} />
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

/**
 * Tooltip anchored on a wrapper around a control, for controls that can be disabled (a disabled
 * button receives no pointer or focus events) and for menu or select triggers (their own
 * `data-state` must not be replaced by the tooltip's). The tooltip is a visual aid only: keep the
 * same text in the control's accessible name or description.
 */
export function ControlTooltip({
  children,
  className,
  content,
  disabled = false,
}: {
  children: ReactElement;
  className?: string;
  content: ReactNode;
  /** Renders the control alone, without the wrapper. */
  disabled?: boolean;
}) {
  if (disabled) return children;
  return (
    <Tooltip content={content}>
      <span className={cn("inline-flex min-w-0 [&>:disabled]:pointer-events-none", className)}>
        {children}
      </span>
    </Tooltip>
  );
}
