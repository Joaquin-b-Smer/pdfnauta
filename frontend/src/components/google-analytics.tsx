"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { getToolBySlug } from "@/lib/tools";

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

export function GoogleAnalyticsTracker() {
  const pathname = usePathname();
  const lastTrackedPathRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!pathname || lastTrackedPathRef.current === pathname) return;
    lastTrackedPathRef.current = pathname;

    const match = pathname.match(/^\/herramientas\/([^/]+)\/?$/);
    if (!match) return;

    const slug = match[1];
    const tool = getToolBySlug(slug);
    if (typeof window !== "undefined" && typeof window.gtag === "function") {
      window.gtag("event", "tool_view", {
        tool_slug: slug,
        tool_name: tool?.title ?? slug,
        page_path: pathname,
      });
    }
  }, [pathname]);

  return null;
}
