"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  useTransition,
  type ReactNode,
} from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { Button } from "@/components/ui/button";
import { useDiscardChangesDialog } from "@/components/ui/discard-changes-dialog";
import { FACTORY_ROW_ANCHOR_PREFIX } from "@/features/settings/factory-row-anchor";

type LeaveGuard = { busy: boolean; dirty: boolean };
/**
 * Returns whether the caller may navigate now. With unsaved edits it returns false and asks in
 * a dialog; `leave` runs only if the person chooses to discard them.
 */
type ConfirmLeave = (leave: () => void) => boolean;
const allowLeave: ConfirmLeave = () => true;

const ManagementNavigation = createContext<{
  blocked: boolean;
  confirmLeave: ConfirmLeave;
  moving: boolean;
  register: (id: string, guard: LeaveGuard) => () => void;
  toggle: (factoryId: string, open: boolean, trigger: HTMLButtonElement) => void;
} | null>(null);

export function FactoryManagementNavigation({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [moving, startTransition] = useTransition();
  const [guards, setGuards] = useState(() => new Map<string, LeaveGuard>());
  const register = useCallback((id: string, guard: LeaveGuard) => {
    setGuards((current) => new Map(current).set(id, guard));
    return () => {
      setGuards((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
    };
  }, []);
  const blocked = moving || [...guards.values()].some(({ busy }) => busy);
  const dirty = [...guards.values()].some((guard) => guard.dirty);

  const { confirmDiscard, dialog } = useDiscardChangesDialog();

  function confirmLeave(leave: () => void) {
    if (blocked) return false;
    if (!dirty) return true;
    confirmDiscard({
      actionLabel: "Discard and leave",
      description: "Leaving will discard your unsaved edits to this factory.",
      onDiscard: leave,
      title: "Discard unsaved edits to this factory and leave?",
    });
    return false;
  }

  function toggle(factoryId: string, open: boolean, trigger: HTMLButtonElement) {
    if (blocked) return;
    if (dirty) {
      confirmDiscard({
        actionLabel: "Discard edits",
        description: "Your unsaved edits to this factory will be lost.",
        onDiscard: () => moveTo(factoryId, open, trigger),
        title: "Discard unsaved edits to this factory?",
      });
      return;
    }
    moveTo(factoryId, open, trigger);
  }

  function moveTo(factoryId: string, open: boolean, trigger: HTMLButtonElement) {
    trigger.focus({ preventScroll: true });
    const url = new URL(window.location.href);
    if (open) url.searchParams.delete("manageFactory");
    else url.searchParams.set("manageFactory", factoryId);
    url.hash = open ? `${FACTORY_ROW_ANCHOR_PREFIX}${factoryId}` : "factory-management";
    startTransition(() => router.replace(url.pathname + url.search + url.hash, { scroll: false }));
  }

  return (
    <ManagementNavigation.Provider value={{ blocked, confirmLeave, moving, register, toggle }}>
      {children}
      {dialog}
    </ManagementNavigation.Provider>
  );
}

export function useFactoryManagementLeaveGuard() {
  const navigation = useContext(ManagementNavigation);
  return {
    blocked: navigation?.blocked ?? false,
    confirmLeave: navigation?.confirmLeave ?? allowLeave,
  };
}

export function FactoryManagementToggle({
  factoryId,
  factoryName,
  open,
  panelId,
}: {
  factoryId: string;
  factoryName: string;
  open: boolean;
  panelId: string;
}) {
  const navigation = useContext(ManagementNavigation);
  return (
    <Button
      aria-controls={panelId}
      aria-disabled={navigation?.blocked || undefined}
      aria-expanded={open}
      aria-label={`${open ? "Close" : "Manage"} ${factoryName}`}
      className="ui-button min-h-11 touch-manipulation sm:min-h-9"
      data-settings-heading=""
      onClick={(event) => navigation?.toggle(factoryId, open, event.currentTarget)}
      type="button"
    >
      {open ? "Close" : "Manage"}
      <ChevronDownIcon className={open ? "rotate-180" : undefined} />
    </Button>
  );
}

export function useFactoryManagementGuard(dirty: boolean, busy: boolean) {
  const id = useId();
  const navigation = useContext(ManagementNavigation);
  const register = navigation?.register;
  useLayoutEffect(() => {
    if (dirty || busy) return register?.(id, { dirty, busy });
    return undefined;
  }, [busy, dirty, id, register]);
  useEffect(() => {
    if (!dirty) return;
    function preventUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", preventUnload);
    return () => window.removeEventListener("beforeunload", preventUnload);
  }, [dirty]);
  return navigation?.moving ?? false;
}
