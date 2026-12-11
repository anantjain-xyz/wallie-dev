"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function BrowseScopeRevalidation() {
  const router = useRouter();
  useEffect(() => {
    function recheck() {
      if (document.visibilityState === "visible") router.refresh();
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) recheck();
    }
    document.addEventListener("visibilitychange", recheck);
    window.addEventListener("pageshow", restore);
    return () => {
      document.removeEventListener("visibilitychange", recheck);
      window.removeEventListener("pageshow", restore);
    };
  }, [router]);
  return null;
}
