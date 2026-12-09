"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type RefObject } from "react";

import { ArrowRightIcon } from "@/components/shared/icons/arrow-right-icon";
import { CheckIcon } from "@/components/shared/icons/check-icon";
import { ChevronsUpDownIcon } from "@/components/shared/icons/chevrons-up-down-icon";
import { FactoryIcon } from "@/components/shared/icons/factory-icon";
import { LayersIcon } from "@/components/shared/icons/layers-icon";
import { SlidersIcon } from "@/components/shared/icons/sliders-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import { scrollSelectOptionIntoView } from "@/components/ui/select-popup";
import { ControlTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export const WORKSPACE_FACTORY_TRIGGER_CLASS =
  "ui-shell-scope-trigger max-w-full font-medium sm:max-w-56";

export const SCOPE_MENU_LABEL_CLASS =
  "px-2.5 pb-1 pt-1.5 text-xs font-medium normal-case tracking-normal text-muted";

export function HeaderFactoryMenu({
  choices,
  disabled,
  label,
  manageDisabled,
  manageHref,
  onManage,
  onValueChange,
  pending,
  triggerRef,
  value,
}: {
  choices: readonly { label: string; value: string }[];
  disabled?: boolean;
  label: string;
  manageDisabled?: boolean;
  manageHref: string;
  onManage?: (navigate: () => void) => void;
  onValueChange: (value: string) => void;
  pending: boolean;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  value: string;
}) {
  const router = useRouter();
  const { startNavigation } = useOptionalRouteProgress();
  const labelId = useId();
  const allLabelId = useId();
  const allDescriptionId = useId();
  const ownTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? ownTrigger;
  const skipRestore = useRef(false);
  const [open, setOpen] = useState(false);
  if (disabled && open) setOpen(false);

  const allChoice = choices.find((choice) => choice.value === "all");
  const factoryChoices = choices.filter((choice) => choice.value !== "all");
  const allDescription =
    factoryChoices.length > 1
      ? `Combined view · ${factoryChoices.length} factories`
      : "Combined view";

  return (
    <DropdownMenu
      open={open && !disabled}
      onOpenChange={(next) => {
        if (next) skipRestore.current = false;
        setOpen(next);
      }}
    >
      <ControlTooltip className="max-w-full" content={`Factory: ${label}`}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button
            aria-busy={pending}
            aria-describedby={labelId}
            aria-label="Factory"
            className={cn(
              "touch-manipulation [-webkit-tap-highlight-color:transparent]",
              WORKSPACE_FACTORY_TRIGGER_CLASS,
            )}
            data-value={value}
            id="workspace-factory-trigger"
            ref={trigger}
            type="button"
          >
            {value === "all" ? (
              <LayersIcon className="hidden size-3.5 shrink-0 text-accent sm:inline-block" />
            ) : (
              <FactoryIcon className="hidden size-3.5 shrink-0 text-muted sm:inline-block" />
            )}
            <span className="min-w-0 truncate" id={labelId}>
              {label}
            </span>
            <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted" />
          </button>
        </DropdownMenuTrigger>
      </ControlTooltip>
      <DropdownMenuContent
        className="ui-scope-menu w-max min-w-[max(15rem,var(--radix-dropdown-menu-trigger-width))] max-w-[min(24rem,var(--radix-dropdown-menu-content-available-width),calc(100vw-16px))]"
        label="Factory"
        onCloseAutoFocus={(event) => {
          if (skipRestore.current) event.preventDefault();
        }}
        onFocus={(event) => {
          if (event.target !== event.currentTarget) return;
          const menu = event.currentTarget;
          const choice =
            menu.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ??
            menu.querySelector<HTMLElement>('[role="menuitemradio"]');
          if (!choice) return;
          event.preventDefault();
          choice.focus({ preventScroll: true });
          scrollSelectOptionIntoView(menu, choice);
        }}
        onKeyDownCapture={(event) => {
          if (event.key !== "Tab") return;
          event.stopPropagation();
          skipRestore.current = true;
          trigger.current?.focus();
          setOpen(false);
        }}
      >
        {choices.length > 0 ? (
          <>
            <div aria-label="Factory scope" role="group">
              {allChoice ? (
                <>
                  <DropdownMenuLabel className={SCOPE_MENU_LABEL_CLASS}>
                    Factory scope
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    aria-checked={value === "all"}
                    aria-describedby={allDescriptionId}
                    aria-labelledby={allLabelId}
                    className="items-start py-2"
                    data-value="all"
                    onSelect={() => onValueChange("all")}
                    role="menuitemradio"
                    textValue={allChoice.label}
                  >
                    <LayersIcon
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        value === "all" ? "text-accent" : "text-muted",
                      )}
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          "block leading-4",
                          value === "all" ? "font-semibold" : "font-medium",
                        )}
                        id={allLabelId}
                      >
                        {allChoice.label}
                      </span>
                      <span
                        className="mt-0.5 block text-xs leading-4 text-muted"
                        id={allDescriptionId}
                      >
                        {allDescription}
                      </span>
                    </span>
                    {value === "all" ? (
                      <CheckIcon className="mt-0.5 ml-auto size-3.5 shrink-0 text-accent" />
                    ) : null}
                  </DropdownMenuItem>
                  {factoryChoices.length > 0 ? <DropdownMenuSeparator /> : null}
                </>
              ) : null}
              {factoryChoices.length > 0 ? (
                <>
                  <DropdownMenuLabel className={SCOPE_MENU_LABEL_CLASS}>
                    Factories
                  </DropdownMenuLabel>
                  {factoryChoices.map((choice) => {
                    const isSelected = choice.value === value;
                    return (
                      <DropdownMenuItem
                        aria-checked={isSelected}
                        className="items-start"
                        data-value={choice.value}
                        key={choice.value}
                        onSelect={() => onValueChange(choice.value)}
                        role="menuitemradio"
                        textValue={choice.label}
                      >
                        <FactoryIcon
                          className={cn(
                            "mt-0.5 size-4 shrink-0",
                            isSelected ? "text-accent" : "text-muted",
                          )}
                        />
                        <span
                          className={cn(
                            "min-w-0 flex-1 break-words",
                            isSelected ? "font-semibold" : "font-medium",
                          )}
                        >
                          {choice.label}
                        </span>
                        {isSelected ? (
                          <CheckIcon className="mt-0.5 ml-auto size-3.5 shrink-0 text-accent" />
                        ) : null}
                      </DropdownMenuItem>
                    );
                  })}
                </>
              ) : null}
            </div>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {manageDisabled ? (
          <DropdownMenuItem className="text-muted" disabled textValue="Manage factories">
            <SlidersIcon className="size-4 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 font-medium">Manage factories</span>
            <ArrowRightIcon className="size-3.5 shrink-0 text-muted" />
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            asChild
            className="text-muted hover:text-foreground focus:text-foreground"
            textValue="Manage factories"
          >
            <Link
              data-guarded-factory-link={onManage ? "" : undefined}
              href={manageHref}
              onNavigate={(event) => {
                if (!onManage) return;
                event.preventDefault();
                skipRestore.current = true;
                onManage(() => {
                  startNavigation(manageHref);
                  router.push(manageHref);
                });
              }}
              prefetch={false}
            >
              <SlidersIcon className="size-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 font-medium">Manage factories</span>
              <ArrowRightIcon className="size-3.5 shrink-0 text-muted" />
            </Link>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
