import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Inter } from "next/font/google";
import { connection } from "next/server";

import { sidebarWidthBootstrapScript } from "@/components/app-shell/sidebar-width";
import { WorkspaceShortcutsRoot } from "@/components/app-shell/workspace-shortcuts-context";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { ProductionTelemetry } from "@/components/telemetry/production-telemetry";
import { isVercelTelemetryEnabled } from "@/env/deploy";
import { resolveAppUrl } from "@/lib/app-url";
import { siteConfig } from "@/lib/site-config";
import { PRODUCTION_TELEMETRY_MARKER_ID } from "@/lib/telemetry/environment";
import { resolveSupabasePublicConfig } from "@/lib/supabase/config";
import { SupabasePublicConfigProvider } from "@/lib/supabase/public-config-provider";
import "./globals.css";

const inter = Inter({
  adjustFontFallback: true,
  axes: ["opsz"],
  display: "swap",
  fallback: ["Arial"],
  subsets: ["latin"],
  variable: "--font-inter",
  weight: "variable",
});

const ibmPlexMono = IBM_Plex_Mono({
  adjustFontFallback: true,
  display: "swap",
  fallback: ["Courier New"],
  preload: false,
  subsets: ["latin"],
  variable: "--font-ibm-plex-mono",
  weight: ["400", "500", "600", "700"],
});

// Runs on every page, so System mode follows OS changes even where no theme toggle is mounted.
// `data-theme-preference` is the saved choice (system | dark | light); `data-theme` is what paints.
const themeBootstrapScript = `
(() => {
  const root = document.documentElement;
  let media = null;

  try {
    media = window.matchMedia("(prefers-color-scheme: dark)");
  } catch {
    media = null;
  }

  const systemTheme = () => (media && media.matches ? "dark" : "light");

  let storedTheme;

  try {
    storedTheme = window.localStorage.getItem("wallie-theme");
  } catch {
    storedTheme = null;
  }

  const preference = storedTheme === "light" || storedTheme === "dark" ? storedTheme : "system";
  root.dataset.themePreference = preference;
  root.dataset.theme = preference === "system" ? systemTheme() : preference;

  if (media && typeof media.addEventListener === "function") {
    media.addEventListener("change", () => {
      if (root.dataset.themePreference === "system") {
        root.dataset.theme = systemTheme();
      }
    });
  }
})();
`;

const defaultTitle = `${siteConfig.name} — ${siteConfig.tagline}`;
const ogImageAlt = `${siteConfig.name} — ${siteConfig.tagline}`;

const sharedMetadata: Metadata = {
  title: {
    default: defaultTitle,
    template: `%s | ${siteConfig.name}`,
  },
  description: siteConfig.description,
  applicationName: siteConfig.name,
  manifest: "/site.webmanifest",
  icons: {
    icon: [
      { url: "/wallie-mark.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48 64x64" },
      { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
      { url: "/icon-512.png", type: "image/png", sizes: "512x512" },
    ],
    apple: { url: "/apple-touch-icon.png", type: "image/png", sizes: "180x180" },
  },
  openGraph: {
    type: "website",
    siteName: siteConfig.name,
    url: "/",
    title: defaultTitle,
    description: siteConfig.description,
    locale: "en_US",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: ogImageAlt,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: defaultTitle,
    description: siteConfig.description,
    images: ["/og-image.png"],
  },
};

export async function generateMetadata(): Promise<Metadata> {
  await connection();

  return { ...sharedMetadata, metadataBase: resolveAppUrl() };
}

export const viewport: Viewport = {
  // The top of the ambient field in globals.css as a phone shows it, between the open page and the
  // frosted shell header, so browser chrome continues the page.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ebe6ec" },
    { media: "(prefers-color-scheme: dark)", color: "#221c29" },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Keep deployment configuration out of prerendered HTML and browser bundles.
  await connection();
  const input = process.env;
  const hasSupabaseConfig = Boolean(
    input.NEXT_PUBLIC_SUPABASE_URL || input.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
  const supabaseConfig = hasSupabaseConfig ? resolveSupabasePublicConfig(input) : null;

  return (
    <html
      lang="en"
      className={`${inter.variable} ${ibmPlexMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full font-sans">
        {/* One tag for the theme and the sidebar's saved width, both before first paint. */}
        <script
          dangerouslySetInnerHTML={{ __html: themeBootstrapScript + sidebarWidthBootstrapScript }}
        />
        <div aria-hidden="true" data-ambient="" />
        <SupabasePublicConfigProvider value={supabaseConfig}>
          <OverlayProvider>
            <WorkspaceShortcutsRoot>
              <a href="#main-content" className="ui-skip-link">
                Skip to main content
              </a>
              {children}
            </WorkspaceShortcutsRoot>
          </OverlayProvider>
        </SupabasePublicConfigProvider>
        {isVercelTelemetryEnabled() ? (
          <>
            <span id={PRODUCTION_TELEMETRY_MARKER_ID} hidden />
            <ProductionTelemetry />
          </>
        ) : null}
      </body>
    </html>
  );
}
