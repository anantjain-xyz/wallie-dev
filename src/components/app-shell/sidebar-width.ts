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

/**
 * Minified because it ships twice in every document (the script and its copy in
 * the RSC payload). `let` keeps `w` out of the page's globals; blocked storage
 * leaves the rail at its default width.
 */
export const sidebarWidthBootstrapScript = `try{let w=window.localStorage.getItem(${JSON.stringify(SIDEBAR_WIDTH_STORAGE_KEY)});/^\\d{1,5}$/.test(w)&&document.documentElement.style.setProperty(${JSON.stringify(SIDEBAR_WIDTH_CSS_VAR)},Math.min(${SIDEBAR_WIDTH_MAX},Math.max(${SIDEBAR_WIDTH_MIN},w))+"px")}catch{}`;
