/**
 * Lets navigation outside a page (the shell's drawer) honour the leave guards of the
 * Workspace area pages, whose providers are scoped inside the page. `target` is where the
 * link goes: Settings (`personal`) or another Workspace page.
 * Returns whether navigating may proceed now. When it returns false a guard may ask the
 * person first and call `leave` once they confirm.
 */
export type SettingsLeaveTarget = "personal" | "workspace";

type SettingsLeaveGuard = (target: SettingsLeaveTarget, leave: () => void) => boolean;

let currentGuard: SettingsLeaveGuard | null = null;

export function registerSettingsLeaveGuard(guard: SettingsLeaveGuard) {
  currentGuard = guard;
  return () => {
    if (currentGuard === guard) currentGuard = null;
  };
}

export function allowSettingsCategoryLeave(target: SettingsLeaveTarget, leave: () => void) {
  return currentGuard ? currentGuard(target, leave) : true;
}
