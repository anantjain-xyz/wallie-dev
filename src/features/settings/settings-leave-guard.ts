import type { SettingsCategory } from "@/features/settings/settings-categories";

/**
 * Lets navigation outside the Settings page (the shell's drawer) honour the
 * Settings leave guards, whose providers are scoped inside the page.
 * Returns whether navigating to `category` may proceed now. When it returns false a guard may
 * ask the person first and call `leave` once they confirm.
 */
type SettingsLeaveGuard = (category: SettingsCategory, leave: () => void) => boolean;

let currentGuard: SettingsLeaveGuard | null = null;

export function registerSettingsLeaveGuard(guard: SettingsLeaveGuard) {
  currentGuard = guard;
  return () => {
    if (currentGuard === guard) currentGuard = null;
  };
}

export function allowSettingsCategoryLeave(category: SettingsCategory, leave: () => void) {
  return currentGuard ? currentGuard(category, leave) : true;
}
