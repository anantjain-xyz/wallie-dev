"use client";

import { useEffect } from "react";

/** Applies `?theme=` so the kit can be reviewed and screenshotted in both themes. */
export function ThemeSync({ theme }: { theme: "dark" | "light" | null }) {
  useEffect(() => {
    if (!theme) return;
    const root = document.documentElement;
    const previous = root.dataset.theme;
    root.dataset.theme = theme;
    // Hand the page back to the user's theme when the override goes away.
    return () => {
      if (previous === undefined) delete root.dataset.theme;
      else root.dataset.theme = previous;
    };
  }, [theme]);
  return null;
}
