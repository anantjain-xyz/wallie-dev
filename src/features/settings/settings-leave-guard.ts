import type { SettingsCategory } from "@/features/settings/settings-categories";

/**
 * Lets navigation outside the Settings page (the shell's drawer) honour the
 * Settings leave guards, whose providers are scoped inside the page.
 * Returns whether navigating to `category` may proceed.
 */
type SettingsLeaveGuard = (category: SettingsCategory) => boolean;

let currentGuard: SettingsLeaveGuard | null = null;

export function registerSettingsLeaveGuard(guard: SettingsLeaveGuard) {
  currentGuard = guard;
  return () => {
    if (currentGuard === guard) currentGuard = null;
  };
}

export function allowSettingsCategoryLeave(category: SettingsCategory) {
  return currentGuard ? currentGuard(category) : true;
}
