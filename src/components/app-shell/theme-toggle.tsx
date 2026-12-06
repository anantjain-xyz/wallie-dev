"use client";

import { useSyncExternalStore } from "react";

import { MoonIcon } from "@/components/shared/icons/moon-icon";
import { SunIcon } from "@/components/shared/icons/sun-icon";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const THEME_STORAGE_KEY = "wallie-theme";

type Theme = "light" | "dark";

function normalizeTheme(value: string | null | undefined): Theme | null {
  return value === "light" || value === "dark" ? value : null;
}

const themeListeners = new Set<() => void>();

function getSystemTheme(): Theme {
  if (typeof window === "undefined") {
    return "light";
  }

  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function readStoredTheme(): Theme | null {
  try {
    return normalizeTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

function readCurrentTheme(): Theme {
  const documentTheme = normalizeTheme(document.documentElement.dataset.theme);

  return documentTheme ?? readStoredTheme() ?? getSystemTheme();
}

function getThemeSnapshot(): Theme {
  if (typeof document === "undefined") {
    return "light";
  }

  return readCurrentTheme();
}

/** Server + first client paint share a neutral snapshot so the icon never mismatches. */
function getServerThemeSnapshot(): Theme | null {
  return null;
}

function subscribeTheme(listener: () => void) {
  themeListeners.add(listener);

  return () => {
    themeListeners.delete(listener);
  };
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;

  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // The visible theme should still update when storage is blocked.
  }

  for (const listener of themeListeners) {
    listener();
  }
}

/** Current theme (null until the client snapshot is ready) plus a toggle and its label. */
export function useThemeToggle() {
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getServerThemeSnapshot);
  const isDark = theme === "dark";
  const label =
    theme === null ? "Toggle color theme" : isDark ? "Switch to light mode" : "Switch to dark mode";

  function toggle() {
    applyTheme(readCurrentTheme() === "dark" ? "light" : "dark");
  }

  return { Icon: isDark ? SunIcon : MoonIcon, label, theme, toggle };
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
