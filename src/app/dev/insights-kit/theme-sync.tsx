"use client";

import { useEffect } from "react";

/** Applies `?theme=` so the kit can be reviewed and screenshotted in both themes. */
export function ThemeSync({ theme }: { theme: "dark" | "light" | null }) {
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
  }, [theme]);
  return null;
}
