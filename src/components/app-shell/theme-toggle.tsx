"use client";

import { useSyncExternalStore } from "react";

import { MonitorIcon } from "@/components/shared/icons/monitor-icon";
import { MoonIcon } from "@/components/shared/icons/moon-icon";
import { SunIcon } from "@/components/shared/icons/sun-icon";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const THEME_STORAGE_KEY = "wallie-theme";

/** The saved choice. `system` follows the OS; the first-paint script in the root layout keeps it live. */
type ThemePreference = "system" | "dark" | "light";
/** What the page actually paints (`data-theme`). */
type ResolvedTheme = "light" | "dark";

/** Fixed cycle: the first click from the default (System) still goes to Dark. */
const NEXT_PREFERENCE: Record<ThemePreference, ThemePreference> = {
  system: "dark",
  dark: "light",
  light: "system",
};

/** The control names and shows where the click goes, not the current state. */
const PREFERENCE_ACTIONS = {
  dark: { Icon: MoonIcon, label: "Switch to dark mode" },
  light: { Icon: SunIcon, label: "Switch to light mode" },
  system: { Icon: MonitorIcon, label: "Switch to system theme" },
} satisfies Record<ThemePreference, { Icon: typeof MoonIcon; label: string }>;

function normalizePreference(value: string | null | undefined): ThemePreference | null {
  return value === "system" || value === "dark" || value === "light" ? value : null;
}

const themeListeners = new Set<() => void>();

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }

  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

function readStoredPreference(): ThemePreference | null {
  try {
    return normalizePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** The page attribute wins so the choice survives for this page view when storage is blocked. */
function readCurrentPreference(): ThemePreference {
  const documentPreference = normalizePreference(document.documentElement.dataset.themePreference);

  return documentPreference ?? readStoredPreference() ?? "system";
}

function getPreferenceSnapshot(): ThemePreference {
  if (typeof document === "undefined") {
    return "system";
  }

  return readCurrentPreference();
}

/** Server + first client paint share a neutral snapshot so the icon never mismatches. */
function getServerPreferenceSnapshot(): ThemePreference | null {
  return null;
}

function subscribeTheme(listener: () => void) {
  themeListeners.add(listener);

  return () => {
    themeListeners.delete(listener);
  };
}

function applyPreference(preference: ThemePreference) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // The visible theme should still update when storage is blocked.
  }

  const root = document.documentElement;
  root.dataset.themePreference = preference;
  root.dataset.theme = preference === "system" ? getSystemTheme() : preference;

  for (const listener of themeListeners) {
    listener();
  }
}

/**
 * Saved theme preference (null until the client snapshot is ready) plus a toggle that cycles
 * System → Dark → Light, and the label and icon for the next step.
 */
export function useThemeToggle() {
  const theme = useSyncExternalStore(
    subscribeTheme,
    getPreferenceSnapshot,
    getServerPreferenceSnapshot,
  );
  const next = PREFERENCE_ACTIONS[NEXT_PREFERENCE[theme ?? "system"]];
  const label = theme === null ? "Toggle color theme" : next.label;

  function toggle() {
    applyPreference(NEXT_PREFERENCE[readCurrentPreference()]);
  }

  return { Icon: next.Icon, label, theme, toggle };
}

export function ThemeToggle({ className }: { className?: string }) {
  const { Icon, label, theme, toggle } = useThemeToggle();

  return (
    <Tooltip content={label}>
      <button
        type="button"
        className={cn("ui-icon-button", className)}
        aria-label={label}
        onClick={toggle}
      >
        {/* Keep the glyph out of the SSR/hydration tree until the client snapshot is ready. */}
        {theme === null ? (
          <span aria-hidden="true" className="h-3.5 w-3.5" />
        ) : (
          <Icon className="h-3.5 w-3.5" />
        )}
      </button>
    </Tooltip>
  );
}
