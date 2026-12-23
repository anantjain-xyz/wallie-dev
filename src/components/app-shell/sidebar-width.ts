/**
 * The desktop sidebar's adjustable width. Kept free of `"use client"` so the
 * root layout can inline {@link sidebarWidthBootstrapScript} and paint the saved
 * width before hydration, like the theme script beside it.
 */

export const SIDEBAR_WIDTH_STORAGE_KEY = "wallie:sidebar-width:v1";
export const SIDEBAR_WIDTH_CSS_VAR = "--shell-rail-width";
/** 16.5rem, the rail's width before it could be resized. */
export const SIDEBAR_WIDTH_DEFAULT = 264;
export const SIDEBAR_WIDTH_MIN = 200;
export const SIDEBAR_WIDTH_MAX = 400;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(width)));
}

/** A stored width in whole pixels, clamped to the limits; `null` for anything else. */
export function parseSidebarWidth(raw: string | null | undefined): number | null {
  if (typeof raw !== "string" || !/^\d{1,5}$/.test(raw)) return null;
  return clampSidebarWidth(Number(raw));
}

export const sidebarWidthBootstrapScript = `
(() => {
  try {
    const raw = window.localStorage.getItem(${JSON.stringify(SIDEBAR_WIDTH_STORAGE_KEY)});
    if (typeof raw !== "string" || !/^\\d{1,5}$/.test(raw)) return;
    const width = Math.min(${SIDEBAR_WIDTH_MAX}, Math.max(${SIDEBAR_WIDTH_MIN}, Number(raw)));
    document.documentElement.style.setProperty(${JSON.stringify(SIDEBAR_WIDTH_CSS_VAR)}, width + "px");
  } catch {
    // Without storage the rail keeps its default width.
  }
})();
`;
