import { runInNewContext } from "node:vm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/font/google", () => ({
  IBM_Plex_Mono: () => ({ variable: "font-mono" }),
  Inter: () => ({ variable: "font-sans" }),
}));
vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));

import RootLayout, { generateMetadata } from "./layout";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";

function PublicConfigReader() {
  return <pre>{JSON.stringify(useSupabasePublicConfig())}</pre>;
}

beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("WALLIE_DEPLOY_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://install-a.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase-a.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "public-key-a");
});

afterEach(() => vi.unstubAllEnvs());

async function renderThemeScript() {
  const html = renderToStaticMarkup(await RootLayout({ children: null }));
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error("Expected the first-paint theme script.");
  return script;
}

type ThemeDataset = { theme?: string; themePreference?: string };

/** Runs the first-paint script against a fake OS setting whose `change` listener the test can fire. */
async function runThemeScript({
  storedTheme,
  prefersDark,
  withChangeListener = true,
  storageBlocked = false,
}: {
  storedTheme: string | null;
  prefersDark: boolean;
  withChangeListener?: boolean;
  storageBlocked?: boolean;
}) {
  const os = { prefersDark };
  const changeListeners: Array<() => void> = [];
  const media = {
    get matches() {
      return os.prefersDark;
    },
    ...(withChangeListener
      ? {
          addEventListener: (type: string, listener: () => void) => {
            if (type === "change") changeListeners.push(listener);
          },
        }
      : {}),
  };
  const dataset: ThemeDataset = {};
  runInNewContext(await renderThemeScript(), {
    document: { documentElement: { dataset } },
    window: {
      localStorage: {
        getItem: (key: string) => {
          if (storageBlocked) throw new Error("blocked");
          return key === "wallie-theme" ? storedTheme : null;
        },
      },
      matchMedia: (query: string) => {
        if (query !== "(prefers-color-scheme: dark)") throw new Error(`Unexpected ${query}`);
        return media;
      },
    },
  });

  return {
    dataset,
    changeListeners,
    setOsDark(next: boolean) {
      os.prefersDark = next;
      for (const listener of changeListeners) listener();
    },
  };
}

describe("first-paint theme", () => {
  it.each([
    ["dark", false, "dark", "dark"],
    ["light", true, "light", "light"],
    [null, true, "system", "dark"],
    [null, false, "system", "light"],
    ["system", true, "system", "dark"],
    ["system", false, "system", "light"],
    ["sepia", true, "system", "dark"],
  ])(
    "resolves %s with dark preference %s as %s → %s",
    async (storedTheme, prefersDark, preference, theme) => {
      const { dataset } = await runThemeScript({ storedTheme, prefersDark });
      expect(dataset).toEqual({ theme, themePreference: preference });
    },
  );

  it("treats blocked storage as System", async () => {
    const { dataset } = await runThemeScript({
      storedTheme: "dark",
      prefersDark: false,
      storageBlocked: true,
    });
    expect(dataset).toEqual({ theme: "light", themePreference: "system" });
  });

  it("follows OS changes without a reload while the preference is System", async () => {
    const { dataset, changeListeners, setOsDark } = await runThemeScript({
      storedTheme: "system",
      prefersDark: false,
    });
    expect(changeListeners).toHaveLength(1);

    setOsDark(true);
    expect(dataset.theme).toBe("dark");
    setOsDark(false);
    expect(dataset.theme).toBe("light");
  });

  it.each(["light", "dark"])("ignores OS changes while the preference is %s", async (stored) => {
    const { dataset, setOsDark } = await runThemeScript({
      storedTheme: stored,
      prefersDark: stored === "light",
    });

    setOsDark(stored !== "light");
    expect(dataset).toEqual({ theme: stored, themePreference: stored });
  });

  it("reads the live preference attribute, so an in-page switch to System starts following", async () => {
    const { dataset, setOsDark } = await runThemeScript({
      storedTheme: "light",
      prefersDark: false,
    });

    dataset.themePreference = "system";
    setOsDark(true);
    expect(dataset.theme).toBe("dark");

    dataset.themePreference = "light";
    dataset.theme = "light";
    setOsDark(false);
    setOsDark(true);
    expect(dataset.theme).toBe("light");
  });

  it("still paints when the browser cannot report OS changes", async () => {
    const { dataset } = await runThemeScript({
      storedTheme: null,
      prefersDark: true,
      withChangeListener: false,
    });
    expect(dataset).toEqual({ theme: "dark", themePreference: "system" });
  });
});

describe("first-paint sidebar width", () => {
  it("paints the saved sidebar width from the same script as the theme", async () => {
    const html = renderToStaticMarkup(await RootLayout({ children: null }));
    expect(html.match(/<script>/g)).toHaveLength(1);
    const properties: Record<string, string> = {};
    const dataset: ThemeDataset = {};
    runInNewContext(await renderThemeScript(), {
      document: {
        documentElement: {
          dataset,
          style: { setProperty: (name: string, value: string) => (properties[name] = value) },
        },
      },
      window: {
        localStorage: {
          getItem: (key: string) =>
            key === "wallie:sidebar-width:v1" ? "320" : key === "wallie-theme" ? "dark" : null,
        },
        matchMedia: () => ({ matches: false }),
      },
    });
    expect(properties).toEqual({ "--shell-rail-width": "320px" });
    expect(dataset).toEqual({ theme: "dark", themePreference: "dark" });
  });
});

describe("runtime deployment configuration", () => {
  it("resolves metadata for the current installation without reloading the module", async () => {
    expect((await generateMetadata()).metadataBase).toEqual(new URL("https://install-a.example"));

    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://install-b.example");
    expect((await generateMetadata()).metadataBase).toEqual(new URL("https://install-b.example"));
  });

  it("supplies only the current public Supabase fields during server rendering", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase-b.example");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "public-key-b");
    vi.stubEnv("SUPABASE_SECRET_KEY", "private-key-canary");
    vi.stubEnv("WALLIE_ENCRYPTION_KEY", "encryption-key-canary");

    const html = renderToStaticMarkup(await RootLayout({ children: <PublicConfigReader /> }));

    expect(html).toContain("https://supabase-b.example");
    expect(html).toContain("public-key-b");
    expect(html).not.toContain("supabase-a.example");
    expect(html).not.toContain("public-key-a");
    expect(html).not.toContain("private-key-canary");
    expect(html).not.toContain("encryption-key-canary");
  });

  it("allows the public landing page and injected fixtures without Supabase configuration", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);

    const html = renderToStaticMarkup(await RootLayout({ children: <PublicConfigReader /> }));
    expect(html).toContain("<pre>null</pre>");
  });

  it("rejects partial Supabase configuration rather than supplying baked defaults", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);

    await expect(RootLayout({ children: null })).rejects.toThrow(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    );
  });
});
